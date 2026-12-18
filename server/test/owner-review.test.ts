import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { MongoClient } from 'mongodb';
import { createBooking, createMongoBookingStore, day, minute } from '../src/booking/index.js';
import type { BookingStore, Calendar } from '../src/booking/index.js';
import { ruhmayaNotices } from '../src/booking/ruhmaya-notices.js';
import { iso, setup, start } from './fixtures/booking.js';
import { openBookingApp, png, purchases, staffPurchases } from './fixtures/owner-review.js';

const now = start - day;
const bytes = Buffer.from('%PDF-fixture');
const pdf = 'application/pdf';

async function reviewFixture(store?: BookingStore) {
  const fixture = await setup(store);
  const { dependencies } = fixture;
  const notices = ruhmayaNotices({ origin: 'https://ruhmaya.example', ownerEmail: 'owner@example.com' });
  const ops = createBooking(fixture.store, {
    ...dependencies,
    policy: { ...dependencies.policy, ownerEmail: 'owner@example.com', ...notices },
    paymentSettings: async () => ({ upiId: 'ruhmaya@upi', payeeName: 'RUHMAYA', qrFileId: 'qr' }),
    staffActorId: caller => caller,
  });
  async function receipt(caller: 'alice' | 'bob' = 'alice', starts = [start], serviceId = 'clarity') {
    const purchase = await ops.booking.create(caller, { requestKey: randomUUID(), serviceId, starts });
    const attempt = await ops.payments.startManual(caller, purchase.purchaseId);
    await ops.payments.submitReceipt(caller, purchase.purchaseId, attempt.attemptId, bytes, pdf, '012345678901');
    return { ...attempt, purchaseId: purchase.purchaseId };
  }
  async function work() {
    await ops.booking.runDue();
    await ops.calendar.runDue();
    await ops.email.runDue();
  }
  function review(attempt: { purchaseId: string; attemptId: string }, decision: 'approve' | 'reject' = 'approve', reason?: string) {
    return ops.payments.reviewReceipt('staff', attempt.purchaseId, attempt.attemptId, decision, reason);
  }
  return { ...fixture, ...ops, receipt, review, work };
}

test('approve confirms the booking and queues calendar and confirmation emails', async () => {
  const f = await reviewFixture();
  const attempt = await f.receipt();
  const result = await f.review(attempt);
  assert.equal(result.status, 'successful');
  assert.deepEqual(result.review, { decision: 'approve', by: 'staff', at: now });
  const paid = await f.store.get('purchases', attempt.purchaseId);
  assert.equal(paid?.confirmAt, now);
  assert.deepEqual(paid?.attention, []);
  await f.work();
  const detail = await f.booking.staff('staff', attempt.purchaseId);
  assert.equal(detail.sessions[0].status, 'confirmed');
  assert.ok(detail.sessions[0].calendar.joinUrl);
  assert.equal(f.syncCalls.length, 1);
  const emails = [...f.sent.values()].filter(email => /session is confirmed|Session confirmed/.test(email.subject));
  assert.deepEqual(emails.map(email => email.to).sort(), ['alice@example.com', 'owner@example.com']);
  assert.ok([...f.sent.values()].some(email => email.text.includes('https://meet.google.com/')));
});

async function doubleApprove(store?: BookingStore) {
  const f = await reviewFixture(store);
  const attempt = await f.receipt();
  const [first, second] = await Promise.all([f.review(attempt), f.review(attempt)]);
  assert.deepEqual(first, second);
  await f.work();
  await f.work();
  assert.equal(f.syncCalls.length, 1);
  assert.equal((await f.store.find('paymentEvents')).length, 1);
  assert.equal((await f.store.find('email')).filter(mail => mail.booking?.kind === 'confirmation').length, 2);
  return { f, attempt };
}

test('double approve confirms once on a double-click', () => doubleApprove());

test('reject then approve on the same attempt is rejected with payment_already_reviewed', async () => {
  const f = await reviewFixture();
  const attempt = await f.receipt();
  const first = await f.review(attempt, 'reject', 'Receipt unclear');
  assert.deepEqual(await f.review(attempt, 'reject'), first);
  await assert.rejects(f.review(attempt), { status: 409, code: 'payment_already_reviewed' });
});

