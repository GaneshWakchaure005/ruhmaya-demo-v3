import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { EventEmitter, once } from 'node:events';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { createMongoBookingStore, day, minute } from '../src/booking/index.js';
import type { CalendarInput, CalendarResult, Draft } from '../src/booking/index.js';
import { logger } from '../src/brainer/observe.js';
import { createRuhmayaApp } from '../src/ruhmaya/app.js';
import { hashStaffPassword } from '../src/ruhmaya/staff.js';
import { iso, memoryStore } from './fixtures/booking.js';

const origin = 'https://staging.example.test';
const initialTime = Date.parse('2027-01-04T08:00:00Z');
const firstSlot = Date.parse('2027-01-06T06:30:00Z');
const clientEmail = 'client@example.test';
const ownerEmail = 'owner@example.test';
const address = '12 Example Road, Pune';
const meetUrl = 'https://meet.google.com/abc-defg-hij';
const bookingApi = '/api/booking';
const staffApi = bookingApi + '/staff';
const settingsApi = '/api/ruhmaya/staff/payment-settings';
const password = 'stage 1 test password for fixtures';
const staffAccounts = hashStaffPassword(password).then(passwordHash => JSON.stringify([
  { id: 'owner', role: 'owner', username: 'owner', passwordHash },
  { id: 'instructor', role: 'instructor', username: 'instructor', passwordHash },
]));
const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jBFsAAAAASUVORK5CYII=', 'base64'
);
const mongoUri = process.env.RUHMAYA_BOOKING_TEST_MONGO;

async function json(response: Response, status: number) {
  assert.equal(response.status, status, `${response.status} ${response.statusText} at ${response.url}`);
  return response.json();
}

async function error(response: Response, status: number, code: string) {
  const body = await json(response, status);
  assert.equal(body.error?.code, code);
  assert.equal(body.stack, undefined);
  assert.equal(body.error.stack, undefined);
  assert.equal(body.error.body, undefined);
}

