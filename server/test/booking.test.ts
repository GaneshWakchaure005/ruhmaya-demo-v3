import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import express from 'express';
import { MongoClient } from 'mongodb';
import {
  BookingError, createBooking, createBookingRouters, createGoogleCalendar, createMongoBookingStore, day, minute,
} from '../src/booking/index.js';
import type { BookingStore } from '../src/booking/index.js';
import { handleError } from '../src/ruhmaya/http.js';
import { iso, memoryStore, quote, schedule, setup, signed, start } from './fixtures/booking.js';
import type { Caller } from './fixtures/booking.js';

async function overlappingRequests(store?: BookingStore) {
  const f = await setup(store);
  const paid = await Promise.all([
    f.purchase('alice', [start]),
    f.purchase('bob', [start + 15 * minute]),
    f.purchase('alice', [start]),
  ]);
  const attempts = await Promise.all(paid.map((item, index) => f.checkout(index === 1 ? 'bob' : 'alice', item.purchaseId)));
  await Promise.all(attempts.map(attempt => f.payments.callback(signed(f.observation(attempt)))));
  f.breakAvailability(true);
  await f.booking.runDue();
  const failedLookup = await f.booking.staff('staff', paid[0].purchaseId);
  assert.equal(failedLookup.sessions[0].status, 'confirmation_pending');
  assert.ok(failedLookup.attention.includes('calendar_unavailable'));
  f.breakAvailability(false);
  f.setClock(start - day + minute);
  await Promise.all([f.booking.runDue(), f.booking.runDue(), f.booking.runDue()]);
  const stored = await Promise.all(paid.map(item => f.booking.staff('staff', item.purchaseId)));
  assert.deepEqual(stored.map(item => item.sessions[0].status).sort(), ['confirmed', 'unavailable', 'unavailable']);
  for (const item of stored.filter(item => item.sessions[0].status === 'unavailable')) {
    assert.ok(item.paidAttemptId);
    assert.ok(item.attention.includes('slot_unavailable'));
    const visitor = item.clientId as 'alice' | 'bob';
    assert.equal((await f.booking.result(visitor, item.purchaseId)).nextAction, 'contact_staff');
  }
  const lost = stored.find(item => item.sessions[0].status === 'unavailable')!;
  await assert.rejects(f.booking.resolve('staff', lost.purchaseId, [start]), { code: 'slot_unavailable' });
  await f.booking.resolve('staff', lost.purchaseId, [start + 2 * 60 * minute]);
  const resolved = await f.booking.staff('staff', lost.purchaseId);
  assert.equal(resolved.sessions[0].status, 'confirmed');
  assert.equal(resolved.paidAttemptId, lost.paidAttemptId);
}

test('booking serializes simultaneous same-start and overlapping confirmations, keeps payment, and fails closed on Calendar lookup', async () => {
  await overlappingRequests();
});

test('MongoDB replica set serializes overlapping confirmations across workers', {
  skip: !process.env.RUHMAYA_BOOKING_TEST_MONGO,
}, async t => {
  const client = await MongoClient.connect(process.env.RUHMAYA_BOOKING_TEST_MONGO!);
  const database = client.db('ruhmaya_booking_verify_' + randomUUID().replaceAll('-', ''));
  t.after(async () => {
    try { await database.dropDatabase(); } finally { await client.close(); }
  });
  await overlappingRequests(await createMongoBookingStore(database));
});

test('booking availability applies local working hours, notice, timezone and provider overlap', async () => {
  const f = await setup();
  f.setClock(start - 30 * minute);
  f.blocked.push({ start, end: start + 45 * minute });
  const range = { start: start - 2 * 60 * minute, end: start + 90 * minute };
  const result = await f.booking.availability('anonymous', 'clarity', range);
  assert.equal(result.zone, 'Asia/Kolkata');
  assert.equal(result.slots[0].start, iso(start + 45 * minute));
  assert.ok(result.slots.every(slot => slot.zone === result.zone));
  await assert.rejects(f.booking.create('alice', {
    requestKey: 'bad-intake', starts: [start], intakeId: 'bob-clarity', serviceId: 'clarity',
  }), { code: 'accepted_intake_required' });

  await f.booking.setSchedule('staff', {
    ...schedule, zone: 'America/New_York', noticeMinutes: 0,
    hours: [{ weekday: 0, startMinute: 60, endMinute: 180 }],
  });
  const repeat = Date.parse('2027-11-07T05:00:00Z');
  f.setClock(repeat - day);
  const dst = await f.booking.availability('anonymous', 'clarity', { start: repeat, end: repeat + 2 * 60 * minute });
  assert.ok(dst.slots.some(slot => slot.start === iso(repeat)));
  assert.ok(dst.slots.some(slot => slot.start === iso(repeat + 60 * minute)));
});

