import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import {
  calendarBusy, getSchedule, instructorScheduleSchema, instructorSlotChecker,
  localConflicts, overlaps, scheduleSchema, slotChecker, slotHoldDeadline, syncedCalendarConflicts,
} from './availability.js';
import { BookingError, clientRejectionReason, day, isOnboardingFormPending, minute, purchaseTarget, requireAccess } from './contracts.js';
import type {
  Appointment, AppointmentView, BookingDependencies, InstructorSchedule,
  InstructorScheduleInput, Interval, PaymentAttempt, Purchase, Schedule, Service,
} from './contracts.js';
import type { BookingData, BookingStore } from './store.js';
import { Email, visitorDelivery } from './email.js';
import { flag, getPurchase, paymentReference, readPaymentSettings } from './payments.js';

export const staffStatuses = ['to_verify', 'awaiting_payment', 'confirmed', 'needs_resolution', 'closed', 'all'] as const;
type StaffStatus = typeof staffStatuses[number];

function staffStatus(attention: Purchase['attention'], sessions: readonly AppointmentView[]) {
  if (attention.includes('receipt_to_verify')) return 'to_verify';
  if (attention.length || sessions.some(session => session.status === 'unavailable')) return 'needs_resolution';
  if (sessions.every(session => session.status === 'expired' || session.status === 'cancelled')) return 'closed';
  if (sessions.some(session => session.status === 'confirmed')) return 'confirmed';
  if (sessions.some(session => session.status === 'confirmation_pending')) return 'confirmation_pending';
  return 'awaiting_payment';
}

const serviceSchema = z.object({
  id: z.string().min(1).max(128),
  programme: z.string().min(1).max(128).optional(),
  name: z.string().min(1).max(250),
  amountMinor: z.number().int().positive(),
  currency: z.string().regex(/^[A-Z]{3}$/),
  durationMinutes: z.number().int().min(1).max(1440),
  sessionCount: z.union([z.literal(1), z.literal(4)]),
  requiresIntake: z.boolean(),
  online: z.boolean(),
});

export type CreatePurchase = {
  requestKey: string; serviceId: string; intakeId?: string; intakeReceiptToken?: string; starts: number[];
};
type ScheduleRecord = Awaited<ReturnType<typeof getSchedule>>;

function intervals(service: Service, starts: readonly number[]) {
  if (starts.length !== service.sessionCount) throw new BookingError(422, 'invalid_session_count');
  const slots = starts.map(start => ({ start, end: start + service.durationMinutes * minute }));
  if (slots.some((slot, index) => slots.slice(index + 1).some(other => overlaps(slot, other)))) {
    throw new BookingError(409, 'slot_unavailable');
  }
  return slots;
}

function dateView(session: Appointment): AppointmentView {
  return {
    sessionId: session._id, start: new Date(session.start).toISOString(), end: new Date(session.end).toISOString(),
    zone: session.zone, status: session.status, eventStatus: session.calendar.event, meetStatus: session.calendar.meet,
    ...(session.instructorId ? { instructorId: session.instructorId } : {}),
  };
}

function changeId(sessionId: string, operationId?: string) {
  if (operationId === undefined) return;
  if (!operationId || operationId.length > 128) throw new BookingError(422, 'invalid_operation_id');
  return createHash('sha256').update(JSON.stringify([sessionId, operationId])).digest('hex');
}

async function changeReceipt(data: BookingData, id?: string, start?: number) {
  if (!id) return;
  const receipt = await data.get('changes', id);
  if (receipt && receipt.start !== start) throw new BookingError(409, 'booking_key_reused');
  return receipt?.result;
}

async function recordChange(data: BookingData, session: Appointment, id?: string, start?: number) {
  const result = dateView(session);
  if (id) await data.put('changes', { _id: id, start, result });
  return result;
}

export class Booking<P> {
  private readonly now: () => number;
  constructor(
    private readonly store: BookingStore,
    private readonly deps: BookingDependencies<P>,
    private readonly email: Email<P>,
    private readonly syncExternal?: () => Promise<void>,
  ) {
    this.now = deps.now ?? Date.now;
  }

  async availability(principal: P, serviceId: string, range: Interval, requestedInstructorId?: string) {
    await requireAccess(this.deps.access, principal, 'availability', { serviceId, instructorId: requestedInstructorId });
    const service = await this.service(serviceId);
    const buyer = requestedInstructorId ? undefined : await this.deps.access.buyer(principal);
    const instructorId = requestedInstructorId ?? (buyer?.clientId ? await this.deps.access.instructor?.(buyer.clientId) : undefined);
    return this.availableSlots(range, service.durationMinutes, undefined, instructorId);
  }

  async rescheduleAvailability(principal: P, sessionId: string, range: Interval) {
    const { purchase, session } = await this.getSession(sessionId);
    await requireAccess(this.deps.access, principal, 'session:reschedule', purchaseTarget(purchase, sessionId));
    if (session.status !== 'confirmed') throw new BookingError(409, 'invalid_appointment_transition');
    const instructorId = session.instructorId ?? purchase.instructorId ??
      (purchase.buyer.clientId ? await this.deps.access.instructor?.(purchase.buyer.clientId) : undefined);
    return this.availableSlots(range, purchase.service.durationMinutes, session, instructorId);
  }

