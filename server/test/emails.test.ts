import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { createBooking, day, minute } from '../src/booking/index.js';
import type { Draft, Notice, PaymentAttempt, PaymentNotice, PaymentNoticeKind } from '../src/booking/index.js';
import { ruhmayaNotices } from '../src/booking/ruhmaya-notices.js';
import { createRuhmayaApp } from '../src/ruhmaya/app.js';
import { schedule, setup, signed, start } from './fixtures/booking.js';

const origin = 'https://ruhmaya.example';
const ownerEmail = 'owner@example.com';
const visitorEmail = 'alice@example.com';
const address = '12 Garden Road, Bengaluru';
const meet = 'https://meet.google.com/abc-defg-hij';
const templates = ruhmayaNotices({ origin, ownerEmail, address: async () => address });
const workingHours = 'Our working hours are Monday to Friday, 12 pm to 5 pm.';
const onboardingPrompt = 'Please fill your Client Onboarding Form before your first session:';

const bookingNotice: Notice = {
  kind: 'confirmation', serviceName: 'Clarity', programme: 'clarity', online: true, purchaseId: 'purchase-1',
  sessionId: 'session-1', sessionNumber: 1, sessionCount: 1, visitorEmail,
  start: new Date(start).toISOString(), end: new Date(start + 45 * minute).toISOString(),
  zone: 'UTC', localStart: '05:00', localEnd: '05:45', joinUrl: meet,
};
const paymentDetails = {
  purchaseId: 'purchase-1', serviceName: 'Clarity', online: true, visitorEmail, amountMinor: 120_000, currency: 'INR',
};
const receiptNotice: PaymentNotice = {
  ...paymentDetails, kind: 'receipt_received', reference: 'RM-ABC234',
  firstSessionStart: start, uploadedAt: Date.parse('2027-01-01T06:00:00Z'),
};
const verifyNotice: PaymentNotice = { ...paymentDetails, kind: 'receipt_to_verify', reference: 'RM-ABC234' };
const rejectedNotice: PaymentNotice = {
  ...paymentDetails, kind: 'payment_rejected', reason: 'The amount on the receipt is different.',
  heldUntil: Date.parse('2027-01-04T06:45:00Z'),
};
const hash = (parts: unknown[]) => createHash('sha256').update(JSON.stringify(parts)).digest('hex');

async function emailFixture(owner: string | undefined = ownerEmail) {
  const f = await setup();
  Object.assign(f.dependencies.policy, { ...templates, ownerEmail: owner, reminderBeforeMinutes: [1440, 120, 60] });
  return f;
}

async function confirm(f: Awaited<ReturnType<typeof emailFixture>>, ahead: number, times = [start], serviceId = 'clarity') {
  f.setClock(start - ahead * minute);
  const result = await f.purchase('alice', times, serviceId);
  const attempt = await f.checkout('alice', result.purchaseId, serviceId === 'discovery' ? 399_900 : undefined);
  await f.payments.callback(signed(f.observation(attempt)));
  await f.booking.runDue();
  return result;
}

async function reminders(f: Awaited<ReturnType<typeof emailFixture>>, sessionId: string) {
  return f.store.find('email', { 'booking.sessionId': sessionId, 'booking.kind': 'reminder' }, { sort: { dueAt: 1 } });
}