test('reject needs a reason and an attempt needs a receipt', async () => {
  const f = await reviewFixture();
  const { purchaseId } = await f.booking.create('alice', { requestKey: 'missing-receipt', serviceId: 'clarity', starts: [start] });
  const attempt = { ...await f.payments.startManual('alice', purchaseId), purchaseId };
  await assert.rejects(f.review(attempt), { status: 409, code: 'receipt_required' });
  await f.payments.submitReceipt('alice', purchaseId, attempt.attemptId, bytes, pdf);
  for (const reason of [undefined, '  ', 'x'.repeat(301)]) {
    await assert.rejects(f.review(attempt, 'reject', reason), { status: 422, code: 'review_reason_required' });
  }
  assert.equal((await f.store.get('payments', attempt.attemptId))?.review, undefined);
});

test('reject queues the rejection email and the client can upload a new receipt and get approved', async () => {
  const f = await reviewFixture();
  const attempt = await f.receipt();
  await f.review(attempt, 'reject', 'Amount does not match (012345678901)');
  await f.email.runDue();
  const rejection = [...f.sent.values()].find(mail => mail.subject === 'Action needed for your RUHMAYA booking');
  assert.equal(rejection?.to, 'alice@example.com');
  assert.match(rejection!.text, /Amount does not match \(\[removed\]\)/);
  const result = await f.booking.result('alice', attempt.purchaseId);
  assert.equal(result.nextAction, 'retry_payment');
  assert.equal(result.payment.rejectionReason, 'Amount does not match ([removed])');
  const retry = await f.payments.startManual('alice', attempt.purchaseId);
  assert.notEqual(retry.attemptId, attempt.attemptId);
  assert.equal(retry.reference, attempt.reference);
  await f.payments.submitReceipt('alice', attempt.purchaseId, retry.attemptId, png, 'image/png');
  await f.review({ ...retry, purchaseId: attempt.purchaseId });
  await f.work();
  assert.equal((await f.booking.staff('staff', attempt.purchaseId)).sessions[0].status, 'confirmed');
});

test('rejection omits a hold deadline once its review window has expired', async () => {
  const f = await reviewFixture();
  const attempt = await f.receipt();
  const purchase = await f.store.get('purchases', attempt.purchaseId);
  assert(purchase?.holdsSlot);
  f.setClock(purchase.expiresAt);

  await f.review(attempt, 'reject', 'Receipt unclear');
  await f.email.runDue();
  const rejection = [...f.sent.values()].find(mail => mail.subject === 'Action needed for your RUHMAYA booking');
  assert(rejection);
  assert.doesNotMatch(rejection.text, /Your slot is held until/);
  assert.equal((await f.booking.result('alice', attempt.purchaseId)).nextAction, 'contact_staff');
});

test('approve after the slot was taken marks needs resolution', async () => {
  const f = await reviewFixture();
  const attempt = await f.receipt();
  f.blocked.push({ start, end: start + 45 * minute });
  await f.review(attempt);
  await f.work();
  assert.equal(f.syncCalls.length, 0);
  const { items } = await f.booking.staffList('staff', undefined, 'needs_resolution');
  assert.equal(items[0].purchaseId, attempt.purchaseId);
  assert.deepEqual(items[0].attention, ['slot_unavailable']);
});

async function mountedReceipt(t: Parameters<typeof openBookingApp>[0], calendar?: Calendar) {
  const f = await openBookingApp(t, undefined, calendar);
  await f.configurePayments();
  const created = await f.request(purchases, 'POST', f.client, { requestKey: 'receipt', serviceId: 'clarity', starts: [iso(start)] });
  assert.equal(created.status, 201, await created.clone().text());
  const { purchaseId } = await created.json();
  const payment = await f.request(`${purchases}/${purchaseId}/manual-payment`, 'POST', f.client);
  assert.equal(payment.status, 200, await payment.clone().text());
  const { attemptId } = await payment.json();
  const attemptPath = `${purchases}/${purchaseId}/attempts/${attemptId}`;
  assert.equal((await f.blob(attemptPath + '/receipt', 'POST', bytes, pdf, f.client)).status, 200);
  return { ...f, purchaseId, attemptPath, staffAttempt: `${staffPurchases}/${purchaseId}/attempts/${attemptId}` };
}