async function mount(t: TestContext, f: Awaited<ReturnType<typeof setup>>) {
  const app = express();
  const routers = createBookingRouters(f, req => (req.get('x-fixture-user') as Caller) ?? 'anonymous');
  app.use('/public', routers.public);
  app.use('/visitor', routers.visitor);
  app.use('/staff', routers.staff);
  app.use('/callbacks', routers.callbacks);
  app.use(handleError);
  const server = app.listen(0, '127.0.0.1');
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  await new Promise<void>(resolve => server.once('listening', resolve));
  const address = server.address();
  assert(address && typeof address === 'object');
  return (path: string, caller: Caller, body?: unknown, signature?: string) => fetch('http://127.0.0.1:' + address.port + path, {
    method: body === undefined ? 'GET' : 'POST', body: body === undefined ? undefined : JSON.stringify(body),
    headers: { 'x-fixture-user': caller, 'content-type': 'application/json', ...(signature && { 'x-fixture-signature': signature }) },
  });
}

test('mounted result and callbacks handle stale quotes, expiry, signed replay, mismatch, payment correction and cross-client denial', async t => {
  const f = await setup();
  const api = await mount(t, f);
  const draft = { requestKey: 'request-a', serviceId: 'clarity', intakeId: 'alice-clarity', starts: [iso(start)] };
  const created = await api('/visitor/purchases', 'alice', draft);
  assert.equal(created.status, 201);
  const { purchaseId } = await created.json();
  const path = '/visitor/purchases/' + purchaseId;
  assert.equal((await (await api('/visitor/purchases', 'alice', draft)).json()).purchaseId, purchaseId);
  assert.equal((await api(path, 'bob')).status, 403);
  assert.equal((await api('/staff/purchases/' + purchaseId, 'alice')).status, 403);

  f.setPrice(100_000);
  const stale = await api(path + '/checkout', 'alice', quote);
  assert.equal(stale.status, 409);
  assert.equal((await stale.json()).error.code, 'quote_changed');
  assert.equal(f.providerCheckouts.size, 0);
  const pending = await api(path + '/checkout', 'alice', { amountMinor: 100_000, currency: 'INR' });
  assert.equal(pending.status, 200);
  const attempt = await pending.json();
  const spoof = await api(path + '?payment=successful&meet=https://attacker.example', 'alice');
  assert.equal((await spoof.json()).payment.status, 'pending');
  const fail = f.observation(attempt, { status: 'failed' });
  assert.equal((await api('/callbacks/payment', 'anonymous', fail)).status, 401);
  assert.equal((await api('/callbacks/payment', 'anonymous', fail, 'verified')).status, 204);
  assert.equal((await (await api(path, 'alice')).json()).nextAction, 'retry_payment');
  const second = await f.checkout('alice', purchaseId);
  await f.payments.callback(signed(f.observation(second, { status: 'cancelled' })));
  const cancelled = await (await api(path, 'alice')).json();
  assert.equal(cancelled.payment.status, 'cancelled');
  assert.equal(cancelled.nextAction, 'retry_payment');
  const third = await f.checkout('alice', purchaseId);
  const succeeded = f.observation(third);
  const replay = await Promise.all(Array.from({ length: 3 }, () => api('/callbacks/payment', 'anonymous', succeeded, 'verified')));
  assert.ok(replay.every(response => response.status === 204));
  await f.payments.callback(signed(f.observation(third, { status: 'failed' })));
  await f.booking.runDue();
  const before = await (await api(path, 'alice')).json();
  assert.equal(before.payment.status, 'successful');
  assert.equal(before.sessions[0].status, 'confirmed');
  assert.equal(before.sessions[0].meetStatus, 'pending');
  assert.equal(before.sessions[0].joinUrl, undefined);
  assert.equal(before.sessions[0].email.joiningInstructions, 'not_requested');
  assert.equal((await f.store.get('sessions', before.sessions[0].sessionId))?.revision, 1);
  assert.equal((await f.store.find('paymentEvents', { _id: succeeded.eventId })).length, 1);

  assert.equal((await api('/callbacks/payment', 'anonymous', f.observation(third, { amountMinor: 1 }), 'verified')).status, 409);
  const refund = f.observation(third, { refundedMinor: 100_000 });
  f.setProviderRead(refund);
  assert.equal((await api('/staff/purchases/' + purchaseId + '/payments/' + third.attemptId + '/reconcile', 'staff', {})).status, 204);
  assert.equal((await (await api(path, 'alice')).json()).payment.refundedMinor, 100_000);
  assert.equal((await f.booking.staff('staff', purchaseId)).sessions[0].status, 'confirmed');

  const unpaid = await f.purchase('bob', [start + 60 * minute]);
  const late = await f.checkout('bob', unpaid.purchaseId);
  f.setClock(start - day + 61 * minute);
  await f.booking.runDue();
  assert.equal((await f.booking.result('bob', unpaid.purchaseId)).sessions[0].status, 'expired');
  await assert.rejects(f.checkout('bob', unpaid.purchaseId), { code: 'checkout_closed' });
  await f.payments.callback(signed(f.observation(late)));
  const lateResult = await f.booking.result('bob', unpaid.purchaseId);
  assert.equal(lateResult.payment.status, 'successful');
  assert.equal(lateResult.sessions[0].status, 'expired');
  assert.equal(lateResult.nextAction, 'contact_staff');
});