  private async availableSlots(range: Interval, durationMinutes: number, moving?: Appointment, instructorId?: string) {
    const schedule = await getSchedule(this.store);
    if (!Number.isSafeInteger(range.start) || !Number.isSafeInteger(range.end) ||
      range.end <= range.start || range.end - range.start > 31 * day) throw new BookingError(422, 'invalid_availability_range');
    const now = this.now();
    const length = durationMinutes * minute;
    const start = Math.ceil(Math.max(range.start, now + schedule.noticeMinutes * minute) / minute) * minute;
    const end = Math.min(range.end, now + schedule.horizonDays * day - length + minute);
    if (start >= end) return { zone: schedule.zone, slots: [] };
    const window = { start, end: end + length };
    const [google, existing, syncedBefore, instructor] = await Promise.all([
      calendarBusy(this.deps.calendar, window, moving?.calendar.eventId),
      localConflicts(this.store, window, now, { excludeSessionId: moving?._id }),
      syncedCalendarConflicts(this.store, window, { excludeEventId: moving?.calendar.eventId, excludeSessionId: moving?._id }),
      instructorId ? this.store.get('instructorSchedules', instructorId) : Promise.resolve(undefined),
    ]);
    let synced = syncedBefore;
    if (this.shouldReconcileSynced(google, existing, synced)) {
      await this.reconcileExternal();
      synced = await syncedCalendarConflicts(this.store, window, { excludeEventId: moving?.calendar.eventId, excludeSessionId: moving?._id });
    }
    const check = slotChecker(schedule, now);
    const checkInstructor = instructorSlotChecker(schedule, instructor);
    const slots = [];
    for (let time = start; time < end; time += minute) {
      const slot = { start: time, end: time + length };
      if (time !== moving?.start && check(slot) && checkInstructor(slot) &&
        !google.some(item => overlaps(slot, item)) &&
        !existing.some(item => overlaps(slot, item)) &&
        !synced.some(item => overlaps(slot, item))) {
        slots.push({ start: new Date(slot.start).toISOString(), end: new Date(slot.end).toISOString(), zone: schedule.zone });
      }
    }
    return { zone: schedule.zone, slots };
  }

  async create(principal: P, input: CreatePurchase) {
    const buyer = await this.deps.access.buyer(principal);
    if (!buyer || !buyer.ownerId || !z.email().safeParse(buyer.email).success) throw new BookingError(403, 'booking_identity_required');
    await requireAccess(this.deps.access, principal, 'purchase:create', {
      ownerId: buyer.ownerId, clientId: buyer.clientId, serviceId: input.serviceId,
    });
    if (!input.requestKey || input.requestKey.length > 128) throw new BookingError(422, 'invalid_request_key');
    const requestHash = createHash('sha256').update(JSON.stringify([input.serviceId, input.intakeId ?? null, input.starts])).digest('hex');
    const existing = async (data: BookingData) => {
      const [record] = await data.find('purchases', { 'buyer.ownerId': buyer.ownerId, requestKey: input.requestKey }, { limit: 1 });
      if (record && record.requestHash !== requestHash) throw new BookingError(409, 'booking_key_reused');
      return record;
    };
    const prior = await existing(this.store);
    if (prior) return this.result(principal, prior._id);
    const service = await this.service(input.serviceId);
    if (!service.online && this.deps.paymentSettings && !(await this.deps.paymentSettings())?.inPersonAddress?.trim()) {
      throw new BookingError(409, 'in_person_unavailable');
    }
    if (this.deps.policy.eligible && !await this.deps.policy.eligible(buyer, service)) throw new BookingError(403, 'service_ineligible');
    if (input.intakeReceiptToken && !input.intakeId) {
      throw new BookingError(422, 'accepted_intake_required');
    }
    const schedule = await getSchedule(this.store);
    const instructorId = buyer.clientId ? await this.deps.access.instructor?.(buyer.clientId) : undefined;
    const requested = intervals(service, input.starts);
    const purchaseId = randomUUID();
    const sessions = requested.map(slot => this.appointment(purchaseId, buyer.clientId, slot, schedule.zone, instructorId));
    this.checkProgramme('create', service, [], sessions);
    if (input.intakeId && !await this.deps.access.acceptedIntake({
      reference: input.intakeId, buyer, serviceId: service.id, programme: service.programme, receiptToken: input.intakeReceiptToken,
    })) {
      throw new BookingError(422, 'accepted_intake_required');
    }
    await this.checkExternal(schedule, requested, undefined, instructorId);
    const holdsSlot = this.deps.demoManualPayment || Boolean(await readPaymentSettings(this.deps.paymentSettings));

    const saved = await this.store.transaction(async data => {
      const previous = await existing(data);
      if (previous) return previous;
      await this.checkLocal(data, schedule, requested, undefined, undefined, instructorId);
      const now = this.now();
      const purchase: Purchase = {
        _id: purchaseId, requestKey: input.requestKey, requestHash, buyer,
        ...(instructorId ? { instructorId } : {}),
        service, intakeId: input.intakeId,
        sessionIds: sessions.map(session => session._id), attemptIds: [], attention: [],
        createdAt: now,
        // A static QR remains usable until the appointment. An idle checkout must not block the calendar.
        expiresAt: holdsSlot ? Math.min(...requested.map(slot => slot.start)) : now + this.deps.policy.unpaidMinutes * minute,
        ...(holdsSlot && { holdsSlot: true, holdUntil: now + this.deps.policy.unpaidMinutes * minute }),
      };
      await data.put('purchases', purchase);
      for (const session of sessions) await data.put('sessions', session);
      return purchase;
    });
    return this.result(principal, saved._id);
  }