async function fixture(t: TestContext, uri?: string, runWorker = false) {
  let now = initialTime;
  let onlineMeeting: CalendarResult = { meet: 'ready', joinUrl: meetUrl };
  const clients = new Map([['fixture-client', randomUUID()], ['fixture-other', randomUUID()]]);
  const memory = uri ? undefined : memoryStore();
  const calendarCalls: CalendarInput[] = [];
  const events = new Map<string, CalendarInput>();
  const mail: (Draft & { id: string })[] = [];
  const mailEvents = new EventEmitter();
  const host = await createRuhmayaApp({
    env: {
      BRAINER_MODE: uri ? 'production' : 'memory',
      MONGODB_URI: uri,
      MONGODB_DATABASE: uri ? 'ruhmaya_stage1_' + randomUUID().replaceAll('-', '') : undefined,
      RUHMAYA_ORIGIN: origin,
      RUHMAYA_OWNER_EMAIL: ownerEmail,
      RUHMAYA_STAFF_ACCOUNTS: await staffAccounts,
      RUHMAYA_SUBMISSION_POLICY: JSON.stringify({
        intakeRetention: { days: 30, ownerDeletion: true },
        intakeForms: [{
          serviceId: 'clarity', version: 'stage1-fixture', consent: 'Fixture consent.',
          questions: [{ id: 'goal', label: 'Your goal', type: 'text', required: true, maxLength: 100 }],
        }],
      }),
    },
    clients: {
      browser: { signInPath: '/client/sign-in' },
      actions: ['booking:read', 'booking:change'],
      async authenticate(req) {
        const token = req.get('authorization');
        const id = token && clients.get(token);
        if (id) return { kind: 'client', id };
      },
    },
    booking: {
      store: memory,
      worker: runWorker ? {} : false,
      now: () => now,
      online: id => !id.endsWith('-in-person'),
      clientEmail: async client => client.id === clients.get('fixture-client') ? clientEmail : 'other@example.test',
      policy: {
        flow: 'pay_before_confirmation_without_hold',
        unpaidMinutes: 30, reviewWindowMinutes: 1440, maxPaymentAttempts: 3,
        programme({ operation, proposed }) {
          return operation !== 'create' || proposed.every((session, index) => session.start - proposed[0].start === index * 7 * day);
        },
        change: () => true,
      },
      calendar: {
        async busy(_range, exclude) { return [...events.values()].filter(event => event.eventId !== exclude); },
        async sync(input) {
          calendarCalls.push(input);
          events.set(input.eventId, input);
          return input.online ? onlineMeeting : { meet: 'not_requested' };
        },
        async cancel(input) { events.delete(input.eventId); },
      },
      mail: {
        async send(draft) {
          mail.push(draft);
          mailEvents.emit('sent');
          return { providerMessageId: draft.id };
        },
      },
    },
  });
  const server = host.app.listen(0, '127.0.0.1');
  t.after(async () => {
    try {
      await new Promise<void>((resolve, reject) => server.close(err => err ? reject(err) : resolve()));
      await host.services.db?.dropDatabase();
    } finally {
      await host.close();
    }
  });
  await once(server, 'listening');
  const listen = server.address();
  assert(listen && typeof listen === 'object' && host.booking);
  const work = host.booking;
  const db = host.services.db;
  let store = memory;
  if (!store) {
    assert(db);
    const indexes = () => Promise.all(['receipts', 'receiptUploads', 'payments']
      .map(name => db.collection('ruhmaya_booking_' + name).indexes()));
    const initial = await indexes();
    const [receipts, uploads, attempts] = initial;
    assert(receipts.some(index => index.key.purchaseId === 1));
    assert(receipts.some(index => index.key.sha256 === 1));
    assert(receipts.some(index => index.key.deleteAfter === 1));
    assert(uploads.some(index => index.key.purchaseId === 1 && index.key.createdAt === 1));
    assert(uploads.some(index => index.key.expiresAt === 1 && index.expireAfterSeconds === 0));
    assert(attempts.some(index => index.key['receipt.sha256'] === 1));
    assert(attempts.some(index => index.key['receipt.uploadedAt'] === 1));
    store = await createMongoBookingStore(db);
    assert.deepEqual(await indexes(), initial);
  }

  function request(path: string, options: RequestInit = {}) {
    const headers = new Headers(options.headers);
    if (!headers.has('origin')) headers.set('origin', origin);
    return fetch(`http://127.0.0.1:${listen.port}${path}`, { ...options, headers });
  }

  async function write(path: string, body: unknown, auth?: HeadersInit, method = 'POST') {
    const headers = new Headers(auth);
    headers.set('content-type', 'application/json');
    return request(path, { method, headers, body: JSON.stringify(body) });
  }

  async function signIn(username: string) {
    const response = await write('/api/staff/session', { username, password });
    await json(response, 200);
    const cookie = response.headers.getSetCookie()[0]?.split(';', 1)[0];
    assert(cookie);
    return { cookie };
  }

  const owner = await signIn('owner');
  const client = { authorization: 'fixture-client' };
  const other = { authorization: 'fixture-other' };
  assert.equal((await request('/api/client/session')).status, 401);
  assert.deepEqual(await json(await request('/api/client/session', { headers: client }), 200), {
    kind: 'client', id: clients.get('fixture-client'),
  });

  await json(await write(staffApi + '/schedule', {
    zone: 'Asia/Kolkata', stepMinutes: 60, noticeMinutes: 30, horizonDays: 45,
    hours: Array.from({ length: 5 }, (_, i) => ({ weekday: i + 1, startMinute: 720, endMinute: 1020 })),
  }, owner, 'PUT'), 200);

  const purchasePath = (id: string) => bookingApi + '/purchases/' + id;
  const staffPath = (id: string) => staffApi + '/purchases/' + id;
  const attemptPath = (attempt: string) => '/attempts/' + attempt;
  const create = (serviceId = 'clarity', times = [firstSlot], auth = client) =>
    write(bookingApi + '/purchases', { serviceId, starts: times.map(iso), requestKey: randomUUID() }, auth);
  const start = (id: string, auth = client) => write(purchasePath(id) + '/manual-payment', {}, auth);
  const result = async (id: string) => json(await request(purchasePath(id), { headers: client }), 200);
  const detail = async (id: string) => json(await request(staffPath(id), { headers: owner }), 200);
  const upload = (id: string, attempt: string, body: BodyInit = png, auth = client) =>
    request(purchasePath(id) + attemptPath(attempt) + '/receipt', {
      method: 'POST', body, headers: { ...auth, 'content-type': 'image/png' },
    });
  const review = (id: string, attempt: string, decision = 'approve', reason?: string, auth: HeadersInit = owner) =>
    write(staffPath(id) + attemptPath(attempt) + '/review', { decision, reason }, auth);

  return {
    request, write, signIn, owner, client, other, store, detail, create, start, upload, review, result, events, calendarCalls, mail,
    purchasePath, staffPath,
    setOnlineMeeting(meeting: CalendarResult) { onlineMeeting = meeting; },
    async waitForMail(predicate: (draft: Draft) => boolean, count: number) {
      const signal = AbortSignal.timeout(3000);
      while (mail.filter(predicate).length < count) await once(mailEvents, 'sent', { signal });
      return mail.filter(predicate);
    },
    async settings(includeAddress = true) {
      const { revision } = await json(await request(settingsApi, { headers: owner }), 200);
      await json(await write(settingsApi, {
        revision, upiId: 'fixture@bank', payeeName: 'Fixture RUHMAYA', ...(includeAddress && { inPersonAddress: address }),
      }, owner, 'PUT'), 200);
      await json(await request(settingsApi + '/qr', {
        method: 'PUT', body: png, headers: { ...owner, 'content-type': 'image/png' },
      }), 200);
    },
    async availability(serviceId: string, from = firstSlot, to = from + day) {
      const query = new URLSearchParams({ from: iso(from), to: iso(to) });
      const data = await json(await request(`/api/public/booking/availability/${serviceId}?${query}`), 200);
      assert.equal(data.zone, 'Asia/Kolkata');
      return data.slots.map((slot: { start: string }) => slot.start);
    },
    async attach(id: string) {
      const { intakeId, receiptToken } = await json(await write('/api/public/intake', {
        serviceId: 'clarity', formVersion: 'stage1-fixture', consent: true, answers: { goal: 'A fixture goal.' },
      }, client), 201);
      assert.equal((await write(purchasePath(id) + '/intake', { intakeId, receiptToken }, client)).status, 204);
    },
    async advance(minutes: number) {
      now += minutes * minute;
      await this.drain();
    },
    async drain() {
      await work.booking.runDue();
      await work.calendar.runDue();
      await work.email.runDue();
    },
    async notices(purchaseId: string, kind: string) {
      return store.find('email', { 'booking.purchaseId': purchaseId, 'booking.kind': kind });
    },
  };
}