test('reschedule availability skips the target alone in the booking and Calendar checks', async t => {
  const f = await setup();
  const api = await mount(t, f);
  const target = await f.purchase('alice');
  await f.payments.callback(signed(f.observation(await f.checkout('alice', target.purchaseId))));
  await f.booking.runDue();
  await f.calendar.runDue();

  const other = await f.purchase('bob', [start + 60 * minute]);
  await f.payments.callback(signed(f.observation(await f.checkout('bob', other.purchaseId))));
  await f.booking.runDue();
  // The other appointment has no synced Calendar event yet.
  assert.equal(f.events.size, 1);
  f.blocked.push({ start: start - 30 * minute, end: start - 15 * minute });

  const session = '/sessions/' + target.sessions[0].sessionId + '/reschedule';
  const range = new URLSearchParams({ from: iso(start - 30 * minute), to: iso(start + 45 * minute) });
  const path = session + '/availability?' + range;
  const slots = async (base: '/visitor' | '/staff', caller: Caller) => {
    const response = await api(base + path, caller);
    assert.equal(response.status, 200);
    assert.match(response.headers.get('cache-control') ?? '', /no-store/);
    return (await response.json()).slots.map((slot: { start: string }) => slot.start);
  };
  const expected = [iso(start - 15 * minute), iso(start + 15 * minute)];
  assert.deepEqual(await slots('/visitor', 'alice'), expected);
  assert.deepEqual(await slots('/staff', 'staff'), expected);
  assert.equal((await api('/visitor' + path, 'bob')).status, 403);
  assert.equal((await api('/visitor' + path, 'anonymous')).status, 403);
  const publicResult = await api('/public/availability/clarity?' + range, 'anonymous');
  assert.deepEqual((await publicResult.json()).slots, []);

  const move = await api('/visitor' + session, 'alice', { start: expected[1], operationId: 'move-overlap' });
  assert.equal(move.status, 200);
  assert.equal((await move.json()).start, expected[1]);
  assert.equal((await f.booking.result('bob', other.purchaseId)).sessions[0].start, iso(start + 60 * minute));
});

test('checkout recovers a provider timeout with the same quote and respects retry limits', async () => {
  const f = await setup();
  const gateway = f.dependencies.gateway!;
  let loseResponse = true;
  f.dependencies.gateway = {
    ...gateway,
    async createCheckout(quote) {
      const result = await gateway.createCheckout(quote);
      if (loseResponse) { loseResponse = false; throw new Error('Lost checkout response'); }
      return result;
    },
  };
  const purchase = await f.purchase('alice');
  await assert.rejects(f.checkout('alice', purchase.purchaseId), { code: 'checkout_provider_unavailable' });
  const attempt = await f.checkout('alice', purchase.purchaseId);
  assert.equal(f.providerCheckouts.size, 1);
  assert.equal(attempt.status, 'pending');
  const exhausted = await f.purchase('alice', [start + 90 * minute]);
  for (let index = 0; index < 3; index++) {
    const retry = await f.checkout('alice', exhausted.purchaseId);
    await f.payments.callback(signed(f.observation(retry, { status: 'failed' })));
  }
  await assert.rejects(f.checkout('alice', exhausted.purchaseId), { code: 'payment_retries_exhausted' });
  assert.equal((await f.booking.result('alice', exhausted.purchaseId)).nextAction, 'contact_staff');
});

test('refunds verified before confirmation leave the slot available and queue no booking email', async t => {
  for (const refundWithSuccess of [true, false]) {
    await t.test(refundWithSuccess ? 'refund included with first success' : 'refund received after success', async () => {
      const f = await setup();
      const purchase = await f.purchase('alice');
      const id = purchase.sessions[0].sessionId;
      const attempt = await f.checkout('alice', purchase.purchaseId);
      if (!refundWithSuccess) {
        await f.payments.callback(signed(f.observation(attempt)));
        assert.equal((await f.store.get('sessions', id))?.status, 'confirmation_pending');
      }
      const refund = signed(f.observation(attempt, { refundedMinor: attempt.amountMinor }));
      await f.payments.callback(refund);
      await f.payments.callback(refund);
      await f.booking.runDue();
      f.setClock(start - day + 61 * minute);
      await f.booking.runDue();
      await f.calendar.runDue();
      await f.email.runDue();

      const result = await f.booking.result('alice', purchase.purchaseId);
      assert.equal((await f.store.get('sessions', id))?.status, 'unavailable');
      assert.equal((await f.store.get('purchases', purchase.purchaseId))?.confirmAt, undefined);
      assert.equal(result.payment.refundedMinor, attempt.amountMinor);
      assert.equal(result.sessions[0].status, 'unavailable');
      assert.equal(result.sessions[0].email.appointmentNotice, 'not_requested');
      assert.equal(result.nextAction, 'contact_staff');
      assert.ok((await f.booking.staff('staff', purchase.purchaseId)).attention.includes('refund'));
      assert.deepEqual(await f.email.status('staff', { type: 'booking', id }), []);
      assert.equal(f.sent.size, 0);
      assert.equal(f.events.size, 0);

      const next = await f.purchase('bob');
      await f.payments.callback(signed(f.observation(await f.checkout('bob', next.purchaseId))));
      await f.booking.runDue();
      assert.equal((await f.booking.result('bob', next.purchaseId)).sessions[0].status, 'confirmed');
    });
  }
});