  async attachIntake(principal: P, purchaseId: string, intakeId: string, receiptToken: string) {
    await this.store.transaction(async data => {
      const purchase = await getPurchase(data, purchaseId);
      await requireAccess(this.deps.access, principal, 'checkout', purchaseTarget(purchase));
      const sessions = await this.sessions(data, purchase);
      if (sessions.every(session => session.status === 'cancelled')) {
        throw new BookingError(409, 'invalid_appointment_transition');
      }
      if (purchase.intakeId && purchase.intakeId !== intakeId) throw new BookingError(409, 'intake_already_attached');
      if (!await this.deps.access.acceptedIntake({
        reference: intakeId, buyer: purchase.buyer, serviceId: purchase.service.id,
        programme: purchase.service.programme, receiptToken,
      })) throw new BookingError(422, 'accepted_intake_required');
      if (purchase.intakeId === intakeId) return;
      await data.put('purchases', { ...purchase, intakeId });
    });
  }

  async result(principal: P, purchaseId: string) {
    const purchase = await getPurchase(this.store, purchaseId);
    await requireAccess(this.deps.access, principal, 'purchase:read', purchaseTarget(purchase));
    return this.resultView(principal, purchase);
  }

  async staff(principal: P, purchaseId: string) {
    const purchase = await getPurchase(this.store, purchaseId);
    const target = purchaseTarget(purchase);
    await requireAccess(this.deps.access, principal, 'staff:read', target);
    const stored = await this.store.snapshot(async data => {
      const current = await getPurchase(data, purchaseId);
      const sessions = await this.sessions(data, current);
      const attempts = [];
      for (const id of current.attemptIds) {
        const attempt = await data.get('payments', id);
        if (!attempt) continue;
        attempts.push(await this.staffAttempt(data, principal, attempt));
      }
      return { current, sessions, attempts };
    });
    const items = await Promise.all(stored.sessions.map(async session => {
      const sessionTarget = purchaseTarget(stored.current, session._id);
      const canMeet = await this.deps.access.allows(principal, 'meet:read', sessionTarget);
      const calendar = session.calendar;
      const canReadCalendarReference = canMeet && calendar.event !== 'not_requested';
      return {
        ...dateView(session), revision: session.revision,
        calendar: { event: calendar.event, meet: calendar.meet, failure: calendar.failure, nextCheck: calendar.dueAt,
          eventId: canReadCalendarReference ? calendar.eventId : undefined,
          conferenceRequestId: canReadCalendarReference && purchase.service.online ? calendar.conferenceRequestId : undefined,
          joinUrl: canMeet && session.status === 'confirmed' && calendar.meet === 'ready' ? calendar.joinUrl : undefined },
        links: await this.deps.access.staffLinks?.(principal, { ...sessionTarget, intakeId: stored.current.intakeId }),
        email: await this.deps.access.allows(principal, 'email:read', { ...sessionTarget, source: { id: session._id, type: 'booking' } })
          ? await this.email.status(principal, { id: session._id, type: 'booking' }) : undefined,
      };
    }));
    return {
      purchaseId, service: purchase.service, clientId: purchase.buyer.clientId,
      reference: stored.attempts.at(-1)?.reference ?? paymentReference(purchaseId),
      format: purchase.service.online ? 'online' : 'in_person',
      ...(stored.current.instructorId ? { instructorId: stored.current.instructorId } : {}),
      expiresAt: new Date(stored.current.expiresAt).toISOString(), paidAttemptId: stored.current.paidAttemptId,
      onboardingFormPending: await isOnboardingFormPending(stored.current, this.deps.access),
      attention: stored.current.attention, payment: stored.attempts, sessions: items,
    };
  }

  private async staffAttempt(data: BookingData, principal: P, attempt: PaymentAttempt) {
    const { checkoutUrl: _url, receipt, ...details } = attempt;
    if (!receipt) return { ...details, receipt: undefined };
    const matches = await data.find('payments', { 'receipt.sha256': receipt.sha256, purchaseId: { $ne: attempt.purchaseId } });
    const duplicateOf = [];
    for (const id of new Set(matches.map(match => match.purchaseId))) {
      const purchase = await data.get('purchases', id);
      if (purchase && await this.deps.access.allows(principal, 'staff:read', purchaseTarget(purchase))) duplicateOf.push(id);
    }
    const { uploadedAt, contentType, size, sha256, utr } = receipt;
    return { ...details, receipt: { uploadedAt, contentType, size, sha256Short: sha256.slice(0, 12), utr,
      duplicateOf: duplicateOf.length ? duplicateOf.sort() : undefined } };
  }