test('three reminders are queued at 24 hours, 2 hours, and 1 hour before each session', async () => {
  const f = await emailFixture();
  const result = await confirm(f, 2 * 1440);
  const { sessionId } = result.sessions[0];
  const { revision } = (await f.store.get('sessions', sessionId))!;
  await f.calendar.runDue();
  const queued = await reminders(f, sessionId);
  assert.deepEqual(queued.map(mail => [mail.booking?.reminderBeforeMinutes, mail.dueAt, mail.status]), [
    [1440, start - day, 'queued'], [120, start - 120 * minute, 'queued'], [60, start - 60 * minute, 'queued'],
  ]);
  for (const mail of queued) {
    assert.equal(mail._id, hash(['booking', sessionId, revision, 'reminder', 'visitor', mail.booking?.reminderBeforeMinutes]));
    assert.match(mail.text, /https:\/\/meet\.google\.com\//);
  }
});

test('confirmation queues only reminders whose scheduled time is still ahead', async () => {
  for (const [ahead, offsets] of [[180, [120, 60]], [120, [60]], [90, [60]], [60, []], [30, []]] as const) {
    const f = await emailFixture();
    const result = await confirm(f, ahead);
    assert.deepEqual((await reminders(f, result.sessions[0].sessionId)).map(mail => mail.booking?.reminderBeforeMinutes), offsets);
  }
});

test('enabling the one-hour reminder preserves previously queued reminders', async () => {
  const f = await emailFixture();
  f.dependencies.policy.reminderBeforeMinutes = [1440, 120];
  const { sessions: [{ sessionId }] } = await confirm(f, 2 * 1440);
  await f.calendar.runDue();
  const queued = await reminders(f, sessionId);
  assert.equal(queued.length, 2);

  const restarted = createBooking(f.store, {
    ...f.dependencies, policy: { ...f.dependencies.policy, reminderBeforeMinutes: [1440, 120, 60] },
  });
  await restarted.email.runDue();
  assert.deepEqual(await reminders(f, sessionId), queued);
});

test('each reminder sends at its due time and an ambiguous one-hour send retries under the same ID', async () => {
  const f = await emailFixture();
  const { sessions: [{ sessionId }] } = await confirm(f, 2 * 1440);
  await f.calendar.runDue();
  const queued = await reminders(f, sessionId);
  const oneHour = queued.at(-1)!;
  const provider = f.dependencies.mail!;
  let timedOut = false;
  f.dependencies.mail = {
    ...provider,
    async send(draft, signal) {
      const receipt = await provider.send(draft, signal);
      if (draft.id === oneHour._id && !timedOut) {
        timedOut = true;
        throw new Error('Timed out after provider acceptance');
      }
      return receipt;
    },
  };
  for (const reminder of queued) {
    f.setClock(reminder.dueAt - 1);
    await f.email.runDue();
    assert(!f.sent.has(reminder._id));
    f.setClock(reminder.dueAt);
    await Promise.all([f.email.runDue(), f.email.runDue()]);
    assert.equal(f.sent.get(reminder._id)?.to, visitorEmail);
  }
  assert(timedOut);
  assert.equal((await f.store.get('email', oneHour._id))?.status, 'queued');
  f.setClock(oneHour.dueAt + minute);
  const restarted = createBooking(f.store, f.dependencies);
  await Promise.all([restarted.email.runDue(), f.email.runDue()]);
  const delivered = await reminders(f, sessionId);
  assert.deepEqual(delivered.map(mail => [mail.status, mail.attempts.length]), [
    ['accepted', 1], ['accepted', 1], ['accepted', 2],
  ]);
  assert.equal([...f.sent.values()].filter(mail => mail.subject.includes('starts in 1 hour')).length, 1);
});

test('a reminder queued before the ID change stays a single delivery when Calendar refreshes it', async () => {
  const f = await emailFixture();
  const { sessions: [{ sessionId }] } = await confirm(f, 2 * 1440);
  const queued = await reminders(f, sessionId);
  const previous = queued[1];
  const booking = previous.booking!;
  const oldId = hash(['booking', sessionId, booking.revision, 'reminder', 'visitor']);
  await f.store.transaction(async data => {
    for (const mail of queued) await data.remove!('email', mail._id);
    delete booking.reminderBeforeMinutes;
    await data.put('email', { ...previous, _id: oldId, booking });
  });
  await f.calendar.runDue();
  const [refreshed, ...extras] = await reminders(f, sessionId);
  assert.deepEqual(extras, []);
  assert.equal(refreshed._id, oldId);
  assert.equal(refreshed.dueAt, previous.dueAt);
  assert.match(refreshed.text, /https:\/\/meet\.google\.com\//);
});

test('self discovery queues all three reminders for each of the 4 sessions', async () => {
  const f = await emailFixture();
  const times = Array.from({ length: 4 }, (_, index) => start + index * 7 * day);
  const result = await confirm(f, 2 * 1440, times, 'discovery');
  assert.equal(result.sessions.length, 4);
  for (const [{ sessionId }, time] of result.sessions.map((session, index) => [session, times[index]] as const)) {
    assert.deepEqual((await reminders(f, sessionId)).map(mail => mail.dueAt), [time - day, time - 120 * minute, time - 60 * minute]);
  }
});

test('reschedule cancels old reminders and queues new ones; cancel removes queued reminders', async () => {
  const f = await emailFixture();
  const { sessions: [{ sessionId }] } = await confirm(f, 2 * 1440);
  const original = await reminders(f, sessionId);
  const moved = start + 90 * minute;
  await f.booking.reschedule('staff', sessionId, moved);
  const after = await reminders(f, sessionId);
  assert.deepEqual(after.filter(mail => mail.status === 'cancelled').map(mail => mail._id), original.map(mail => mail._id));
  assert.deepEqual(after.filter(mail => mail.status === 'queued').map(mail => mail.dueAt), [moved - day, moved - 120 * minute, moved - 60 * minute]);
  for (const kind of ['rescheduled', 'cancelled']) {
    if (kind === 'cancelled') await f.booking.cancel('staff', sessionId);
    const copies = await f.store.find('email', { 'booking.sessionId': sessionId, 'booking.kind': kind, status: 'queued' });
    assert.deepEqual(copies.map(mail => mail.to).sort(), [visitorEmail, ownerEmail].sort());
  }
  assert.ok((await reminders(f, sessionId)).every(mail => mail.status === 'cancelled'));
});

test('reminder policy rejects 0, duplicates, more than 3 values and non-integers', async () => {
  const f = await setup();
  for (const invalid of [[], [0], [-1], [60, 60], [1, 2, 3, 4], [1.5], [NaN], [180 * 1440 + 1], Array(1), 60]) {
    const policy = { ...f.dependencies.policy, reminderBeforeMinutes: invalid as number[] };
    assert.throws(() => createBooking(f.store, { ...f.dependencies, policy }), /Invalid booking policy/);
  }
  assert.doesNotThrow(() => createBooking(f.store, {
    ...f.dependencies, policy: { ...f.dependencies.policy, reminderBeforeMinutes: [1, 60, 180 * 1440] },
  }));
});

test('online confirmation has the Meet link and no address; in-person has the address and no Meet text', async () => {
  const [{ draft: online }] = await templates.notices(bookingNotice);
  const [{ draft: inPerson }] = await templates.notices({ ...bookingNotice, online: false });
  assert.ok(online.text.includes(meet));
  assert.ok(!online.text.includes(address));
  assert.ok(inPerson.text.includes(address));
  assert.doesNotMatch(inPerson.text + inPerson.html, /Google Meet/);
  for (const draft of [online, inPerson]) assert.match(draft.text, /10:30 am IST/);
  assert.ok(online.html?.includes(`<a href="${meet}">`));
});

test('confirmation goes to the client and a copy to the owner; reminders go to the client only', async () => {
  const f = await emailFixture();
  const { sessions: [{ sessionId }] } = await confirm(f, 2 * 1440);
  await f.email.runDue();
  assert.deepEqual([...f.sent.values()].map(mail => mail.to).sort(), [visitorEmail, ownerEmail].sort());
  assert.ok([...f.sent.values()].every(mail => mail.html?.includes('Team RUHMAYA')));
  assert.ok((await reminders(f, sessionId)).every(mail => mail.to === visitorEmail));
  await f.calendar.runDue();
  await f.email.runDue();
  const meetReady = [...f.sent.values()].filter(mail => mail.subject === 'Your Google Meet link for RUHMAYA');
  assert.deepEqual(meetReady.map(mail => mail.to).sort(), [visitorEmail, ownerEmail].sort());
  assert.ok(meetReady.every(mail => mail.text.includes('https://meet.google.com/')));
});

test('missing owner email skips the owner copy even when the renderer supplies one', async () => {
  const f = await emailFixture('');
  await confirm(f, 2 * 1440);
  await f.email.runDue();
  assert.deepEqual([...f.sent.values()].map(mail => mail.to), [visitorEmail]);
});

test('RUHMAYA deployment defaults use the configured origin, owner email, and reminder times', async t => {
  const f = await setup();
  const client = { kind: 'client', id: randomUUID() } as const;
  const app = await createRuhmayaApp({
    env: { BRAINER_MODE: 'memory', RUHMAYA_ORIGIN: origin, RUHMAYA_OWNER_EMAIL: ` ${ownerEmail} `,
      RUHMAYA_SUBMISSION_POLICY: JSON.stringify({ intakeRetention: { days: 30, ownerDeletion: true } }) },
    clients: { actions: ['booking:read', 'booking:change'], authenticate: async () => client },
    booking: {
      store: f.store, calendar: f.dependencies.calendar, gateway: f.dependencies.gateway, now: f.dependencies.now,
      policy: { ...f.dependencies.policy, notices: undefined, reminderBeforeMinutes: undefined },
      online: () => true, clientEmail: async () => visitorEmail, worker: false,
    },
  });
  t.after(() => app.close());
  const { booking, payments } = app.booking!;
  const owner = { kind: 'staff', id: 'owner', role: 'owner' } as const;
  await booking.setSchedule(owner, schedule);
  f.setClock(start - 2 * day);
  const result = await booking.create(client, { requestKey: 'default-email', serviceId: 'clarity', starts: [start] });
  const attempt = await payments.checkout(client, result.purchaseId, (await f.store.get('purchases', result.purchaseId))!.service);
  await payments.callback(signed(f.observation(attempt)));
  await booking.runDue();
  const copies = await f.store.find('email', { 'booking.kind': 'confirmation' });
  assert.deepEqual(copies.map(mail => mail.to).sort(), [visitorEmail, ownerEmail].sort());
  assert.ok(copies[0].text.includes(`${origin}/onboarding/clarity?purchase=${result.purchaseId}`));
  assert.deepEqual((await reminders(f, result.sessions[0].sessionId)).map(mail => mail.dueAt), [start - day, start - 120 * minute, start - 60 * minute]);
});

test('pending onboarding form adds the form link to confirmation and reminders', async () => {
  const f = await emailFixture();
  f.dependencies.access.hasAcceptedIntake = async () => false;
  f.setClock(start - 2 * day);
  const result = await f.booking.create('alice', { requestKey: 'pending-form', serviceId: 'clarity', starts: [start] });
  const attempt = await f.checkout('alice', result.purchaseId);
  await f.payments.callback(signed(f.observation(attempt)));
  await f.booking.runDue();
  const link = `${origin}/onboarding/clarity?purchase=${result.purchaseId}`;
  const messages = await f.store.find('email', { to: visitorEmail });
  assert.equal(messages.length, 4);
  assert.ok(messages.every(mail => mail.text.includes(`${onboardingPrompt}\n\n${link}`)));
  const [{ draft }] = await templates.notices(bookingNotice);
  assert.ok(!draft.text.includes(onboardingPrompt));
});

test('receipt received email shows the working hours line only outside Mon–Fri 12–5 pm IST', () => {
  for (const [uploadedAt, outside] of [
    ['2027-01-01T06:29:59Z', true], ['2027-01-01T06:30:00Z', false], ['2027-01-01T11:29:59Z', false],
    ['2027-01-01T11:30:00Z', true], ['2027-01-02T07:00:00Z', true], ['2027-01-04T07:00:00Z', false],
  ] as const) {
    const draft = templates.paymentNotice({ ...receiptNotice, uploadedAt: Date.parse(uploadedAt) });
    assert.equal(draft.text.includes(workingHours), outside, uploadedAt);
    assert.match(draft.text, /Your session will be confirmed in the next 1–2 hours\./);
  }
});

async function paymentFixture() {
  const f = await emailFixture();
  const result = await f.purchase('alice');
  const checkout = await f.checkout('alice', result.purchaseId);
  const purchase = (await f.store.get('purchases', result.purchaseId))!;
  const attempt: PaymentAttempt = {
    ...(await f.store.get('payments', checkout.attemptId))!, method: 'manual_upi', reference: 'RM-ABC234',
    receipt: { fileId: 'private-receipt', uploadedAt: receiptNotice.uploadedAt, contentType: 'image/png', size: 5, sha256: 'fixture', utr: '123456789012' },
    review: { decision: 'reject', by: 'owner', at: start, reason: 'Please check <this>: 123456789012.' },
  };
  await f.store.put('payments', attempt);
  return { f, purchase, attempt };
}

test('payment emails are queued once even when called twice', async () => {
  const { f, purchase, attempt } = await paymentFixture();
  const kinds: PaymentNoticeKind[] = ['receipt_received', 'receipt_to_verify', 'payment_rejected'];
  const enqueue = () => f.store.transaction(async data => {
    for (const kind of kinds) await f.email.queuePaymentNotice(data, purchase, attempt, kind);
  });
  await Promise.all([enqueue(), enqueue()]);
  const messages = await f.store.find('email', { 'source.type': 'payment' });
  assert.deepEqual(messages.map(mail => mail._id), kinds.map(kind =>
    hash(['payment', attempt._id, kind, kind === 'receipt_to_verify' ? 'owner' : 'visitor'])));
  assert.deepEqual(messages.map(mail => mail.to), [visitorEmail, ownerEmail, visitorEmail]);
  assert.ok(messages[1].text.includes(`${origin}/owner/bookings/${purchase._id}`));
  assert.ok(messages[2].text.includes(`${origin}/booking/result/${purchase._id}`));
  assert.doesNotMatch(messages[2].text, /Your slot is held until/);
  assert.ok(messages[2].html?.includes('&lt;this&gt;'));
  assert.ok(messages.every(mail => !JSON.stringify(mail).match(/123456789012|private-receipt/)));
  await f.email.runDue();
  const source = { type: 'payment', id: attempt._id } as const;
  assert.equal((await f.email.status('staff', source)).filter(mail => mail.status === 'accepted').length, 3);
  await assert.rejects(f.email.status('alice', source), { code: 'forbidden' });
});

test('receipt upload and owner rejection queue tracked mail through the payment entry points', async () => {
  const f = await emailFixture();
  f.dependencies.paymentSettings = async () => ({ upiId: 'ruhmaya@upi', payeeName: 'RUHMAYA', qrFileId: 'qr-fixture' });
  f.dependencies.staffActorId = caller => caller === 'staff' ? 'owner' : undefined;
  const { purchaseId } = await f.purchase('alice');
  const { attemptId } = await f.payments.startManual('alice', purchaseId);
  const upload = () => f.payments.submitReceipt('alice', purchaseId, attemptId, Buffer.from('%PDF-fixture'), 'application/pdf');
  await upload();
  const { expiresAt } = await upload();
  const reject = () => f.payments.reviewReceipt('staff', purchaseId, attemptId, 'reject', 'Please check the amount.');
  await reject();
  await reject();
  const source = { type: 'payment', id: attemptId } as const;
  const queued = await f.email.status('staff', source);
  assert.deepEqual(queued.map(item => item.status), ['queued', 'queued', 'queued']);
  f.breakMail(true);
  await f.email.runDue();
  assert.ok((await f.email.status('staff', source)).every(item => item.attempts[0].status === 'failed'));
  assert.equal((await f.store.get('payments', attemptId))?.status, 'failed');
  const booking = await f.booking.result('alice', purchaseId);
  assert.equal(booking.expiresAt, expiresAt);
  assert.equal(booking.sessions[0].status, 'awaiting_payment');
});

test('old payment records and email rendering failures can be saved without rolling back payment or booking changes', async () => {
  const { f, purchase, attempt } = await paymentFixture();
  f.dependencies.policy.notices = async () => { throw new Error('address unavailable'); };
  await confirm(f, 2 * 1440, [start + 90 * minute]);
  assert.equal((await f.store.find('sessions', { status: 'confirmed' })).length, 1);
  assert.ok((await f.store.find('email')).every(mail => mail.status === 'failed'));
  const { receipt, reference, review, method, ...legacy } = attempt;
  await f.store.transaction(async data => {
    await data.put('payments', { ...legacy, status: 'failed' });
    await f.email.queuePaymentNotice(data, purchase, legacy, 'receipt_received');
  });
  assert.equal((await f.store.get('payments', legacy._id))?.status, 'failed');
  const [failed] = await f.email.status('staff', { type: 'payment', id: legacy._id });
  assert.equal(failed.failure, 'notice_configuration_invalid');
});

async function reviewDrafts() {
  const bookingTemplates = [
    ['Online confirmation with Meet', bookingNotice],
    ['Online confirmation before Meet is ready', { ...bookingNotice, joinUrl: undefined }],
    ['In-person confirmation', { ...bookingNotice, online: false }],
    ['Rescheduled session', { ...bookingNotice, kind: 'rescheduled' }],
    ['Cancelled session', { ...bookingNotice, kind: 'cancelled', joinUrl: undefined }],
    ['24-hour reminder with onboarding', { ...bookingNotice, kind: 'reminder', reminderBeforeMinutes: 1440, onboardingFormPending: true }],
    ['1-hour reminder in person', { ...bookingNotice, kind: 'reminder', reminderBeforeMinutes: 60, online: false }],
    ['2-hour session flow', { ...bookingNotice, kind: 'reminder', reminderBeforeMinutes: 120 }],
    ['Meet link now available', { ...bookingNotice, kind: 'meet_ready' }],
  ] satisfies readonly [string, Notice][];
  const drafts: [string, Pick<Draft, 'subject' | 'text' | 'html'>][] = [];
  for (const [label, notice] of bookingTemplates) {
    for (const { recipientKey, draft } of await templates.notices(notice)) {
      drafts.push([`${label} · ${recipientKey === 'owner' ? 'Owner' : 'Client'}`, draft]);
    }
  }
  drafts.push(
    ['Receipt received · Client', templates.paymentNotice(receiptNotice)],
    ['Receipt to verify · Owner', templates.paymentNotice(verifyNotice)],
    ['Payment rejected · Client', templates.paymentNotice(rejectedNotice)],
  );
  return drafts;
}

test('no email text contains refund or cancellation policy words', async () => {
  for (const [, draft] of await reviewDrafts()) {
    assert.match(draft.text, /Team RUHMAYA$/);
    assert.match(draft.html!, /<p>Team RUHMAYA<\/p>(?:\s*<\/div>)?$/);
    assert.doesNotMatch(`${draft.subject}\n${draft.text}\n${draft.html}`, /refund|cancel|\bpolicy\b/i);
  }
});

test('snapshot of every template subject and plain text', async () => {
  const sections = (await reviewDrafts()).map(([label, draft]) => `## ${label}\n\n**Subject** ${draft.subject}\n\n${draft.text}`);
  const actual = ['# New text for client approval', ...sections].join('\n\n') + '\n';
  const expected = await readFile(new URL('../../docs/stage1-agent2-email-copy.md', import.meta.url), 'utf8');
  assert.equal(actual, expected);
});