test('programme keeps one purchase and four session identities across Meet retry and an isolated reschedule', async () => {
  const f = await setup();
  const times = [0, 7, 14, 21].map(offset => start + offset * day);
  const result = await f.purchase('alice', times, 'discovery');
  const payment = await f.checkout('alice', result.purchaseId, 399_900);
  const paid = signed(f.observation(payment));
  await f.payments.callback(paid);
  await f.payments.callback(paid);
  await f.booking.runDue();
  const confirmed = await f.booking.staff('staff', result.purchaseId);
  assert.equal(confirmed.sessions.length, 4);
  assert.equal(confirmed.payment.length, 1);
  assert.equal(confirmed.payment[0]?.amountMinor, 399_900);
  assert.equal(new Set(confirmed.sessions.map(session => session.sessionId)).size, 4);
  assert.ok(confirmed.sessions.every(session => session.status === 'confirmed'));
  const id = confirmed.sessions[0].sessionId;

  f.timeoutCalendar();
  f.delayConference(true);
  await f.calendar.runDue();
  assert.equal((await f.booking.staff('staff', result.purchaseId)).sessions[0].calendar.event, 'failed');
  f.setClock(start - day + minute);
  await f.calendar.runDue();
  const pending = await f.booking.meeting('alice', id);
  assert.equal(pending.eventStatus, 'ready');
  assert.equal(pending.meetStatus, 'pending');
  f.delayConference(false);
  f.breakConference(true);
  f.setClock(start - day + 2 * minute);
  await f.calendar.runDue();
  const failed = (await f.booking.staff('staff', result.purchaseId)).sessions[0].calendar;
  assert.equal(failed.event, 'ready');
  assert.equal(failed.meet, 'failed');
  assert.equal(failed.failure, 'conference_failed');
  const priorCalls = f.syncCalls.filter(call => call.sessionId === id);
  assert.ok(priorCalls.every(call => call.eventId === failed.eventId && call.conferenceRequestId === failed.conferenceRequestId));

  f.breakConference(false);
  for (const session of confirmed.sessions) await f.calendar.retry('staff', session.sessionId);
  await f.calendar.runDue();
  await f.email.runDue();
  const meeting = await f.booking.meeting('alice', id);
  assert.equal(meeting.eventId, failed.eventId);
  assert.notEqual(meeting.conferenceRequestId, failed.conferenceRequestId);
  assert.ok(meeting.joinUrl);
  assert.equal(f.events.size, 4);
  const correlated = await f.booking.staff('staff', result.purchaseId);
  const visitor = await f.booking.result('alice', result.purchaseId);
  assert.equal(visitor.sessions[0].joinUrl, correlated.sessions[0].calendar.joinUrl);
  assert.equal(visitor.sessions[0].email.joiningInstructions, 'accepted');
  const confirmation = [...f.sent.values()].find(mail => mail.subject === 'confirmation' && mail.text.includes(iso(start)));
  assert.ok(confirmation?.text.includes(meeting.joinUrl));
  assert.ok(confirmation?.text.includes('Asia/Kolkata'));
  await assert.rejects(f.booking.meeting('bob', id), { code: 'forbidden' });

  await f.booking.reschedule('staff', id, start + 30 * minute, 'workflow-first');
  await f.calendar.runDue();
  assert.equal(f.events.size, 4);
  assert.equal(f.events.get(meeting.eventId!)?.start, start + 30 * minute);
  const moved = await f.booking.staff('staff', result.purchaseId);
  assert.deepEqual(moved.sessions.slice(1), correlated.sessions.slice(1));
  const own = await f.booking.clientPurchases('alice', 'alice');
  assert.equal(own.items[0].purchaseId, result.purchaseId);
  assert.equal(own.items[0].sessions[0].start, iso(start + 30 * minute));
  await assert.rejects(f.booking.clientPurchases('bob', 'alice'), { code: 'forbidden' });

  await f.booking.reschedule('staff', id, start + 60 * minute, 'workflow-second');
  const replay = await f.booking.reschedule('staff', id, start + 30 * minute, 'workflow-first');
  assert.equal(replay.start, iso(start + 30 * minute));
  assert.equal((await f.booking.session('alice', id)).start, iso(start + 60 * minute));
  await f.booking.cancel('staff', id, 'workflow-cancel');
  await f.calendar.runDue();
  assert.equal(f.events.size, 3);
  assert.equal((await f.booking.meeting('alice', id)).joinUrl, undefined);
  assert.equal((await f.booking.staff('staff', result.purchaseId)).sessions[0].eventStatus, 'cancelled');
});

test('competing staff reschedules serialize against the same slot and both source reads reflect the outcome', async () => {
  const f = await setup();
  const first = await f.purchase('alice');
  const second = await f.purchase('bob', [start + 60 * minute]);
  await f.payments.callback(signed(f.observation(await f.checkout('alice', first.purchaseId))));
  await f.payments.callback(signed(f.observation(await f.checkout('bob', second.purchaseId))));
  await f.booking.runDue();
  const moved = await Promise.allSettled([first, second].map(purchase =>
    f.booking.reschedule('staff', purchase.sessions[0].sessionId, start + 120 * minute)));
  assert.equal(moved.filter(result => result.status === 'fulfilled').length, 1);
  const losing = moved.find(result => result.status === 'rejected');
  assert.ok(losing?.reason instanceof BookingError);
  assert.equal(losing.reason.code, 'slot_unavailable');
  const next = await Promise.all([first, second].map(purchase => f.booking.staff('staff', purchase.purchaseId)));
  assert.equal(next.filter(purchase => purchase.sessions[0].start === iso(start + 120 * minute)).length, 1);
});