  async staffList(principal: P, after?: string, status: StaffStatus = 'all') {
    await requireAccess(this.deps.access, principal, 'staff:list');
    if (status === 'to_verify') return this.verificationQueue(principal, after);
    const items = [];
    for (;;) {
      const batch = await this.store.find('purchases', after ? { _id: { $gt: after } } : {}, { sort: { _id: 1 }, limit: 50 });
      for (const purchase of batch) {
        if (!await this.deps.access.allows(principal, 'staff:read', purchaseTarget(purchase))) continue;
        const row = await this.staffRow(principal, purchase);
        if (status !== 'all' && row.status !== status) continue;
        if (items.length === 50) return { items, next: items[49].purchaseId };
        items.push(row);
      }
      if (batch.length < 50) return { items };
      after = batch.at(-1)!._id;
    }
  }

  private async verificationQueue(principal: P, after?: string) {
    const cursor = after ? /^(\d+):(.+)$/.exec(after) : null;
    if (after && (!cursor || !Number.isSafeInteger(Number(cursor[1])))) {
      throw new BookingError(400, 'invalid_verification_cursor');
    }
    let time = cursor ? Number(cursor[1]) : undefined;
    let attemptId = cursor?.[2];
    const query = { method: 'manual_upi', status: 'pending', review: { $exists: false } };
    const options = { sort: { 'receipt.uploadedAt': 1, _id: 1 } as const, limit: 50 };
    const items = [];
    let next: string | undefined;
    for (;;) {
      const tied = time !== undefined && attemptId ? await this.store.find('payments', {
        ...query, 'receipt.uploadedAt': time, _id: { $gt: attemptId },
      }, options) : [];
      const later = tied.length < 50 ? await this.store.find('payments', {
        ...query, 'receipt.uploadedAt': time === undefined ? { $exists: true } : { $gt: time },
      }, { ...options, limit: 50 - tied.length }) : [];
      for (const attempt of [...tied, ...later]) {
        time = attempt.receipt!.uploadedAt;
        attemptId = attempt._id;
        const purchase = await this.store.get('purchases', attempt.purchaseId);
        if (!purchase?.attention.includes('receipt_to_verify') || purchase.attemptIds.at(-1) !== attempt._id ||
          !await this.deps.access.allows(principal, 'staff:read', purchaseTarget(purchase))) continue;
        const row = await this.staffRow(principal, purchase);
        if (row.status !== 'to_verify') continue;
        if (items.length === 50) return { items, next };
        items.push(row);
        next = `${time}:${attemptId}`;
      }
      if (tied.length + later.length < 50) return { items };
    }
  }

  private async staffRow(principal: P, purchase: Purchase) {
    const { view, current, payment } = await this.purchaseView(principal, purchase);
    return {
      ...view, attention: current.attention, format: current.service.online ? 'online' : 'in_person',
      reference: payment?.reference ?? paymentReference(current._id),
      receiptUploadedAt: payment?.receipt ? new Date(payment.receipt.uploadedAt).toISOString() : undefined,
      status: staffStatus(current.attention, view.sessions),
    };
  }

  async clientPurchases(principal: P, clientId: string, after?: string) {
    await requireAccess(this.deps.access, principal, 'client:bookings', { clientId });
    const candidates = await this.store.find('purchases', {
      'buyer.clientId': clientId, ...(after ? { _id: { $gt: after } } : {}),
    }, { sort: { _id: 1 }, limit: 51 });
    const page = candidates.slice(0, 50);
    const items = [];
    for (const purchase of page) {
      if (await this.deps.access.allows(principal, 'purchase:read', purchaseTarget(purchase))) {
        items.push(await this.resultView(principal, purchase));
      }
    }
    return { items, next: candidates.length > 50 ? page.at(-1)?._id : undefined };
  }

  async session(principal: P, sessionId: string) {
    const { purchase, session } = await this.getSession(sessionId);
    await requireAccess(this.deps.access, principal, 'session:read', purchaseTarget(purchase, sessionId));
    return { ...dateView(session), purchaseId: purchase._id, clientId: purchase.buyer.clientId, revision: session.revision };
  }

  async pendingConfirmations() {
    return this.store.find('confirmations', { published: false }, { sort: { occurredAt: 1, _id: 1 }, limit: 25 });
  }

  async acknowledgeConfirmation(id: string) {
    await this.store.transaction(async data => {
      const event = await data.get('confirmations', id);
      if (event && !event.published) await data.put('confirmations', { ...event, published: true });
    });
  }

  async meeting(principal: P, sessionId: string) {
    const { purchase, session } = await this.getSession(sessionId);
    const target = purchaseTarget(purchase, sessionId);
    await requireAccess(this.deps.access, principal, 'session:read', target);
    await requireAccess(this.deps.access, principal, 'meet:read', target);
    const active = session.status === 'confirmed';
    const { calendar } = session;
    const calendarRequested = active && calendar.event !== 'not_requested';
    return {
      ...dateView(session), purchaseId: purchase._id, clientId: purchase.buyer.clientId,
      eventId: calendarRequested ? calendar.eventId : undefined,
      conferenceRequestId: calendarRequested && purchase.service.online ? calendar.conferenceRequestId : undefined,
      joinUrl: active && calendar.meet === 'ready' ? calendar.joinUrl : undefined,
    };
  }

  async setSchedule(principal: P, input: Schedule) {
    await requireAccess(this.deps.access, principal, 'staff:schedule');
    const schedule = scheduleSchema.parse(input);
    return this.store.transaction(async data => {
      const prior = await data.get('schedule', 'business');
      await data.put('schedule', { ...schedule, _id: 'business', revision: (prior?.revision ?? 0) + 1 });
      return schedule;
    });
  }

