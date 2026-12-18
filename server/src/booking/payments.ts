import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { localConflicts } from './availability.js';
import { BookingError, day, minute, purchaseTarget, requireAccess } from './contracts.js';
import type {
  Amount, BookingDependencies, Checkout, PaymentAttempt, PaymentObservation, Purchase, Webhook,
} from './contracts.js';
import type { Email } from './email.js';
import { checkReceipt, storeReceipt } from './receipts.js';
import type { BookingData, BookingStore } from './store.js';

const priorities = { pending: 0, failed: 1, cancelled: 2, successful: 3 };
const referenceAlphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ23456789';
const utrSchema = z.string().length(12).regex(/^\d{12}$/).optional();
const observationSchema = z.object({
  eventId: z.string().min(1).max(256),
  attemptId: z.string().min(1).max(128),
  providerAttemptId: z.string().min(1).max(256),
  purchaseId: z.string().min(1).max(128),
  serviceId: z.string().min(1).max(128),
  amountMinor: z.number().int().positive(),
  currency: z.string().regex(/^[A-Z]{3}$/),
  status: z.enum(['pending', 'successful', 'failed', 'cancelled']),
  refundedMinor: z.number().int().nonnegative().optional(),
});

export function sameAmount(first: Amount, second: Amount) {
  return first.amountMinor === second.amountMinor && first.currency === second.currency;
}

export function quoteFor(attempt: PaymentAttempt): Checkout {
  const { attemptId, purchaseId, serviceId, amountMinor, currency } = attempt;
  return { attemptId, purchaseId, serviceId, amountMinor, currency };
}

export function flag(purchase: Purchase, attention: Purchase['attention'][number]) {
  if (!purchase.attention.includes(attention)) purchase.attention.push(attention);
}

export async function getPurchase(data: BookingData, id: string) {
  const purchase = await data.get('purchases', id);
  if (!purchase) throw new BookingError(404, 'purchase_not_found');
  return purchase;
}

export async function readPaymentSettings(reader: BookingDependencies<unknown>['paymentSettings']) {
  const settings = await reader?.();
  const upiId = settings?.upiId?.trim();
  const payeeName = settings?.payeeName?.trim();
  const qrFileId = settings?.qrFileId?.trim();
  if (upiId && payeeName && qrFileId) return { upiId, payeeName, qrFileId };
}

export class Payments<P> {
  private readonly now: () => number;
  constructor(private readonly store: BookingStore, private readonly deps: BookingDependencies<P>, private readonly email: Email<P>) {
    this.now = deps.now ?? Date.now;
  }

  async checkout(principal: P, purchaseId: string, accepted: Amount) {
    const gateway = this.gateway();
    const purchase = await getPurchase(this.store, purchaseId);
    await requireAccess(this.deps.access, principal, 'checkout', purchaseTarget(purchase));
    const current = await this.checkQuote(purchase, accepted);
    const { amountMinor, currency } = current;
    const attempt = await this.store.transaction(async data => {
      const fresh = await getPurchase(data, purchaseId);
      const lastId = fresh.attemptIds.at(-1);
      const last = lastId ? await data.get('payments', lastId) : undefined;
      this.checkOpen(fresh, this.now());
      if (last?.status === 'pending') {
        // A pending provider attempt cannot be repriced or replaced without a verified terminal outcome.
        if (last.method === 'manual_upi' || !sameAmount(last, accepted)) throw new BookingError(409, 'payment_already_pending');
        return last;
      }
      if (fresh.attemptIds.length >= this.deps.policy.maxPaymentAttempts) throw new BookingError(409, 'payment_retries_exhausted');
      const id = randomUUID();
      const payment: PaymentAttempt = {
        _id: id, attemptId: id, purchaseId, serviceId: current.id, amountMinor, currency,
        status: 'pending', refundedMinor: 0, createdAt: this.now(), updatedAt: this.now(),
      };
      fresh.attemptIds.push(id);
      await data.put('payments', payment);
      await data.put('purchases', fresh);
      return payment;
    });

    if (attempt.checkoutUrl) return this.checkoutView(attempt);
    let created: Awaited<ReturnType<typeof gateway.createCheckout>>;
    try {
      created = await gateway.createCheckout(quoteFor(attempt));
      if (!created.providerAttemptId || created.providerAttemptId.length > 256 || !safeCheckoutUrl(created.url)) throw new Error('Invalid checkout');
    } catch {
      // Reuse the saved attempt ID even if the provider accepted the request before timing out.
      throw new BookingError(503, 'checkout_provider_unavailable');
    }
    const saved = await this.store.transaction(async data => {
      const fresh = await data.get('payments', attempt._id);
      if (!fresh) throw new BookingError(409, 'checkout_closed');
      const sameProvider = await data.find('payments', { providerAttemptId: created.providerAttemptId }, { limit: 2 });
      if ((fresh.providerAttemptId && fresh.providerAttemptId !== created.providerAttemptId) ||
        sameProvider.some(payment => payment._id !== fresh._id)) {
        const owner = await getPurchase(data, purchaseId);
        flag(owner, 'provider_mismatch');
        fresh.verificationIssue = 'provider_mismatch';
        await data.put('payments', fresh);
        await data.put('purchases', owner);
        return;
      }
      fresh.providerAttemptId = created.providerAttemptId;
      fresh.checkoutUrl = created.url;
      await data.put('payments', fresh);
      return fresh;
    });
    if (!saved) throw new BookingError(409, 'payment_attempt_mismatch');
    const owner = await getPurchase(this.store, purchaseId);
    if (saved.status !== 'pending') throw new BookingError(409, 'checkout_closed');
    this.checkOpen(owner, this.now());
    return this.checkoutView(saved);
  }