test('email survives an ambiguous send and worker restart, tracks provider delivery and cancels a replaced reminder', async () => {
  const f = await setup();
  const purchase = await f.purchase('alice');
  await f.payments.callback(signed(f.observation(await f.checkout('alice', purchase.purchaseId))));
  await f.booking.runDue();
  await f.calendar.runDue();
  const id = purchase.sessions[0].sessionId;
  const source = { type: 'booking', id } as const;
  const original = f.dependencies.mail!;
  let timeout = true;
  f.dependencies.mail = {
    ...original,
    async send(input, signal) {
      const response = await original.send(input, signal);
      if (timeout) { timeout = false; throw new Error('Timed out after acceptance'); }
      return response;
    },
  };
  await f.email.runDue();
  const unacknowledged = (await f.email.status('staff', source)).find(mail => mail.booking?.kind === 'confirmation')!;
  assert.equal(unacknowledged.status, 'queued');
  assert.equal(unacknowledged.attempts[0].status, 'failed');
  f.setClock(start - day + minute);
  const restarted = createBooking(f.store, f.dependencies);
  await Promise.all([restarted.email.runDue(), f.email.runDue()]);
  const accepted = (await f.email.status('staff', source)).find(mail => mail.id === unacknowledged.id)!;
  assert.equal(accepted.status, 'accepted');
  assert.equal(accepted.attempts.length, 2);
  assert.equal(f.sent.size, 1);
  const receipt = { eventId: 'confirmed-delivery', mailId: accepted.id, providerMessageId: 'mail-' + accepted.id, status: 'delivered' };
  await f.email.callback(signed(receipt));
  await f.email.callback(signed(receipt));
  assert.equal((await f.email.status('staff', source)).find(mail => mail.id === accepted.id)?.status, 'delivered');

  const originalReminder = (await f.email.status('staff', source)).find(mail => mail.booking?.kind === 'reminder')!;
  f.setClock(start - 61 * minute);
  await restarted.booking.reschedule('staff', id, start + 90 * minute);
  await restarted.email.runDue();
  f.setClock(start - 59 * minute);
  await restarted.email.runDue();
  assert.equal(f.sent.has(originalReminder.id), false);
  const deliveries = await restarted.email.status('staff', source);
  assert.equal(deliveries.find(mail => mail.id === originalReminder.id)?.status, 'cancelled');
  const replacement = deliveries.find(mail => mail.booking?.kind === 'reminder' && mail.status === 'queued')!;
  assert.equal(replacement.dueAt, start + 30 * minute);
  f.setClock(replacement.dueAt);
  await restarted.email.runDue();
  assert.ok(f.sent.get(replacement.id)?.text.includes(iso(start + 90 * minute)));

  const enquiry = { type: 'enquiry', id: 'submission-1' } as const;
  const draft = { to: 'owner@example.com', subject: 'Enquiry accepted', text: 'The enquiry is available in the Owner Area.' };
  await assert.rejects(restarted.email.submit('alice', enquiry, 'receipt', draft), { code: 'email_recipient_or_content_forbidden' });
  f.breakMail(true);
  const queued = await restarted.email.submit('staff', enquiry, 'receipt', draft);
  const duplicate = await restarted.email.submit('staff', enquiry, 'receipt', draft);
  assert.equal(duplicate.id, queued.id);
  for (let attempt = 0; attempt < 4; attempt++) {
    f.setClock(replacement.dueAt + attempt * 5 * minute);
    await restarted.email.runDue();
  }
  const [failed] = await restarted.email.status('staff', enquiry);
  assert.equal(failed.status, 'failed');
  assert.equal(failed.failure, 'provider_send_unacknowledged');
  assert.equal(failed.attempts.length, 4);
});