  async readSchedule(principal: P) {
    await requireAccess(this.deps.access, principal, 'staff:schedule');
    const { _id, revision, ...schedule } = await getSchedule(this.store);
    return schedule;
  }

  async readInstructorSchedule(principal: P, instructorId: string): Promise<InstructorScheduleInput & { instructorId: string; configured: boolean }> {
    await requireAccess(this.deps.access, principal, 'instructor:schedule', { instructorId });
    if (this.deps.access.isInstructor && !this.deps.access.isInstructor(instructorId)) {
      throw new BookingError(404, 'instructor_not_found');
    }
    const stored = await this.store.get('instructorSchedules', instructorId);
    if (!stored) return { instructorId, configured: false, active: true, blocked: [] };
    return {
      instructorId,
      configured: true,
      active: stored.active,
      zone: stored.zone,
      hours: stored.hours,
      blocked: stored.blocked,
    };
  }

  async setInstructorSchedule(principal: P, instructorId: string, input: unknown) {
    await requireAccess(this.deps.access, principal, 'instructor:schedule', { instructorId });
    if (this.deps.access.isInstructor && !this.deps.access.isInstructor(instructorId)) {
      throw new BookingError(404, 'instructor_not_found');
    }
    const parsed = instructorScheduleSchema.parse(input);
    return this.store.transaction(async data => {
      const prior = await data.get('instructorSchedules', instructorId);
      const record: InstructorSchedule = {
        _id: instructorId,
        instructorId,
        active: parsed.active,
        ...(parsed.zone !== undefined ? { zone: parsed.zone } : {}),
        ...(parsed.hours !== undefined ? { hours: parsed.hours } : {}),
        blocked: parsed.blocked,
        revision: (prior?.revision ?? 0) + 1,
        updatedAt: this.now(),
      };
      await data.put('instructorSchedules', record);
      return {
        instructorId: record.instructorId,
        configured: true,
        active: record.active,
        zone: record.zone,
        hours: record.hours,
        blocked: record.blocked,
      };
    });
  }

  async reschedule(principal: P, sessionId: string, start: number, operationId?: string) {
    const { purchase, session } = await this.getSession(sessionId);
    await requireAccess(this.deps.access, principal, 'session:reschedule', purchaseTarget(purchase, sessionId));
    const key = changeId(sessionId, operationId);
    const receipt = await changeReceipt(this.store, key, start);
    if (receipt) return receipt;
    if (session.status !== 'confirmed') throw new BookingError(409, 'invalid_appointment_transition');
    const schedule = await getSchedule(this.store);
    const instructorId = session.instructorId ?? purchase.instructorId ??
      (purchase.buyer.clientId ? await this.deps.access.instructor?.(purchase.buyer.clientId) : undefined);
    const slot = { start, end: start + purchase.service.durationMinutes * minute };
    if (start !== session.start) await this.checkExternal(schedule, [slot], session.calendar.eventId, instructorId);
    const result = await this.store.transaction(async data => {
      const previous = await changeReceipt(data, key, start);
      if (previous) return previous;
      const fresh = await getPurchase(data, purchase._id);
      const before = await this.sessions(data, fresh);
      const current = before.find(item => item._id === sessionId);
      if (!current || current.revision !== session.revision || current.status !== 'confirmed') {
        throw new BookingError(409, 'appointment_changed');
      }
      if (start === current.start) return recordChange(data, current, key, start);
      this.checkChange('reschedule', fresh, [start], current);
      const next = {
        ...current, ...slot, zone: schedule.zone, revision: current.revision + 1,
        ...(instructorId ? { instructorId } : {}),
      };
      this.checkProgramme('reschedule', fresh.service, before, before.map(item => item._id === sessionId ? next : item));
      await this.checkLocal(data, schedule, [slot], sessionId, current.calendar.eventId, instructorId);
      await this.email.prepareChange(data, current);
      if (this.deps.calendar.syncEnabled !== false) {
        current.calendar.event = 'pending';
        current.calendar.dueAt = this.now();
        delete current.calendar.failure;
      }
      next.calendar = current.calendar;
      await data.put('sessions', next);
      await this.email.queueNotice(data, fresh, next, 'rescheduled');
      await this.email.queueNotice(data, fresh, next, 'reminder');
      return recordChange(data, next, key, start);
    });
    this.deps.onWorkQueued?.();
    return result;
  }