  async startManual(principal: P, purchaseId: string) {
    const purchase = await getPurchase(this.store, purchaseId);
    await requireAccess(this.deps.access, principal, 'checkout', purchaseTarget(purchase));
    this.checkOpen(purchase, this.now());
    const current = await this.checkQuote(purchase, purchase.service);
    if (current.currency !== 'INR') throw new BookingError(409, 'service_unavailable');
    const settings = await readPaymentSettings(this.deps.paymentSettings);
    if (!settings && !this.deps.demoManualPayment) throw new BookingError(503, 'payments_unavailable');

    const { attempt, expiresAt } = await this.store.transaction(async data => {
      const fresh = await getPurchase(data, purchaseId);
      const now = this.now();
      this.checkOpen(fresh, now);
      const [pending] = await data.find('payments', {
        purchaseId, method: 'manual_upi', status: 'pending', review: { $exists: false },
      }, { limit: 1 });
      if (pending) return { attempt: pending, expiresAt: fresh.expiresAt };
      if (fresh.attemptIds.length >= this.deps.policy.maxPaymentAttempts) throw new BookingError(409, 'payment_retries_exhausted');
      if (!fresh.holdsSlot) {
        const lastAttemptId = fresh.attemptIds.at(-1);
        const lastAttempt = lastAttemptId ? await data.get('payments', lastAttemptId) : undefined;
        // A rejected late receipt can be retried without taking a slot from a newer booking.
        if (lastAttempt?.method !== 'manual_upi' || lastAttempt.review?.decision !== 'reject') {
          // Purchases created before manual payment was enabled can still claim an available slot.
          for (const id of fresh.sessionIds) {
            const slot = await data.get('sessions', id);
            if (!slot || (await localConflicts(data, slot, now, { excludePurchaseId: purchaseId })).length) {
              throw new BookingError(409, 'slot_unavailable');
            }
          }
          fresh.holdsSlot = true;
        }
      }
      const id = randomUUID();
      const attempt: PaymentAttempt = {
        _id: id, attemptId: id, purchaseId, serviceId: current.id, amountMinor: current.amountMinor, currency: current.currency,
        method: 'manual_upi', reference: paymentReference(purchaseId), providerAttemptId: 'manual:' + id,
        status: 'pending', refundedMinor: 0, createdAt: now, updatedAt: now,
      };
      fresh.attemptIds.push(id);
      await data.put('payments', attempt);
      await data.put('purchases', fresh);
      return { attempt, expiresAt: fresh.expiresAt };
    });
    const { attemptId, amountMinor, currency } = attempt;
    const reference = attempt.reference ?? paymentReference(purchaseId);
    if (!settings) return { attemptId, reference, amountMinor, currency, demo: true };
    const { upiId, payeeName, qrFileId } = settings;
    const minor = BigInt(amountMinor);
    const amount = `${minor / 100n}.${String(minor % 100n).padStart(2, '0')}`;
    const params = new URLSearchParams({ pa: upiId, pn: payeeName, am: amount, cu: 'INR', tn: reference });
    return { attemptId, reference, amountMinor, currency, upiId, payeeName,
      qrUrl: '/api/ruhmaya/payment-settings/qr?' + new URLSearchParams({ version: qrFileId }),
      upiLink: 'upi://pay?' + params, expiresAt: new Date(expiresAt).toISOString() };
  }