type Fixture = Awaited<ReturnType<typeof fixture>>;

async function awaitingReview(f: Fixture, serviceId = 'clarity', times = [firstSlot]) {
  const { purchaseId } = await json(await f.create(serviceId, times), 201);
  const { attemptId, amountMinor, reference, upiLink, qrUrl } = await json(await f.start(purchaseId), 200);
  assert.match(reference, /^RM-[A-Z2-9]{6}$/);
  const link = new URL(upiLink);
  assert.equal(link.protocol, 'upi:');
  assert.deepEqual(Object.fromEntries(link.searchParams), {
    pa: 'fixture@bank', pn: 'Fixture RUHMAYA', am: (amountMinor / 100).toFixed(2), cu: 'INR', tn: reference,
  });
  assert.deepEqual(Buffer.from(await (await f.request(qrUrl)).arrayBuffer()), png);
  assert.equal((await f.result(purchaseId)).nextAction, 'upload_receipt');
  assert.equal((await f.upload(purchaseId, attemptId)).status, 200);
  assert.equal((await f.result(purchaseId)).nextAction, 'awaiting_verification');
  return { purchaseId, attemptId, amountMinor, reference };
}

async function assertConfirmed(f: Fixture, purchaseId: string, times: number[]) {
  const detail = await f.detail(purchaseId);
  assert.deepEqual(detail.sessions.map((session: { status: string }) => session.status), times.map(() => 'confirmed'));
  const notices = await f.notices(purchaseId, 'confirmation');
  assert.deepEqual(notices.map(notice => notice.to).sort(), times.flatMap(() => [clientEmail, ownerEmail]).sort());
  assert(notices.every(notice => f.mail.filter(sent => sent.id === notice._id).length === 1));
  const reminders = await f.notices(purchaseId, 'reminder');
  assert.deepEqual(reminders.map(reminder => reminder.dueAt).sort(), times.flatMap(time => [
    time - day, time - 120 * minute, time - 60 * minute,
  ]).sort());
  assert(reminders.every(reminder => reminder.status === 'queued' && reminder.to === clientEmail));
  return { detail, notices, reminders };
}