  async cancel(principal: P, sessionId: string, operationId?: string) {
    const { purchase } = await this.getSession(sessionId);
    await requireAccess(this.deps.access, principal, 'session:cancel', purchaseTarget(purchase, sessionId));
    const key = changeId(sessionId, operationId);
    const result = await this.store.transaction(async data => {
      const previous = await changeReceipt(data, key);
      if (previous) return previous;
      const fresh = await getPurchase(data, purchase._id);
      const before = await this.sessions(data, fresh);
      const current = before.find(session => session._id === sessionId)!;
      if (current.status === 'cancelled') return recordChange(data, current, key);
      if (current.status === 'expired') throw new BookingError(409, 'invalid_appointment_transition');
      this.checkChange('cancel', fresh, [], current);
      const confirmed = current.status === 'confirmed';
      const toCancel = confirmed ? [current] : before;
      const proposed = before.map(item => toCancel.includes(item) ? { ...item, status: 'cancelled' as const } : item);
      this.checkProgramme('cancel', fresh.service, before, proposed);
      for (const session of toCancel) {
        await this.email.prepareChange(data, session);
        session.status = 'cancelled';
        session.revision++;
        if (confirmed) {
          if (this.deps.calendar.syncEnabled !== false) {
            session.calendar.event = 'pending';
            session.calendar.meet = 'cancelled';
            delete session.calendar.joinUrl;
            delete session.calendar.failure;
            session.calendar.dueAt = this.now();
          }
          await this.email.queueNotice(data, fresh, session, 'cancelled');
        }
        await data.put('sessions', session);
      }
      if (!confirmed) {
        fresh.unpaidClosedAt = this.now();
        delete fresh.confirmAt;
        if (fresh.paidAttemptId) flag(fresh, 'paid_after_expiry_or_cancellation');
        await data.put('purchases', fresh);
      }
      return recordChange(data, current, key);
    });
    this.deps.onWorkQueued?.();
    return result;
  }

  async resolve(principal: P, purchaseId: string, starts: number[]) {
    const purchase = await getPurchase(this.store, purchaseId);
    await requireAccess(this.deps.access, principal, 'staff:resolve', purchaseTarget(purchase));
    await this.confirm(purchase, starts);
  }

  async runDue() {
    const [pending, expiring] = await Promise.all([
      this.store.find('purchases', { confirmAt: { $lte: this.now() } }, { sort: { confirmAt: 1 }, limit: 50 }),
      this.store.find('purchases', {
        expiresAt: { $lte: this.now() }, paidAttemptId: { $exists: false }, unpaidClosedAt: { $exists: false },
      }, { sort: { expiresAt: 1 }, limit: 50 }),
    ]);
    for (const purchase of expiring) {
      await this.store.transaction(async data => {
        const current = await getPurchase(data, purchase._id);
        if (current.paidAttemptId || current.unpaidClosedAt !== undefined || current.expiresAt > this.now()) return;
        current.unpaidClosedAt = this.now();
        for (const session of await this.sessions(data, current)) {
          if (session.status !== 'awaiting_payment') continue;
          session.status = 'expired';
          await data.put('sessions', session);
        }
        await data.put('purchases', current);
      });
    }
    for (const purchase of pending) {
      try { await this.confirm(purchase); }
      catch (error) {
        if (!(error instanceof BookingError)) throw error;
        await this.store.transaction(async data => {
          const current = await getPurchase(data, purchase._id);
          if (current.confirmAt === undefined || current.confirmAt > this.now()) return;
          if (error.code === 'slot_unavailable' || error.code === 'programme_schedule_not_allowed') {
            delete current.confirmAt;
            flag(current, 'slot_unavailable');
            for (const session of await this.sessions(data, current)) {
              if (session.status !== 'confirmation_pending') continue;
              session.status = 'unavailable';
              await data.put('sessions', session);
            }
          } else if (error.code === 'payment_review_required') {
            delete current.confirmAt;
          } else {
            if (error.code === 'calendar_availability_unavailable') flag(current, 'calendar_unavailable');
            current.confirmAt = this.now() + minute;
          }
          await data.put('purchases', current);
        });
      }
    }
    await this.purgeReceipts();
  }

  private async purgeReceipts() {
    const now = this.now();
    const due = { deleteAfter: { $lte: now }, deletedAt: { $exists: false } };
    const projection = { data: 0 } as const;
    if (!(await this.store.find('receipts', due, { projection, limit: 1 })).length) return;
    await this.store.transaction(async data => {
      const files = await data.find('receipts', due, { projection, sort: { deleteAfter: 1 }, limit: 50 });
      for (const file of files) {
        delete file.data;
        await data.put('receipts', { ...file, deletedAt: now });
      }
    });
  }