  async submitReceipt(principal: P, purchaseId: string, attemptId: string, bytes: Buffer, declaredType: string, utr?: string) {
    const purchase = await getPurchase(this.store, purchaseId);
    await requireAccess(this.deps.access, principal, 'checkout', purchaseTarget(purchase));
    this.checkOpen(purchase, this.now());
    if (!utrSchema.safeParse(utr).success) throw new BookingError(422, 'invalid_utr');
    const file = checkReceipt(bytes, declaredType);
    const result = await this.store.transaction(async data => {
      const fresh = await getPurchase(data, purchaseId);
      const uploadedAt = this.now();
      this.checkOpen(fresh, uploadedAt);
      const attempt = await data.get('payments', attemptId);
      if (!attempt || attempt.purchaseId !== purchaseId || attempt.method !== 'manual_upi' ||
        attempt.status !== 'pending' || attempt.review) throw new BookingError(409, 'receipt_already_reviewed');

      attempt.receipt = await storeReceipt(data, attempt, bytes, file, uploadedAt, utr);
      attempt.updatedAt = uploadedAt;
      flag(fresh, 'receipt_to_verify');
      const reviewWindow = this.deps.policy.reviewWindowMinutes ?? 1440;
      // Review has its own window. A released slot may have been taken by another client.
      fresh.expiresAt = Math.max(fresh.holdUntil ?? fresh.expiresAt, uploadedAt + reviewWindow * minute);
      if (fresh.holdUntil !== undefined && fresh.holdUntil <= uploadedAt) {
        for (const id of fresh.sessionIds) {
          const slot = await data.get('sessions', id);
          if (!slot || (await localConflicts(data, slot, uploadedAt, { excludePurchaseId: purchaseId })).length) {
            // Keep the proof for review without displacing a newer booking.
            delete fresh.holdsSlot;
            break;
          }
        }
      }
      delete fresh.holdUntil;
      await data.put('payments', attempt);
      await data.put('purchases', fresh);
      await this.email.queuePaymentNotice(data, fresh, attempt, 'receipt_received');
      await this.email.queuePaymentNotice(data, fresh, attempt, 'receipt_to_verify');
      return { receiptUploadedAt: new Date(uploadedAt).toISOString(), expiresAt: new Date(fresh.expiresAt).toISOString() };
    });
    this.deps.onWorkQueued?.();
    return result;
  }

  async callback(webhook: Webhook) {
    const observation = await this.gateway().verify(webhook);
    if (!observation) throw new BookingError(401, 'unverified_payment');
    await this.apply(observation);
  }

  async reconcile(principal: P, purchaseId: string, attemptId: string) {
    const purchase = await getPurchase(this.store, purchaseId);
    await requireAccess(this.deps.access, principal, 'staff:payment', purchaseTarget(purchase));
    const attempt = await this.store.get('payments', attemptId);
    if (!attempt || attempt.purchaseId !== purchaseId || attempt.method === 'manual_upi' || !attempt.providerAttemptId) {
      throw new BookingError(404, 'provider_attempt_not_found');
    }
    const observation = await this.gateway().inspect({ ...quoteFor(attempt), providerAttemptId: attempt.providerAttemptId });
    if (!observation || observation.attemptId !== attemptId || observation.purchaseId !== purchaseId) {
      throw new BookingError(502, 'payment_reconciliation_unavailable');
    }
    await this.apply(observation, true);
  }

  async readReceipt(principal: P, purchaseId: string, attemptId: string) {
    await requireAccess(this.deps.access, principal, 'staff:list');
    return this.store.snapshot(async data => {
      const purchase = await getPurchase(data, purchaseId);
      await requireAccess(this.deps.access, principal, 'staff:read', purchaseTarget(purchase));
      const attempt = await this.receiptAttempt(data, purchaseId, attemptId);
      const file = await data.get('receipts', attempt.receipt.fileId);
      if (!file || file.purchaseId !== purchaseId || file.attemptId !== attemptId) {
        throw new BookingError(404, 'receipt_not_found');
      }
      if (file.deletedAt !== undefined || !file.data) throw new BookingError(410, 'receipt_deleted');
      return { contentType: file.contentType, bytes: Buffer.from(file.data.buffer.subarray(0, file.data.position)) };
    });
  }