test('Google Calendar adapter recovers an ambiguous insert with one event and checks Calendar overlap on changes', async () => {
  const input = {
    sessionId: 'session-1', eventId: '1234567890', conferenceRequestId: 'conference-1', zone: 'Asia/Kolkata',
    serviceName: 'Clarity', start, end: start + 45 * minute, revision: 1, online: true,
  };
  let event: Record<string, any> | undefined;
  let busyError = false;
  let inserts = 0;
  let otherEvent = false;
  const send = async (url: string | URL | Request, init?: RequestInit) => {
    const parsed = new URL(url.toString());
    const method = init?.method;
    const headers = new Headers(init?.headers);
    assert.equal(headers.get('authorization'), 'Bearer fixture');
    if (parsed.pathname.endsWith('/freeBusy')) return Response.json({
      calendars: { 'fixture@example.com': busyError ? { errors: [{ reason: 'notFound' }] } :
        { busy: [{ start: iso(start), end: iso(input.end) }] } },
    });
    if (parsed.searchParams.has('singleEvents')) {
      if (parsed.searchParams.has('pageToken')) return Response.json({
        accessRole: 'owner', timeZone: 'America/New_York',
        items: [
          { id: 'all-day', start: { date: '2027-03-14' }, end: { date: '2027-03-15' } },
          { id: 'wall-time', start: { dateTime: '2027-03-15T10:00:00', timeZone: 'America/New_York' },
            end: { dateTime: '2027-03-15T10:30:00', timeZone: 'America/New_York' } },
        ],
      });
      return Response.json({
        accessRole: 'owner', timeZone: 'America/New_York',
        items: [{ id: input.eventId }, { id: 'transparent', transparency: 'transparent' },
          ...(otherEvent ? [{ id: 'another', start: { dateTime: iso(start + minute) }, end: { dateTime: iso(start + 2 * minute) } }] : [])],
        nextPageToken: otherEvent ? 'next' : undefined,
      });
    }
    if (method === 'GET') return event ? Response.json(event) : new Response(null, { status: 404 });
    if (method === 'DELETE') {
      assert.equal(headers.get('if-match'), '"fixture"');
      event = undefined;
      return new Response(null, { status: 204 });
    }
    assert.equal(parsed.searchParams.get('conferenceDataVersion'), '1');
    const body = JSON.parse(String(init?.body));
    if (method === 'POST') {
      inserts++;
      event = { ...body, etag: '"fixture"' };
      throw new Error('Lost insert response');
    }
    assert.equal(headers.get('if-match'), '"fixture"');
    event = { ...event, ...body };
    return Response.json(event);
  };
  const google = createGoogleCalendar({ calendarId: 'fixture@example.com', accessToken: async () => 'fixture', fetch: send });
  assert.deepEqual(await google.busy(input), [{ start, end: input.end }]);
  busyError = true;
  await assert.rejects(google.busy(input));
  assert.deepEqual(await google.busy(input, input.eventId), []);
  otherEvent = true;
  assert.deepEqual(await google.busy({ start, end: Date.parse('2027-03-16T00:00:00Z') }, input.eventId), [
    { start: start + minute, end: start + 2 * minute },
    { start: Date.parse('2027-03-14T05:00:00Z'), end: Date.parse('2027-03-15T04:00:00Z') },
    { start: Date.parse('2027-03-15T14:00:00Z'), end: Date.parse('2027-03-15T14:30:00Z') },
  ]);
  await assert.rejects(google.sync(input), /Lost insert/);
  assert.deepEqual(await google.sync(input), { meet: 'pending' });
  assert.equal(inserts, 1);
  event!.conferenceData.createRequest.status = { statusCode: 'failure' };
  assert.deepEqual(await google.sync(input), { meet: 'failed' });
  const newRequest = { ...input, conferenceRequestId: 'conference-2' };
  assert.deepEqual(await google.sync(newRequest), { meet: 'pending' });
  assert.equal(event!.conferenceData.createRequest.requestId, 'conference-2');
  event!.conferenceData.entryPoints = [{ entryPointType: 'video', uri: 'https://unrelated.example/meeting' }];
  event!.hangoutLink = 'https://user@meet.google.com/abc-defg-hij';
  assert.deepEqual(await google.sync(newRequest), { meet: 'pending' });
  event!.hangoutLink = 'https://meet.google.com/abc-defg-hij';
  assert.deepEqual(await google.sync(newRequest), { meet: 'ready', joinUrl: event!.hangoutLink });
  assert.equal(inserts, 1);
  event!.conferenceData.entryPoints = [{ entryPointType: 'video', uri: 'https://meet.google.com/aaa-bbbb-ccc' }];
  const moved = { ...newRequest, revision: 2, start: start + minute, end: input.end + minute };
  assert.deepEqual(await google.sync(moved), { meet: 'ready', joinUrl: 'https://meet.google.com/aaa-bbbb-ccc' });
  assert.equal(event!.conferenceData.createRequest.requestId, 'conference-2');
  await google.cancel({ ...moved, revision: 3 });
  assert.equal(event, undefined);
  await google.cancel({ ...moved, revision: 3 });
});