  private async confirm(purchase: Purchase, override?: number[]) {
    const schedule = await getSchedule(this.store);
    const original = await this.sessions(this.store, purchase);
    if (!override && original.some(session => session.status !== 'confirmation_pending')) return;
    const instructorId = purchase.instructorId ??
      (purchase.buyer.clientId ? await this.deps.access.instructor?.(purchase.buyer.clientId) : undefined);
    const slots = override ? intervals(purchase.service, override) : original;
    await this.checkExternal(schedule, slots, undefined, instructorId);
    await this.store.transaction(async data => {
      const current = await getPurchase(data, purchase._id);
      const payment = current.paidAttemptId ? await data.get('payments', current.paidAttemptId) : undefined;
      const before = await this.sessions(data, current);
      const allowed = override ? ['confirmation_pending', 'unavailable', 'expired', 'cancelled', 'awaiting_payment'] : ['confirmation_pending'];
      if (before.some(session => !allowed.includes(session.status))) {
        if (override) throw new BookingError(409, 'invalid_appointment_transition');
        return;
      }
      if (!payment || payment.status !== 'successful' || payment.refundedMinor > 0 ||
        current.attention.includes('multiple_payments') || current.attention.includes('provider_mismatch')) {
        throw new BookingError(409, 'payment_review_required');
      }
      // An event already used by a cancelled appointment must never be repurposed.
      if (before.some(session => session.calendar.event !== 'not_requested')) throw new BookingError(409, 'invalid_appointment_transition');
      if (override) this.checkChange('resolve', current, override);
      const confirmed: Appointment[] = before.map((session, index) => ({
        ...session, start: slots[index].start, end: slots[index].end, zone: schedule.zone,
        ...(instructorId ? { instructorId } : {}),
        status: 'confirmed', revision: session.revision + 1,
        calendar: this.deps.calendar.syncEnabled === false ? session.calendar : {
          ...session.calendar, event: 'pending', meet: current.service.online ? 'pending' : 'not_requested', dueAt: this.now(),
        },
      }));
      this.checkProgramme(override ? 'resolve' : 'create', current.service, override ? before : [], confirmed);
      await this.checkLocal(data, schedule, slots, undefined, undefined, instructorId, purchase._id);
      delete current.confirmAt;
      if (instructorId) current.instructorId = instructorId;
      current.attention = current.attention.filter(item => !['slot_unavailable', 'calendar_unavailable', 'paid_after_expiry_or_cancellation'].includes(item));
      await data.put('purchases', current);
      for (const session of confirmed) await data.put('sessions', session);
      for (const session of confirmed) {
        await this.email.queueNotice(data, current, session, 'confirmation');
        await this.email.queueNotice(data, current, session, 'reminder');
        if (this.deps.publishConfirmations && session.clientId) {
          await data.put('confirmations', {
            _id: session._id + ':' + session.revision, sessionId: session._id,
            clientId: session.clientId, revision: session.revision, occurredAt: this.now(), published: false
          });
        }
      }
    });
    this.deps.onWorkQueued?.();
  }

  private async service(id: string) {
    const service = serviceSchema.safeParse(await this.deps.catalogue(id));
    if (!service.success || service.data.id !== id || (service.data.sessionCount === 4 && !this.deps.policy.programme)) {
      throw new BookingError(409, 'service_unavailable');
    }
    return service.data;
  }

  private shouldReconcileSynced(google: readonly Interval[], existing: readonly Interval[], synced: readonly Interval[]) {
    if (!this.deps.calendar.listEvents || !this.syncExternal) return false;
    const staleSynced = synced.some(item => !google.some(busy => overlaps(item, busy)));
    const uncoveredGoogle = google.some(busy => !synced.some(item => overlaps(busy, item)) && !existing.some(item => overlaps(busy, item)));
    return staleSynced || uncoveredGoogle;
  }

  private async reconcileExternal() {
    if (!this.syncExternal) return;
    try {
      await this.syncExternal();
    } catch {
      throw new BookingError(503, 'calendar_availability_unavailable');
    }
  }

  private async checkExternal(schedule: ScheduleRecord, slots: readonly Interval[], excludeEventId?: string, instructorId?: string) {
    const check = slotChecker(schedule, this.now());
    if (!slots.every(check)) throw new BookingError(409, 'slot_unavailable');
    const instructor = instructorId ? await this.store.get('instructorSchedules', instructorId) : undefined;
    const checkInstructor = instructorSlotChecker(schedule, instructor);
    if (!slots.every(checkInstructor)) throw new BookingError(409, 'slot_unavailable');
    const busy = await Promise.all(slots.map(slot => calendarBusy(this.deps.calendar, slot, excludeEventId)));
    if (this.deps.calendar.listEvents && this.syncExternal) {
      const range = { start: Math.min(...slots.map(slot => slot.start)), end: Math.max(...slots.map(slot => slot.end)) };
      const [synced, existing] = await Promise.all([
        syncedCalendarConflicts(this.store, range, { excludeEventId }),
        localConflicts(this.store, range, this.now()),
      ]);
      const flattened = busy.flat();
      if (this.shouldReconcileSynced(flattened, existing, synced)) {
        await this.reconcileExternal();
      }
    }
    if (slots.some((slot, index) => busy[index].some(item => overlaps(slot, item)))) {
      throw new BookingError(409, 'slot_unavailable');
    }
  }

  private async checkLocal(
    data: BookingData,
    schedule: ScheduleRecord,
    slots: readonly Interval[],
    excludeSession?: string,
    excludeEventId?: string,
    instructorId?: string,
    excludePurchaseId?: string,
  ) {
    const current = await getSchedule(data);
    if (current.revision !== schedule.revision) throw new BookingError(409, 'schedule_changed');
    const check = slotChecker(current, this.now());
    const instructor = instructorId ? await data.get('instructorSchedules', instructorId) : undefined;
    const checkInstructor = instructorSlotChecker(current, instructor);
    for (const slot of slots) {
      if (!check(slot) || !checkInstructor(slot) ||
        (await localConflicts(data, slot, this.now(), { excludeSessionId: excludeSession, excludePurchaseId })).length > 0 ||
        (await syncedCalendarConflicts(data, slot, { excludeEventId, excludeSessionId: excludeSession })).length > 0) {
        throw new BookingError(409, 'slot_unavailable');
      }
    }
  }

  private checkProgramme(operation: 'create' | 'resolve' | 'reschedule' | 'cancel', service: Service,
    previous: readonly Appointment[], proposed: readonly Appointment[]) {
    if (service.sessionCount === 4 && !this.deps.policy.programme?.({ operation, service, previous, proposed })) {
      throw new BookingError(409, 'programme_schedule_not_allowed');
    }
  }