test('approval and a Calendar retry request keep an availability-only booking confirmed without scheduling Calendar', async t => {
  let calendarCalls = 0;
  const f = await mountedReceipt(t, {
    syncEnabled: false,
    async busy() { return []; },
    async sync() { calendarCalls++; throw new Error('Calendar sync is disabled'); },
    async cancel() { calendarCalls++; throw new Error('Calendar sync is disabled'); },
  });
  const workers = f.app.booking!;
  const approve = () => f.request(f.staffAttempt + '/review', 'POST', f.owner, { decision: 'approve' });
  const first = await approve();
  assert.equal(first.status, 200);
  await workers.booking.runDue();
  const detail = async () => {
    const response = await f.request(staffPurchases + '/' + f.purchaseId, 'GET', f.owner);
    assert.equal(response.status, 200);
    return response.json();
  };
  const { sessions: [session] } = await detail();
  const retry = await f.request('/api/owner/booking/sessions/' + session.sessionId + '/calendar/retry', 'POST', f.owner, {});
  assert.equal(retry.status, 409);
  assert.equal((await retry.json()).error.code, 'calendar_retry_unavailable');
  assert.deepEqual(await (await approve()).json(), await first.json());
  await workers.booking.runDue();
  await workers.calendar.runDue();
  await workers.email.runDue();

  const confirmed = await detail();
  assert.equal(confirmed.payment[0].status, 'successful');
  assert.equal(confirmed.sessions[0].status, 'confirmed');
  assert.deepEqual(confirmed.sessions[0].calendar, { event: 'not_requested', meet: 'not_requested' });
  assert.equal(calendarCalls, 0);
  const confirmations = [...f.sent.values()].filter(mail => /session is confirmed|^Session confirmed/.test(mail.subject));
  assert.deepEqual(confirmations.map(mail => mail.to).sort(), [`${confirmed.clientId}@example.com`, 'owner@example.com'].sort());
});

test('clients and signed-out users cannot list, view or review receipts (403/401)', async t => {
  const f = await mountedReceipt(t);
  for (const [path, method, body] of [
    [staffPurchases, 'GET'], [f.staffAttempt + '/receipt', 'GET'], [f.staffAttempt + '/review', 'POST', { decision: 'approve' }],
  ] as const) {
    assert.equal((await f.request(path, method, f.client, body)).status, 403);
    assert.equal((await f.request(path, method, {}, body)).status, 401);
  }
  assert.equal((await f.blob(f.attemptPath + '/receipt', 'POST', bytes, pdf, f.other)).status, 403);
  assert.equal((await f.request(`${purchases}/${f.purchaseId}`, 'GET', f.other)).status, 403);
  assert.equal((await f.request(f.attemptPath + '/receipt', 'GET', f.client)).status, 404);
  assert.equal((await f.request(f.staffAttempt + '/review', 'POST', await f.signIn('instructor'), { decision: 'approve' })).status, 403);
});