  async reviewReceipt(principal: P, purchaseId: string, attemptId: string, decision: 'approve' | 'reject', reason?: string) {
    await requireAccess(this.deps.access, principal, 'staff:payment', { purchaseId });
    const result = await this.store.transaction(async data => {
      const purchase = await getPurchase(data, purchaseId);
      await requireAccess(this.deps.access, principal, 'staff:payment', purchaseTarget(purchase));
      const attempt = await this.receiptAttempt(data, purchaseId, attemptId);
      if (attempt.review) {
        if (attempt.review.decision !== decision) throw new BookingError(409, 'payment_already_reviewed');
        return { attempt, workQueued: false };
      }
      if (attempt.status !== 'pending') throw new BookingError(409, 'payment_already_reviewed');
      const note = reason?.trim();
      if ((decision === 'reject' && !note) || (note && note.length > 300)) {
        throw new BookingError(422, 'review_reason_required');
      }
      const by = this.deps.staffActorId?.(principal);
      if (!by) throw new BookingError(403, 'staff_identity_required');
      const file = await data.get('receipts', attempt.receipt.fileId);
      if (!file || file.purchaseId !== purchaseId || file.attemptId !== attemptId) {
        throw new BookingError(404, 'receipt_not_found');
      }
      const at = this.now();
      const observation: PaymentObservation = {
        ...quoteFor(attempt), providerAttemptId: 'manual:' + attemptId,
        eventId: 'manual:' + attemptId + (decision === 'approve' ? ':approved' : ':rejected'),
        status: decision === 'approve' ? 'successful' : 'failed',
      };
      attempt.review = { decision, by, at, ...(note ? { reason: note } : {}) };
      if (purchase.attemptIds.at(-1) === attemptId) {
        purchase.attention = purchase.attention.filter(issue => issue !== 'receipt_to_verify');
      }
      // Persist the review, the trusted observation, and the side effects in the same transaction.
      const applied = await this.applyObservation(data, observation, true, { attempt, purchase });
      if (!applied.accepted) throw new BookingError(409, 'payment_observation_mismatch');
      await data.put('receipts', { ...file, deleteAfter: at + 180 * day });
      if (decision === 'reject') await this.email.queuePaymentNotice(data, purchase, attempt, 'payment_rejected');
      return { attempt, workQueued: applied.queuedConfirmation || decision === 'reject' };
    });
    if (result.workQueued) this.deps.onWorkQueued?.();
    return { purchaseId, attemptId, status: result.attempt.status, review: result.attempt.review };
  }

  private async receiptAttempt(data: BookingData, purchaseId: string, attemptId: string) {
    const attempt = await data.get('payments', attemptId);
    if (!attempt || attempt.purchaseId !== purchaseId) throw new BookingError(404, 'payment_attempt_not_found');
    if (attempt.method !== 'manual_upi' || !attempt.receipt) throw new BookingError(409, 'receipt_required');
    return { ...attempt, receipt: attempt.receipt };
  }

  private gateway() {
    if (!this.deps.gateway) throw new BookingError(503, 'gateway_unconfigured');
    return this.deps.gateway;
  }

  private checkOpen(purchase: Purchase, now: number) {
    if (purchase.paidAttemptId || purchase.unpaidClosedAt !== undefined || purchase.expiresAt <= now) {
      throw new BookingError(409, 'checkout_closed');
    }
  }

  private async checkQuote(purchase: Purchase, accepted: Amount) {
    const current = await this.deps.catalogue(purchase.service.id);
    if (!current || current.id !== purchase.service.id || !Number.isSafeInteger(current.amountMinor) ||
      current.amountMinor <= 0 || !/^[A-Z]{3}$/.test(current.currency)) throw new BookingError(409, 'service_unavailable');
    const { amountMinor, currency } = current;
    if (!sameAmount(accepted, current)) throw new BookingError(409, 'quote_changed', { amountMinor, currency });
    if (current.durationMinutes !== purchase.service.durationMinutes || current.sessionCount !== purchase.service.sessionCount ||
      current.requiresIntake !== purchase.service.requiresIntake || current.online !== purchase.service.online) {
      throw new BookingError(409, 'service_terms_changed');
    }
    return current;
  }

  private checkoutView(attempt: PaymentAttempt) {
    return { ...quoteFor(attempt), status: attempt.status, url: attempt.checkoutUrl };
  }

  private async apply(input: PaymentObservation, reconciled = false) {
    const parsed = observationSchema.safeParse(input);
    if (!parsed.success) throw new BookingError(422, 'invalid_payment_observation');
    if (/^manual:.+:(approved|rejected)$/.test(parsed.data.eventId)) throw new BookingError(409, 'payment_observation_mismatch');
    const result = await this.store.transaction(data => this.applyObservation(data, parsed.data, reconciled));
    if (!result.accepted) throw new BookingError(409, 'payment_observation_mismatch');
    if (result.queuedConfirmation) this.deps.onWorkQueued?.();
  }