  private checkChange(operation: 'reschedule' | 'cancel' | 'resolve', purchase: Purchase, starts: readonly number[], session?: Appointment) {
    if (!this.deps.policy.change({ operation, purchase, starts, session, now: this.now() })) {
      throw new BookingError(409, 'appointment_change_not_allowed');
    }
  }

  private appointment(purchaseId: string, clientId: string | undefined, slot: Interval, zone: string, instructorId?: string): Appointment {
    const id = randomUUID();
    return {
      ...slot, _id: id, purchaseId, clientId, ...(instructorId ? { instructorId } : {}), zone, status: 'awaiting_payment', revision: 0,
      calendar: {
        eventId: id.replaceAll('-', ''), conferenceRequestId: randomUUID(), event: 'not_requested', meet: 'not_requested',
      },
    };
  }

  private async sessions(data: BookingData, purchase: Purchase) {
    const items: Appointment[] = [];
    for (const id of purchase.sessionIds) {
      const session = await data.get('sessions', id);
      if (!session || session.purchaseId !== purchase._id) throw new Error('Missing purchase session');
      items.push(session);
    }
    return items;
  }

  private async getSession(sessionId: string) {
    const session = await this.store.get('sessions', sessionId);
    if (!session) throw new BookingError(404, 'session_not_found');
    return { session, purchase: await getPurchase(this.store, session.purchaseId) };
  }

  private async resultView(principal: P, purchase: Purchase) {
    return (await this.purchaseView(principal, purchase)).view;
  }

  private async purchaseView(principal: P, requested: Purchase) {
    const { purchase, sessions, payment, delivery } = await this.store.snapshot(async data => {
      const purchase = await getPurchase(data, requested._id);
      const sessions = await this.sessions(data, purchase);
      const attemptId = purchase.paidAttemptId ?? purchase.attemptIds.at(-1);
      const payment = attemptId ? await data.get('payments', attemptId) : undefined;
      const delivery = [];
      for (const session of sessions) delivery.push(await visitorDelivery(data, session, purchase.buyer.email));
      return { purchase, sessions, payment, delivery };
    });
    const expired = !purchase.paidAttemptId && purchase.expiresAt <= this.now();
    const sessionStatus = (session: Appointment) => expired && session.status === 'awaiting_payment' ? 'expired' : session.status;
    const items = await Promise.all(sessions.map(async (session, index) => ({
      ...dateView(session), status: sessionStatus(session), email: delivery[index],
      joinUrl: session.status === 'confirmed' && session.calendar.meet === 'ready' &&
        await this.deps.access.allows(principal, 'meet:read', purchaseTarget(purchase, session._id))
        ? session.calendar.joinUrl : undefined,
    })));
    const canCheckout = !expired && purchase.unpaidClosedAt === undefined &&
      await this.deps.access.allows(principal, 'checkout', purchaseTarget(purchase));
    const onboardingFormPending = await isOnboardingFormPending(purchase, this.deps.access);
    let nextAction = 'contact_staff';
    if (payment?.status === 'successful') {
      if (!payment.refundedMinor && !purchase.attention.includes('multiple_payments') && !purchase.attention.includes('provider_mismatch')) {
        if (sessions.some(session => session.status === 'confirmation_pending') && purchase.confirmAt !== undefined) nextAction = 'wait_for_confirmation';
        else if (sessions.some(session => session.status === 'confirmed')) nextAction = 'view_appointment';
        if (onboardingFormPending && nextAction !== 'contact_staff') nextAction = 'fill_onboarding_form';
      }
    } else if (!expired && purchase.unpaidClosedAt === undefined && payment?.status === 'pending' && !payment.review) {
      if (payment.method === 'manual_upi') {
        nextAction = payment.receipt ? 'awaiting_verification' : canCheckout ? 'upload_receipt' : 'wait_for_payment';
      } else {
        nextAction = canCheckout ? 'resume_checkout' : 'wait_for_payment';
      }
    } else if (canCheckout && purchase.attemptIds.length < this.deps.policy.maxPaymentAttempts) {
      nextAction = payment ? 'retry_payment' : 'checkout';
    }
    const holdUntil = slotHoldDeadline(purchase);
    const view = {
      purchaseId: purchase._id,
      service: { id: purchase.service.id, name: purchase.service.name, sessionCount: purchase.service.sessionCount },
      payment: {
        status: payment?.status ?? 'not_started', amountMinor: payment?.amountMinor ?? purchase.service.amountMinor,
        currency: payment?.currency ?? purchase.service.currency, refundedMinor: payment?.refundedMinor ?? 0,
        ...(payment && { method: payment.method ?? 'gateway', reference: payment.reference }),
        ...(payment?.receipt && { receiptUploadedAt: new Date(payment.receipt.uploadedAt).toISOString() }),
        rejectionReason: clientRejectionReason(payment),
      },
      ...(holdUntil !== undefined && { holdUntil: new Date(holdUntil).toISOString() }),
      expiresAt: new Date(purchase.expiresAt).toISOString(), sessions: items, nextAction, onboardingFormPending,
    };
    return { current: purchase, payment, view };
  }
}