async function onlineFlow(f: Fixture, { serviceId = 'clarity-online', concurrent = false } = {}) {
  const quote = await json(await f.request('/api/public/services/' + serviceId), 200);
  assert.equal(quote.amountMinor, 99_900);
  assert.equal(quote.currency, 'INR');
  const { purchaseId, attemptId, amountMinor, reference } = await awaitingReview(f, serviceId);
  assert.equal(amountMinor, quote.amountMinor);
  assert(!(await f.availability(serviceId)).includes(iso(firstSlot)));
  await f.attach(purchaseId);
  await f.advance(31);
  const queue = await json(await f.request(staffApi + '/purchases?status=to_verify', { headers: f.owner }), 200);
  assert(queue.items.some((item: { purchaseId: string }) => item.purchaseId === purchaseId));
  assert(f.mail.some(message => message.to === clientEmail && message.subject === "We've received your payment receipt"));
  assert(f.mail.some(message => message.to === ownerEmail && message.subject.includes(reference)));
  const receipt = await f.request(f.staffPath(purchaseId) + '/attempts/' + attemptId + '/receipt', { headers: f.owner });
  assert.equal(receipt.status, 200);
  assert.equal(receipt.headers.get('cache-control'), 'private, no-store');
  assert.equal(receipt.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(receipt.headers.get('content-disposition'), 'inline');
  assert.equal(receipt.headers.get('content-security-policy'), 'sandbox');
  assert.deepEqual(Buffer.from(await receipt.arrayBuffer()), png);
  if (concurrent) {
    const approvals = await Promise.all([f.review(purchaseId, attemptId), f.review(purchaseId, attemptId)]);
    assert(approvals.every(response => response.ok), approvals.map(response => response.status).join(', '));
  } else {
    assert((await f.review(purchaseId, attemptId)).ok);
  }
  await f.drain();
  const { detail, notices } = await assertConfirmed(f, purchaseId, [firstSlot]);
  assert.equal(detail.onboardingFormPending, false);
  assert.equal(detail.sessions[0].calendar.joinUrl, meetUrl);
  assert(notices.every(notice => notice.text.includes(meetUrl) && notice.text.includes('IST')));
  assert.equal(f.calendarCalls.length, 1);
  assert.equal(f.events.size, 1);
  assert.equal(f.calendarCalls[0].online, true);
  return { purchaseId, attemptId };
}

test('clarity online goes end to end from booking to reminders', async t => {
  const f = await fixture(t);
  await f.settings();
  await onlineFlow(f);
});

test('the approval worker sends one confirmation and follows up when Meet becomes ready', async t => {
  const f = await fixture(t, undefined, true);
  f.setOnlineMeeting({ meet: 'pending' });
  await f.settings();
  const { purchaseId, attemptId } = await awaitingReview(f, 'clarity-online');
  const decision = '/api/owner/booking/purchases/' + purchaseId + '/attempts/' + attemptId + '/review';
  await json(await f.write(decision, { decision: 'approve' }, f.owner), 200);

  const confirmations = await f.waitForMail(draft => /session is confirmed|^Session confirmed/.test(draft.subject), 2);
  assert.deepEqual(confirmations.map(draft => draft.to).sort(), [clientEmail, ownerEmail]);
  assert(confirmations.every(draft => draft.text.includes('Your Google Meet link will follow in a separate email.') &&
    /6 January 2027.*12:00.*IST/.test(draft.text) && !draft.text.includes(meetUrl)));
  const [session] = (await f.result(purchaseId)).sessions;
  assert.equal(session.status, 'confirmed');
  assert.equal(session.meetStatus, 'pending');
  assert.equal(session.joinUrl, undefined);

  f.setOnlineMeeting({ meet: 'ready', joinUrl: meetUrl });
  await f.advance(1);
  const followUps = () => f.mail.filter(draft => draft.subject === 'Your Google Meet link for RUHMAYA');
  assert.deepEqual(followUps().map(draft => draft.to).sort(), [clientEmail, ownerEmail]);
  assert(followUps().every(draft => draft.text.includes(meetUrl) && draft.html?.includes(`href="${meetUrl}"`)));
  assert.equal((await f.result(purchaseId)).sessions[0].joinUrl, meetUrl);

  await json(await f.write(decision, { decision: 'approve' }, f.owner), 200);
  const retry = '/api/owner/booking/sessions/' + session.sessionId + '/calendar/retry';
  f.setOnlineMeeting({ meet: 'pending' });
  assert.equal((await f.write(retry, {}, f.owner)).status, 204);
  await f.drain();
  f.setOnlineMeeting({ meet: 'ready', joinUrl: meetUrl });
  await f.advance(1);
  assert.equal(followUps().length, 2);

  const replacement = 'https://meet.google.com/def-ghij-klm';
  f.setOnlineMeeting({ meet: 'ready', joinUrl: replacement });
  assert.equal((await f.write(retry, {}, f.owner)).status, 204);
  await f.drain();
  assert.equal(followUps().length, 4);
  assert.deepEqual(followUps().filter(draft => draft.text.includes(replacement)).map(draft => draft.to).sort(), [clientEmail, ownerEmail]);
  assert.equal(f.events.size, 1);
  assert.equal(new Set(f.calendarCalls.map(call => call.eventId)).size, 1);
  assert.equal(f.mail.filter(draft => /session is confirmed|^Session confirmed/.test(draft.subject)).length, 2);
});

test('Calendar recovery does not resend a Meet link already included in confirmation', async t => {
  const f = await fixture(t);
  await f.settings();
  const { purchaseId } = await onlineFlow(f);
  const [session] = (await f.result(purchaseId)).sessions;

  f.setOnlineMeeting({ meet: 'pending' });
  const retry = '/api/owner/booking/sessions/' + session.sessionId + '/calendar/retry';
  assert.equal((await f.write(retry, {}, f.owner)).status, 204);
  await f.drain();
  f.setOnlineMeeting({ meet: 'ready', joinUrl: meetUrl });
  await f.advance(1);

  assert.equal((await f.result(purchaseId)).sessions[0].joinUrl, meetUrl);
  assert.equal(f.events.size, 1);
  assert(!f.mail.some(draft => draft.subject === 'Your Google Meet link for RUHMAYA'));
});

test('clarity in person has an address and no meet link', async t => {
  const f = await fixture(t);
  await f.settings();
  const { purchaseId, attemptId } = await awaitingReview(f, 'clarity-in-person');
  await f.attach(purchaseId);
  assert((await f.review(purchaseId, attemptId)).ok);
  await f.drain();
  const { detail, notices, reminders } = await assertConfirmed(f, purchaseId, [firstSlot]);
  assert.equal(detail.sessions[0].calendar.meet, 'not_requested');
  assert.equal(detail.sessions[0].calendar.joinUrl, undefined);
  assert.equal(detail.sessions[0].calendar.conferenceRequestId, undefined);
  assert.equal(f.calendarCalls.length, 1);
  assert.equal(f.calendarCalls[0].online, false);
  assert(notices.every(notice => /6 January 2027.*12:00.*IST/.test(notice.text) && notice.html?.includes(address)));
  assert([...notices, ...reminders].every(notice => notice.text.includes(address) && !/meet\.google\.com|Google Meet/.test(notice.text)));
});

test('self discovery confirms four sessions for one payment', async t => {
  const f = await fixture(t);
  await f.settings();
  const times = Array.from({ length: 4 }, (_, week) => firstSlot + week * 7 * day);
  const { purchaseId, attemptId, amountMinor } = await awaitingReview(f, 'self-discovery-online', times);
  assert.equal(amountMinor, 399_900);
  for (const time of times) assert(!(await f.availability('self-discovery-online', time)).includes(iso(time)));
  assert((await f.review(purchaseId, attemptId)).ok);
  await f.drain();
  await assertConfirmed(f, purchaseId, times);
  assert.equal(f.events.size, 4);
  const attempts = await f.store.find('payments', { purchaseId });
  assert.deepEqual(attempts.map(a => [a._id, a.status, a.amountMinor]), [[attemptId, 'successful', 399_900]]);
});

test('skipped form still confirms and shows form pending', async t => {
  const f = await fixture(t);
  await f.settings();
  const { purchaseId, attemptId } = await awaitingReview(f);
  assert((await f.review(purchaseId, attemptId)).ok);
  await f.drain();
  const { detail, notices, reminders } = await assertConfirmed(f, purchaseId, [firstSlot]);
  assert.equal(detail.onboardingFormPending, true);
  assert.equal((await f.result(purchaseId)).onboardingFormPending, true);
  assert([...notices, ...reminders].every(notice => notice.text.includes(`${origin}/onboarding/clarity?purchase=${purchaseId}`)));
  await f.attach(purchaseId);
  const next = await json(await f.create('clarity', [firstSlot + 60 * minute]), 201);
  assert.equal(next.onboardingFormPending, false);
});

test('reject then re-upload then approve confirms once', async t => {
  const f = await fixture(t);
  await f.settings();
  const { purchaseId, attemptId, reference } = await awaitingReview(f);
  await error(await f.review(purchaseId, attemptId, 'reject'), 422, 'review_reason_required');
  const reason = 'Receipt unclear';
  assert((await f.review(purchaseId, attemptId, 'reject', reason)).ok);
  await error(await f.review(purchaseId, attemptId), 409, 'payment_already_reviewed');
  await f.drain();
  assert.equal((await f.result(purchaseId)).nextAction, 'retry_payment');
  const rejection = f.mail.find(message => message.to === clientEmail && message.text.includes(reason));
  assert(rejection);
  assert(rejection.text.includes(`${origin}/booking/result/${purchaseId}`));
  assert.match(rejection.text, /Your slot is held until/);
  const retry = await json(await f.start(purchaseId), 200);
  assert.notEqual(retry.attemptId, attemptId);
  assert.equal(retry.reference, reference);
  assert.equal((await f.upload(purchaseId, retry.attemptId)).status, 200);
  assert((await f.review(purchaseId, retry.attemptId)).ok);
  await f.drain();
  await assertConfirmed(f, purchaseId, [firstSlot]);
  assert.equal(f.calendarCalls.length, 1);
});

test('double approve creates one calendar event', async t => {
  const f = await fixture(t);
  await f.settings();
  const { purchaseId, attemptId } = await awaitingReview(f);
  const decisions = await Promise.all([f.review(purchaseId, attemptId), f.review(purchaseId, attemptId)]);
  assert.deepEqual(await json(decisions[0], 200), await json(decisions[1], 200));
  await f.drain();
  await assertConfirmed(f, purchaseId, [firstSlot]);
  assert.equal(f.calendarCalls.length, 1);
});

test('the temporary hold releases without closing QR payment', async t => {
  const f = await fixture(t);
  await f.settings();
  const purchases = '/api/client/booking/purchases';
  const draft = { serviceId: 'clarity-online', starts: [iso(firstSlot)], requestKey: randomUUID() };
  const { purchaseId, holdUntil, expiresAt } = await json(await f.write(purchases, draft, f.client), 201);
  const path = purchases + '/' + purchaseId;
  const read = () => f.request(path, { headers: f.client }).then(response => json(response, 200));
  assert.equal(holdUntil, iso(initialTime + 30 * minute));
  assert.equal(expiresAt, iso(firstSlot));
  const replay = await json(await f.write(purchases, draft, f.client), 201);
  assert.equal(replay.purchaseId, purchaseId);
  assert.equal(replay.holdUntil, holdUntil);
  assert.equal((await f.request(path, { headers: f.other })).status, 403);
  const started = await json(await f.start(purchaseId), 200);
  assert(!(await f.availability('clarity')).includes(iso(firstSlot)));
  await f.advance(30);
  const released = await read();
  assert.equal(released.holdUntil, holdUntil);
  assert.equal(released.expiresAt, expiresAt);
  assert.equal(released.sessions[0].status, 'awaiting_payment');
  assert.equal(released.nextAction, 'upload_receipt');
  assert((await f.availability('clarity')).includes(iso(firstSlot)));
  const reloaded = await json(await f.start(purchaseId), 200);
  assert.deepEqual(reloaded, started);
  const { attemptId } = reloaded;
  await error(await f.upload(purchaseId, attemptId, Buffer.from('invalid proof')), 422, 'receipt_type_not_allowed');
  const receipt = await json(await f.upload(purchaseId, attemptId), 200);
  const review = await read();
  assert.equal(review.nextAction, 'awaiting_verification');
  assert.equal(review.holdUntil, receipt.expiresAt);
  assert.equal(review.expiresAt, receipt.expiresAt);
  const queue = await json(await f.request('/api/owner/booking/purchases?status=to_verify', { headers: f.owner }), 200);
  assert.equal(queue.items.find((item: { purchaseId: string }) => item.purchaseId === purchaseId)?.reference, started.reference);
  assert(!(await f.availability('clarity')).includes(iso(firstSlot)));
});

test('a validated QR URL cannot serve a replacement image', async t => {
  const f = await fixture(t);
  await f.settings();
  const { purchaseId } = await json(await f.create(), 201);
  const previous = await json(await f.start(purchaseId), 200);
  assert.equal((await f.request(previous.qrUrl)).status, 200);
  await f.settings();
  assert.equal((await f.request(previous.qrUrl)).status, 404);
  const current = await json(await f.start(purchaseId), 200);
  assert.equal(current.attemptId, previous.attemptId);
  assert.equal(current.reference, previous.reference);
  assert.notEqual(current.qrUrl, previous.qrUrl);
  assert.equal((await f.request(current.qrUrl)).status, 200);
});

test('late approval needs resolution', async t => {
  const f = await fixture(t);
  await f.settings();
  const { purchaseId, attemptId } = await awaitingReview(f);
  await f.advance(1441);
  await json(await f.create('clarity', [firstSlot], f.other), 201);
  assert((await f.review(purchaseId, attemptId)).ok);
  await f.drain();
  assert.equal((await f.result(purchaseId)).nextAction, 'contact_staff');
  const queue = await json(await f.request('/api/owner/booking/purchases?status=needs_resolution', { headers: f.owner }), 200);
  assert(queue.items.some((item: { purchaseId: string }) => item.purchaseId === purchaseId));
  assert.equal(f.calendarCalls.length, 0);
});

test('a rejected receipt for a released and taken slot can be retried without promising a hold', async t => {
  const f = await fixture(t);
  await f.settings();
  const { purchaseId } = await json(await f.create(), 201);
  const { attemptId, reference } = await json(await f.start(purchaseId), 200);
  await f.advance(31);
  const competing = await json(await f.create('clarity', [firstSlot], f.other), 201);
  await json(await f.upload(purchaseId, attemptId), 200);
  assert.equal((await f.result(purchaseId)).holdUntil, undefined);
  await json(await f.review(purchaseId, attemptId, 'reject', 'Receipt unclear'), 200);
  await f.drain();
  const rejection = f.mail.find(message => message.subject === 'Action needed for your RUHMAYA booking');
  assert(rejection);
  assert(rejection.text.includes(`${origin}/booking/result/${purchaseId}`));
  assert.doesNotMatch(rejection.text, /Your slot is held until/);

  const retry = await json(await f.start(purchaseId), 200);
  assert.notEqual(retry.attemptId, attemptId);
  assert.equal(retry.reference, reference);
  await json(await f.upload(purchaseId, retry.attemptId), 200);
  assert.equal((await f.result(purchaseId)).nextAction, 'awaiting_verification');
  assert.equal((await f.store.get('purchases', purchaseId))?.holdsSlot, undefined);
  assert.equal((await f.store.get('purchases', competing.purchaseId))?.holdsSlot, true);
});

test('unsafe uploads and other clients are refused', async t => {
  const f = await fixture(t);
  await f.settings();
  const { purchaseId } = await json(await f.create('clarity'), 201);
  const { attemptId } = await json(await f.start(purchaseId), 200);
  await error(await f.upload(purchaseId, attemptId, '<html>fixture receipt</html>'), 422, 'receipt_type_not_allowed');
  await error(await f.upload(purchaseId, attemptId, Buffer.alloc(6 * 1024 * 1024)), 413, 'receipt_too_large');
  assert.deepEqual(await f.store.find('receipts', { purchaseId }), []);
  assert.equal((await f.upload(purchaseId, attemptId, png, f.other)).status, 403);
  assert.equal((await f.start(purchaseId, f.other)).status, 403);
  const result = f.purchasePath(purchaseId);
  assert.equal((await f.request(result, { headers: f.other })).status, 403);
  const intake = { intakeId: randomUUID(), receiptToken: '0'.repeat(64) };
  assert.equal((await f.write(result + '/intake', intake, f.other)).status, 403);
  const crossSite = { ...f.client, origin: 'https://elsewhere.example.test' };
  assert.equal((await f.start(purchaseId, crossSite)).status, 403);
  assert.equal((await f.upload(purchaseId, attemptId, png, crossSite)).status, 403);
  assert.equal((await f.write(result + '/intake', intake, crossSite)).status, 403);
});

test('receipt upload logs omit untrusted path identifiers, UTR and file bytes', async t => {
  const f = await fixture(t);
  const info = t.mock.method(logger, 'info', () => {});
  const privateValue = 'private-receipt-content';
  const utr = '012345678901';
  const path = f.purchasePath(encodeURIComponent(clientEmail)) + '/attempts/9876543210/receipt';
  assert.equal((await f.request(path, {
    method: 'POST', body: privateValue, headers: { ...f.client, 'content-type': 'image/png', 'x-upi-utr': utr },
  })).status, 404);
  assert.deepEqual(info.mock.calls.map(call => call.arguments), [[{
    size: privateValue.length, type: 'image/png', result: 'purchase_not_found',
  }]]);
});

test('payments and in-person stay off until settings are complete', async t => {
  const f = await fixture(t);
  const settings = '/api/ruhmaya/payment-settings';
  assert.deepEqual(await json(await f.request(settings), 200), { available: false, inPersonAvailable: false });
  await error(await f.create('clarity-in-person'), 409, 'in_person_unavailable');
  const { purchaseId, holdUntil } = await json(await f.create(), 201);
  assert.equal(holdUntil, undefined);
  await error(await f.start(purchaseId), 503, 'payments_unavailable');
  await f.settings(false);
  await error(await f.create('clarity-in-person', [firstSlot + 60 * minute]), 409, 'in_person_unavailable');
  await json(await f.start(purchaseId), 200);
  await f.settings();
  assert.equal((await json(await f.request(settings), 200)).inPersonAvailable, true);
  await json(await f.create('clarity-in-person', [firstSlot + 60 * minute]), 201);
});

test('business hours are weekdays in IST and both formats share booked slots', async t => {
  const f = await fixture(t);
  await f.settings();
  const friday = Date.parse('2027-01-08T06:30:00Z');
  const monday = friday + 3 * day;
  const times = [friday, monday].flatMap(start => Array.from({ length: 5 }, (_, i) => iso(start + i * 60 * minute)));
  assert.deepEqual(await f.availability('clarity-online', friday - 6 * 60 * minute, monday + day), times);
  const { purchaseId, attemptId } = await awaitingReview(f, 'clarity-online', [friday]);
  assert((await f.review(purchaseId, attemptId)).ok);
  await f.drain();
  for (const format of ['online', 'in-person']) {
    assert.deepEqual(await f.availability('clarity-' + format, friday, monday + day), times.slice(1));
  }
});

test('staff booking and payment settings routes enforce authentication and permissions', async t => {
  const f = await fixture(t);
  await f.settings();
  const { purchaseId, attemptId } = await awaitingReview(f);
  const receipt = f.staffPath(purchaseId) + '/attempts/' + attemptId + '/receipt';
  for (const [headers, status] of [[{}, 401], [f.client, 403]] as const) {
    for (const path of [staffApi + '/purchases?status=to_verify', f.staffPath(purchaseId), receipt, settingsApi]) {
      assert.equal((await f.request(path, { headers })).status, status);
    }
    assert.equal((await f.review(purchaseId, attemptId, 'approve', undefined, headers)).status, status);
  }
  const instructor = await f.signIn('instructor');
  assert.equal((await f.request(receipt, { headers: instructor })).status, 403);
  assert.equal((await f.review(purchaseId, attemptId, 'approve', undefined, instructor)).status, 403);
  assert.equal((await f.write(settingsApi, { revision: 0 }, instructor, 'PUT')).status, 403);
  const crossSite = { ...f.owner, origin: 'https://elsewhere.example.test' };
  assert.equal((await f.review(purchaseId, attemptId, 'approve', undefined, crossSite)).status, 403);
  assert.equal((await f.write(settingsApi, { revision: 0 }, crossSite, 'PUT')).status, 403);
  const qr = (headers: HeadersInit, body: BodyInit) =>
    f.request(settingsApi + '/qr', { method: 'PUT', headers, body });
  assert.equal((await qr(instructor, png)).status, 403);
  assert.equal((await qr(crossSite, png)).status, 403);
  await error(await qr(f.owner, Buffer.alloc(3 * 1024 * 1024)), 413, 'qr_too_large');
  assert.equal((await f.write(settingsApi, { revision: 0, payeeName: 'x'.repeat(257 * 1024) }, f.owner, 'PUT')).status, 413);
});

test('mongo flow commits once under concurrent approve', { skip: !mongoUri }, async t => {
  const f = await fixture(t, mongoUri);
  await f.settings();
  const { purchaseId, attemptId } = await onlineFlow(f, { serviceId: 'clarity', concurrent: true });
  assert.equal((await f.store.find('payments', { purchaseId })).length, 1);
  const events = await f.store.find('paymentEvents');
  assert.equal(events.filter(event => event.observation.attemptId === attemptId && event.observation.status === 'successful').length, 1);
  assert.equal((await f.store.find('receipts', { purchaseId })).length, 1);
});

test('mongo clarity online confirms a manual payment and keeps all three reminders', { skip: !mongoUri }, async t => {
  const f = await fixture(t, mongoUri);
  await f.settings();
  await onlineFlow(f, { serviceId: 'clarity' });
});