  private async applyObservation(data: BookingData, observation: PaymentObservation, reconciled: boolean,
    review?: { attempt: PaymentAttempt; purchase: Purchase }) {
    let queuedConfirmation = false;
    const event = await data.get('paymentEvents', observation.eventId);
    if (event) {
      const identical = Object.entries(observation).every(([key, value]) => event.observation[key as keyof PaymentObservation] === value) &&
        Object.keys(event.observation).length === Object.keys(observation).length;
      if (!identical || !reconciled) return { accepted: identical };
    }
    const attempt = review?.attempt ?? await data.get('payments', observation.attemptId);
    if (!attempt || (!review && attempt.method === 'manual_upi')) return { accepted: false };
    const purchase = review?.purchase ?? await getPurchase(data, attempt.purchaseId);
    if (attempt.purchaseId !== observation.purchaseId || attempt.serviceId !== observation.serviceId ||
      !sameAmount(attempt, observation) ||
      (attempt.providerAttemptId !== undefined && attempt.providerAttemptId !== observation.providerAttemptId) ||
      (observation.refundedMinor ?? 0) > attempt.amountMinor ||
      ((observation.refundedMinor ?? 0) > 0 && observation.status !== 'successful')) {
      flag(purchase, 'provider_mismatch');
      attempt.verificationIssue = 'provider_mismatch';
      await data.put('payments', attempt);
      await data.put('purchases', purchase);
      return { accepted: false };
    }
    const matching = await data.find('payments', { providerAttemptId: observation.providerAttemptId }, { limit: 2 });
    if (matching.some(payment => payment._id !== attempt._id)) {
      flag(purchase, 'provider_mismatch');
      attempt.verificationIssue = 'provider_mismatch';
      await data.put('payments', attempt);
      await data.put('purchases', purchase);
      return { accepted: false };
    }

    if (!event) await data.put('paymentEvents', { _id: observation.eventId, observation });
    attempt.providerAttemptId = observation.providerAttemptId;
    const refund = Math.max(attempt.refundedMinor, observation.refundedMinor ?? 0);
    if (priorities[observation.status] > priorities[attempt.status] || refund !== attempt.refundedMinor) {
      attempt.status = observation.status;
      attempt.updatedAt = this.now();
      attempt.refundedMinor = refund;
    }
    if (refund) flag(purchase, 'refund');
    if (attempt.status === 'successful' && !purchase.paidAttemptId) {
      purchase.paidAttemptId = attempt._id;
      if (purchase.expiresAt <= this.now() || purchase.unpaidClosedAt !== undefined) {
        flag(purchase, 'paid_after_expiry_or_cancellation');
        for (const id of purchase.sessionIds) {
          const session = await data.get('sessions', id);
          if (session?.status === 'awaiting_payment') {
            session.status = 'expired';
            await data.put('sessions', session);
          }
        }
      } else {
        if (refund === 0) {
          purchase.confirmAt = this.now();
          queuedConfirmation = true;
        }
        for (const id of purchase.sessionIds) {
          const session = await data.get('sessions', id);
          if (session?.status === 'awaiting_payment') {
            session.status = refund === 0 ? 'confirmation_pending' : 'unavailable';
            await data.put('sessions', session);
          }
        }
      }
    } else if (attempt.status === 'successful' && purchase.paidAttemptId !== attempt._id) {
      flag(purchase, 'multiple_payments');
    }
    if (refund && purchase.paidAttemptId === attempt._id && purchase.confirmAt !== undefined) {
      delete purchase.confirmAt;
      for (const id of purchase.sessionIds) {
        const session = await data.get('sessions', id);
        if (session?.status === 'confirmation_pending') {
          session.status = 'unavailable';
          await data.put('sessions', session);
        }
      }
    }
    if (reconciled) delete attempt.verificationIssue;
    await data.put('payments', attempt);
    if (reconciled) {
      const issues = await data.find('payments', { purchaseId: purchase._id, verificationIssue: 'provider_mismatch' }, { limit: 1 });
      if (!issues.length) purchase.attention = purchase.attention.filter(issue => issue !== 'provider_mismatch');
    }
    await data.put('purchases', purchase);
    return { accepted: true, queuedConfirmation };
  }
}

export function paymentReference(purchaseId: string) {
  const hash = createHash('sha256').update(purchaseId).digest().subarray(0, 6);
  return 'RM-' + Array.from(hash, byte => referenceAlphabet[byte % referenceAlphabet.length]).join('');
}

function safeCheckoutUrl(value: string) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password;
  } catch { return false; }
}