async function mountedIntakeHandoff(t: TestContext, mongoUri?: string) {
  const { createRuhmayaApp } = await import('../src/ruhmaya/app.js');
  const { hashStaffPassword } = await import('../src/ruhmaya/staff.js');
  const { createRuhmayaBookingFeature } = await import('../src/booking/ruhmaya.js');
  const fixture = await setup();
  const clientId = randomUUID();
  const otherId = randomUUID();
  const unverifiedId = randomUUID();
  const database = 'ruhmaya_booking_handoff_' + randomUUID().replaceAll('-', '');
  const password = 'test password used by the booking fixture';
  const passwordHash = await hashStaffPassword(password);
  let booking: Awaited<ReturnType<typeof createRuhmayaBookingFeature>>;
  const app = await createRuhmayaApp({
    env: {
      BRAINER_MODE: mongoUri ? 'production' : 'memory',
      RUHMAYA_ORIGIN: 'https://booking.example.test',
      MONGODB_URI: mongoUri, MONGODB_DATABASE: mongoUri ? database : undefined,
      RUHMAYA_STAFF_ACCOUNTS: JSON.stringify([
        { id: 'owner', role: 'owner', username: 'owner', passwordHash },
        { id: 'assigned', role: 'instructor', username: 'assigned', passwordHash },
        { id: 'outsider', role: 'instructor', username: 'outsider', passwordHash },
      ]),
      RUHMAYA_SUBMISSION_POLICY: JSON.stringify({
        intakeInbox: 'owner@example.com', enquiryInbox: 'owner@example.com',
        intakeRetention: { days: 10, ownerDeletion: true }, enquiryRetention: { days: 10, ownerDeletion: true },
        intakeForms: [{
          serviceId: 'clarity', version: 'fixture', consent: 'Fixture consent',
          questions: [{ id: 'purpose', label: 'Purpose', type: 'text', maxLength: 50, required: true }],
        }],
      }),
    },
    clients: {
      async authenticate(req) {
        const id = req.get('x-fixture-client');
        if (id && [clientId, otherId, unverifiedId].includes(id)) return { kind: 'client', id };
      },
      actions: ['booking:read', 'booking:change', 'history:read'],
    },
    async features(host) {
      booking = await createRuhmayaBookingFeature(host, {
        ...fixture.dependencies, store: mongoUri ? undefined : memoryStore(), worker: { pollMs: 60_000 },
        clientEmail: async client => {
          if (client.id !== unverifiedId) return client.id === clientId ? 'visitor@example.com' : 'other@example.com';
        },
        submissionNotice: notice => ({ subject: notice.kind, text: 'Accepted submission ' + notice.ownerPath }),
      });
      return [booking.feature];
    },
  });
  const server = app.app.listen(0, '127.0.0.1');
  t.after(async () => {
    await new Promise<void>(resolve => server.close(() => resolve()));
    try { await app.close(); } finally {
      if (mongoUri) {
        const client = await MongoClient.connect(mongoUri);
        try { await client.db(database).dropDatabase(); } finally { await client.close(); }
      }
    }
  });
  await new Promise<void>(resolve => server.once('listening', resolve));
  const address = server.address();
  assert(address && typeof address === 'object');
  function request(path: string, method = 'GET', payload?: unknown, headers?: HeadersInit) {
    return fetch('http://127.0.0.1:' + (address as { port: number }).port + path, {
      method, headers: { 'content-type': 'application/json', ...headers },
      body: payload === undefined ? undefined : JSON.stringify(payload),
    });
  }
  async function staff(username: string) {
    const response = await request('/api/staff/session', 'POST', { username, password });
    assert.equal(response.status, 200);
    return { cookie: response.headers.get('set-cookie')!.split(';')[0] };
  }
  const [owner, assigned, outsider] = await Promise.all(['owner', 'assigned', 'outsider'].map(staff));
  const buyer = { 'x-fixture-client': clientId };
  const other = { 'x-fixture-client': otherId };
  assert.equal((await request('/api/owner/booking/schedule', 'PUT', schedule, outsider)).status, 403);
  assert.equal((await request('/api/owner/booking/schedule', 'PUT', schedule, owner)).status, 200);
  const range = '?from=' + encodeURIComponent(iso(start)) + '&to=' + encodeURIComponent(iso(start + 60 * minute));
  assert.equal((await request('/api/public/booking/availability/clarity' + range)).status, 200);
  assert.equal((await request('/api/public/booking/availability/self-discovery' + range)).status, 200);

  const intakeBody = {
    serviceId: 'clarity', formVersion: 'fixture', consent: true, answers: { purpose: 'Fixture details' },
  };
  const intake = await request('/api/public/intake', 'POST', intakeBody);
  assert.equal(intake.status, 201);
  const { intakeId, receiptToken } = await intake.json();
  const drafts = '/api/client/booking/purchases';
  const pending = {
    serviceId: 'clarity', intakeId, requestKey: 'host-checkout', starts: [iso(start)],
  };
  const original = await app.services.submissions.readForStaff({ kind: 'staff', id: 'owner', role: 'owner' }, 'intake', intakeId);
  assert.notEqual((original as { clientId?: string }).clientId, clientId);
  assert.equal((await request(drafts, 'POST', { ...pending, intakeReceiptToken: receiptToken })).status, 401);
  assert.equal((await request(drafts, 'POST', pending, buyer)).status, 422);
  assert.equal((await request(drafts, 'POST', { ...pending, intakeReceiptToken: '0'.repeat(64) }, buyer)).status, 422);
  assert.equal((await request(drafts, 'POST', { ...pending, intakeReceiptToken: receiptToken },
    { 'x-fixture-client': unverifiedId })).status, 403);
  const response = await request(drafts, 'POST', { ...pending, intakeReceiptToken: receiptToken }, buyer);
  assert.equal(response.status, 201);
  const { purchaseId, sessions } = await response.json();
  const session = sessions[0];
  assert.equal((await (await request(drafts, 'POST', pending, buyer)).json()).purchaseId, purchaseId);
  assert.equal((await request(drafts, 'POST', { ...pending, intakeReceiptToken: receiptToken }, other)).status, 422);

  const raced = await (await request('/api/public/intake', 'POST', intakeBody)).json();
  const competing = { ...pending, requestKey: 'competing-claim', intakeId: raced.intakeId, intakeReceiptToken: raced.receiptToken };
  const claims = await Promise.all([buyer, other].map(headers => request(drafts, 'POST', competing, headers)));
  assert.deepEqual(claims.map(item => item.status).sort(), [201, 422]);
  const winner = claims[0].status === 201 ? clientId : otherId;
  const owned = await app.services.submissions.resolveAccepted({ ...raced, expectedClientId: winner });
  assert.equal(owned.clientId, winner);

  const preowned = await (await request('/api/public/intake', 'POST', intakeBody, buyer)).json();
  assert.equal((await request(drafts, 'POST', {
    ...pending, requestKey: 'preowned-claim', intakeId: preowned.intakeId, intakeReceiptToken: preowned.receiptToken,
  }, other)).status, 422);
  if (app.services.db) {
    const legacy = await (await request('/api/public/intake', 'POST', intakeBody)).json();
    await app.services.db.collection<{ _id: string }>('ruhmaya_intakes')
      .updateOne({ _id: legacy.intakeId }, { $unset: { claimableReceipt: '' } });
    assert.equal((await request(drafts, 'POST', {
      ...pending, requestKey: 'legacy-claim', intakeId: legacy.intakeId, intakeReceiptToken: legacy.receiptToken,
    }, buyer)).status, 422);
  }
  assert.equal((await request('/api/client/booking/purchases/' + purchaseId)).status, 401);
  assert.equal((await request('/api/client/booking/purchases/' + purchaseId, 'GET', undefined, { 'x-fixture-client': otherId })).status, 403);
  const staffPath = '/api/owner/booking/purchases/' + purchaseId;
  assert.equal((await request(staffPath, 'GET', undefined, outsider)).status, 403);
  await app.services.access.assign({ kind: 'staff', id: 'owner', role: 'owner' }, clientId, 'assigned');
  assert.equal((await request(staffPath, 'GET', undefined, assigned)).status, 200);
  assert.equal((await request('/api/owner/services/clarity-online', 'PATCH', { amountMinor: 125_000 }, owner)).status, 200);
  const checkoutPath = '/api/client/booking/purchases/' + purchaseId + '/checkout';
  assert.equal((await request(checkoutPath, 'POST', quote, buyer)).status, 409);
  const checkout = await request(checkoutPath, 'POST', { amountMinor: 125_000, currency: 'INR' }, buyer);
  assert.equal(checkout.status, 200);
  const attempt = await checkout.json();
  const callback = await request('/api/callbacks/booking/payment', 'POST', fixture.observation(attempt), { 'x-fixture-signature': 'verified' });
  assert.equal(callback.status, 204);
  await booking!.booking.runDue();
  await booking!.calendar.runDue();
  await booking!.email.runDue();
  const staffView = await (await request(staffPath, 'GET', undefined, assigned)).json();
  assert.equal(staffView.sessions[0].links.intake._id, intakeId);
  assert.equal(staffView.sessions[0].links.intake.clientId, clientId);
  assert.equal(staffView.sessions[0].links.intake.receiptDigest, undefined);
  assert.ok(staffView.sessions[0].calendar.joinUrl);
  assert.equal(staffView.sessions[0].email.find((item: { status: string }) => item.status === 'accepted')?.status, 'accepted');
  const history = await app.services.context.read({ kind: 'client', id: clientId }, clientId);
  assert.ok(history.sessions.some(item => item.sessionId === session.sessionId));
  assert.equal(history.payments[0].amountMinor, 125_000);
  const submission = await app.services.submissions.readForStaff({ kind: 'staff', id: 'owner', role: 'owner' }, 'intake', intakeId);
  assert.equal(submission.delivery.state, 'accepted');
  const updated = await booking!.aladinBooking.change({ kind: 'staff', id: 'assigned', role: 'instructor' },
    { sessionId: session.sessionId, clientId }, { kind: 'reschedule', start: iso(start + 60 * minute) }, 'aladin-move');
  assert.equal(updated.status, 'applied');
  assert.equal((await (await request(staffPath, 'GET', undefined, assigned)).json()).sessions[0].start, iso(start + 60 * minute));

  const created = await request(drafts, 'POST', {
    serviceId: 'clarity', requestKey: 'attach-after-booking', starts: [iso(start + 120 * minute)],
  }, buyer);
  assert.equal(created.status, 201);
  const draft = await created.json();
  const intakePath = `${drafts}/${draft.purchaseId}/intake`;
  const forms = await Promise.all([1, 2].map(async () => {
    const accepted = await (await request('/api/public/intake', 'POST', intakeBody)).json();
    return { intakeId: accepted.intakeId, receiptToken: accepted.receiptToken };
  }));
  const attachments = await Promise.all(forms.map(form => request(intakePath, 'POST', form, buyer)));
  assert.deepEqual(attachments.map(item => item.status).sort(), [204, 409]);
  const attached = forms[attachments[0].status === 204 ? 0 : 1];
  assert.equal((await request(intakePath, 'POST', attached, buyer)).status, 204);
}

test('signed-in checkout claims anonymous intake, preserves the original submission and protects the result', t => mountedIntakeHandoff(t));

test('MongoDB allows only one client to claim an anonymous intake receipt', {
  skip: !process.env.RUHMAYA_BOOKING_TEST_MONGO,
}, t => mountedIntakeHandoff(t, process.env.RUHMAYA_BOOKING_TEST_MONGO));