test('receipt response has nosniff, no-store, inline and sandbox headers', async t => {
  const f = await mountedReceipt(t);
  const result = await f.request(f.staffAttempt + '/receipt', 'GET', f.owner);
  assert.equal(result.status, 200);
  assert.equal(result.headers.get('content-type'), pdf);
  assert.equal(result.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(result.headers.get('cache-control'), 'private, no-store');
  assert.equal(result.headers.get('content-disposition'), 'inline');
  assert.equal(result.headers.get('content-security-policy'), 'sandbox');
  assert.deepEqual(Buffer.from(await result.arrayBuffer()), bytes);
  const reviewed = await f.request(f.staffAttempt + '/review', 'POST', f.owner, { decision: 'approve' });
  assert.equal(reviewed.status, 200);
  assert.equal((await reviewed.json()).review.by, 'owner');
});

test('to_verify list shows oldest upload first with reference and format', async () => {
  const f = await reviewFixture();
  const oldest = await f.receipt('bob', [start + 60 * minute]);
  f.setClock(now + minute);
  const newest = await f.receipt();
  await f.booking.create('alice', { requestKey: 'no-attempt', serviceId: 'clarity', starts: [start + 120 * minute] });
  const { items } = await f.booking.staffList('staff', undefined, 'to_verify');
  assert.deepEqual(items.map(item => item.reference), [oldest.reference, newest.reference]);
  assert.deepEqual(items.map(item => item.receiptUploadedAt), [iso(now), iso(now + minute)]);
  assert.ok(items.every(item => item.format === 'online' && item.onboardingFormPending));
  assert.equal((await f.booking.staffList('staff', undefined, 'awaiting_payment')).items.length, 1);
});

test('confirmed, closed and all filters reflect the current sessions', async () => {
  const f = await reviewFixture();
  const confirmed = await f.receipt();
  await f.review(confirmed);
  await f.work();
  const unpaid = await f.booking.create('bob', { requestKey: 'expire', serviceId: 'clarity', starts: [start + 60 * minute] });
  f.setClock(Date.parse(unpaid.expiresAt));
  await f.booking.runDue();
  assert.deepEqual((await f.booking.staffList('staff', undefined, 'confirmed')).items.map(item => item.purchaseId), [confirmed.purchaseId]);
  assert.deepEqual((await f.booking.staffList('staff', undefined, 'closed')).items.map(item => item.purchaseId), [unpaid.purchaseId]);
  assert.equal((await f.booking.staffList('staff', undefined, 'all')).items.length, 2);
});

test('same receipt hash on two purchases is flagged as a duplicate', async () => {
  const f = await reviewFixture();
  const first = await f.receipt();
  const before = await f.booking.staff('staff', first.purchaseId);
  assert.equal(before.payment[0].receipt?.duplicateOf, undefined);
  const second = await f.receipt('bob', [start + 60 * minute]);
  const detail = await f.booking.staff('staff', second.purchaseId);
  const receipt = detail.payment[0].receipt!;
  assert.deepEqual(receipt.duplicateOf, [first.purchaseId]);
  assert.match(receipt.sha256Short, /^[a-f0-9]{12}$/);
  assert.equal(receipt.utr, '012345678901');
  assert.equal('fileId' in receipt, false);
  assert.equal('sha256' in receipt, false);
});

async function checkRetention(f: Awaited<ReturnType<typeof reviewFixture>>, attempt: { purchaseId: string; attemptId: string }) {
  const saved = await f.store.get('payments', attempt.attemptId);
  const fileId = saved!.receipt!.fileId;
  const cutoff = saved!.review!.at + 180 * day;
  f.setClock(cutoff - 1);
  await f.booking.runDue();
  assert.deepEqual((await f.payments.readReceipt('staff', attempt.purchaseId, attempt.attemptId)).bytes, bytes);
  f.setClock(cutoff);
  await f.booking.runDue();
  const file = await f.store.get('receipts', fileId);
  assert.equal(file?.data, undefined);
  assert.equal(file?.deleteAfter, cutoff);
  assert.equal(file?.deletedAt, cutoff);
  assert.equal(file?.sha256, saved?.receipt?.sha256);
  assert.ok((await f.booking.staff('staff', attempt.purchaseId)).payment[0].review);
  await assert.rejects(f.payments.readReceipt('staff', attempt.purchaseId, attempt.attemptId), { status: 410, code: 'receipt_deleted' });
}

test('receipt bytes are deleted 180 days after review and metadata stays', async () => {
  const f = await reviewFixture();
  const attempt = await f.receipt();
  await f.review(attempt, 'reject', 'Receipt unclear');
  await checkRetention(f, attempt);
});

test('self discovery approve confirms all 4 sessions', async () => {
  const f = await reviewFixture();
  const attempt = await f.receipt('alice', [0, 7, 14, 21].map(offset => start + offset * day), 'discovery');
  assert.equal(attempt.amountMinor, 399_900);
  await f.review(attempt);
  await f.work();
  const detail = await f.booking.staff('staff', attempt.purchaseId);
  assert.deepEqual(detail.sessions.map(session => session.status), Array(4).fill('confirmed'));
  assert.equal(f.syncCalls.length, 4);
});

test('legacy gateway attempts without method or receipt remain visible in staff views', async () => {
  const f = await setup();
  const purchase = await f.purchase('alice');
  const checkout = await f.checkout('alice', purchase.purchaseId);
  const detail = await f.booking.staff('staff', purchase.purchaseId);
  assert.equal(detail.payment[0].attemptId, checkout.attemptId);
  assert.equal(detail.payment[0].receipt, undefined);
  assert.equal((await f.booking.staffList('staff', undefined, 'awaiting_payment')).items[0].reference, detail.reference);
});

const mongoUri = process.env.RUHMAYA_BOOKING_TEST_MONGO;
test('MongoDB double approve confirms once and retention preserves BSON receipt metadata', { skip: !mongoUri }, async () => {
  const client = await MongoClient.connect(mongoUri!);
  const db = client.db('ruhmaya_owner_review_' + randomUUID().replaceAll('-', ''));
  try {
    const { f, attempt } = await doubleApprove(await createMongoBookingStore(db));
    await checkRetention(f, attempt);
  } finally {
    try { await db.dropDatabase(); } finally { await client.close(); }
  }
});
