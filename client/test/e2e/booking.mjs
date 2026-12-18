import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { createRuhmayaApp } from '../../../server/src/ruhmaya/app.ts';
import { hashStaffPassword } from '../../../server/src/ruhmaya/staff.ts';
import { day, minute } from '../../../server/src/booking/contracts.ts';
import { iso, memoryStore } from '../../../server/test/fixtures/booking.ts';
import { bookingPolicy, businessSchedule } from '../../../server/test/fixtures/ruhmaya-deployment.mjs';

const ownerPurchases = '/api/owner/booking/purchases';
const clientPurchases = '/api/client/booking/purchases';
const meetUrl = 'https://meet.google.com/abc-defg-hij';
const clientEmail = 'client@example.test';
const ownerEmail = 'owner@example.test';
const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jBFsAAAAASUVORK5CYII=', 'base64'
);

async function json(response, status = 200) {
  assert.equal(response.status(), status, await response.text());
  return response.json();
}

function posted(page, suffix) {
  return page.waitForResponse(response => response.request().method() === 'POST' && response.url().endsWith(suffix));
}

async function selectSlot(page, date) {
  await page.getByLabel('Jump to a date').fill(date);
  await page.getByRole('group', { name: 'Available times on ' + date }).getByRole('button').first().click();
}

async function uploadInBrowser(page, attemptId) {
  await page.getByRole('button', { name: 'Done' }).click();
  await page.getByLabel('Upload payment screenshot').setInputFiles({ name: 'proof.png', mimeType: 'image/png', buffer: png });
  const uploaded = posted(page, '/attempts/' + attemptId + '/receipt');
  await page.getByRole('button', { name: 'Submit for review' }).click();
  await json(await uploaded);
  await page.getByText('Payment proof received', { exact: true }).waitFor();
}

test('manual UPI booking, owner review, and reminder delivery in the browser', { timeout: 45_000 }, async t => {
  const browser = await chromium.launch({ executablePath: process.env.RUHMAYA_TEST_CHROMIUM || undefined });
  t.after(() => browser.close());
  const server = createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const origin = 'http://127.0.0.1:' + server.address().port;

  let now = Date.parse('2027-01-04T08:00:00Z');
  const firstSlot = Date.parse('2027-01-06T06:30:00Z');
  const movedSlot = firstSlot + day;
  const password = randomUUID();
  const buyers = new Map([['client', randomUUID()], ['other', randomUUID()]]);
  const store = memoryStore();
  const sent = new Map();
  const events = new Map();
  const createdEvents = [];
  await store.put('schedule', { _id: 'business', revision: 1, ...businessSchedule });
  const app = await createRuhmayaApp({
    applicationDirectory: fileURLToPath(new URL('../../../server/dist/ruhmaya-client', import.meta.url)),
    env: {
      BRAINER_MODE: 'memory', RUHMAYA_ORIGIN: origin, RUHMAYA_OWNER_EMAIL: ownerEmail,
      RUHMAYA_STAFF_ACCOUNTS: JSON.stringify([
        { id: 'owner', username: 'owner', role: 'owner', passwordHash: await hashStaffPassword(password) },
      ]),
    },
    clients: {
      browser: { signInPath: '/client/sign-in' },
      actions: ['booking:read', 'booking:change'],
      async authenticate(req) {
        const id = buyers.get(req.get('x-fixture-client'));
        if (id) return { kind: 'client', id };
      },
    },
    booking: {
      store, worker: false, now: () => now, clientEmail: async () => clientEmail,
      policy: { ...bookingPolicy, change: () => true },
      calendar: {
        async busy(_range, exclude) { return [...events.values()].filter(event => event.eventId !== exclude); },
        async sync(event) {
          if (!events.has(event.eventId)) createdEvents.push(event.eventId);
          events.set(event.eventId, event);
          return event.online ? { meet: 'ready', joinUrl: meetUrl } : { meet: 'not_requested' };
        },
        async cancel(event) { events.delete(event.eventId); },
      },
      mail: {
        async send(draft) {
          if (!sent.has(draft.id)) sent.set(draft.id, draft);
          return { providerMessageId: draft.id };
        },
        async verify({ body }) { return JSON.parse(body.toString()); },
      },
    },
  });
  t.after(() => app.close());
  server.on('request', app.app);

  const owner = await browser.newPage({ baseURL: origin });
  const client = await browser.newPage({ baseURL: origin, extraHTTPHeaders: { 'x-fixture-client': 'client' } });
  const other = await browser.newContext({ baseURL: origin, extraHTTPHeaders: { 'x-fixture-client': 'other' } });
  owner.setDefaultTimeout(5000);
  client.setDefaultTimeout(5000);
  await client.clock.install({ time: new Date(now) });

  async function drain() {
    await app.booking.booking.runDue();
    await app.booking.calendar.runDue();
    await app.booking.email.runDue();
  }

  await owner.goto('/staff/sign-in?returnTo=/owner/bookings');
  await owner.getByLabel('Username').fill('owner');
  await owner.getByLabel('Password').fill(password);
  const login = posted(owner, '/api/staff/session');
  await owner.getByRole('button', { name: 'Sign in', exact: true }).click();
  await json(await login);
  await owner.waitForURL(url => url.pathname === '/owner/bookings');
  await owner.getByRole('button', { name: 'Refresh bookings' }).waitFor();
  const settings = '/api/ruhmaya/staff/payment-settings';
  await json(await owner.request.put(settings, { data: { revision: 0, upiId: 'fixture@bank', payeeName: 'Fixture RUHMAYA' } }));
  await json(await owner.request.put(settings + '/qr', { headers: { 'content-type': 'image/png' }, data: png }));

  await client.goto('/book/clarity-online');
  await selectSlot(client, '2027-01-06');
  const validated = posted(client, '/manual-payment');
  await client.getByRole('button', { name: 'Review and pay' }).click();
  await client.waitForURL('**/booking/result/*');
  const resultPath = new URL(client.url()).pathname;
  const purchaseId = resultPath.split('/').at(-1);
  const original = await json(await validated);
  await client.getByRole('img', { name: 'UPI payment QR code' }).waitFor();
  await client.getByText(original.reference, { exact: true }).waitFor();
  await uploadInBrowser(client, original.attemptId);

  const openInQueue = async () => {
    await owner.goto('/owner/bookings');
    await owner.getByRole('button', { name: 'To verify', exact: true }).click();
    await owner.getByRole('link', { name: 'Open booking ' + purchaseId }).click();
  };
  await openInQueue();
  await owner.locator('summary').filter({ hasText: 'Attempt 1' }).click();
  const proof = await owner.getByRole('link', { name: 'View payment proof' }).getAttribute('href');
  assert.equal((await owner.request.get(proof)).status(), 200);
  await owner.locator('summary').filter({ hasText: 'Reject proof' }).click();
  await owner.getByLabel('Reason shown to the client').fill('Receipt unclear');
  await owner.getByRole('button', { name: 'Reject proof', exact: true }).click();
  await owner.getByText('Payment proof rejected.', { exact: true }).waitFor();
  await drain();
  const rejection = [...sent.values()].find(draft => draft.subject === 'Action needed for your RUHMAYA booking');
  assert(rejection?.text.includes(origin + resultPath));
  const retryValidated = posted(client, '/manual-payment');
  await client.goto(origin + resultPath);
  const retry = await json(await retryValidated);
  assert.equal(retry.reference, original.reference);
  assert.notEqual(retry.attemptId, original.attemptId);
  await uploadInBrowser(client, retry.attemptId);

  await openInQueue();
  await owner.locator('summary').filter({ hasText: 'Attempt 2' }).click();
  await owner.getByRole('checkbox', { name: 'I verified this payment against the account statement.' }).check();
  const approved = posted(owner, '/review');
  await owner.getByRole('button', { name: 'Approve payment' }).click();
  const reviewPath = ownerPurchases + '/' + purchaseId + '/attempts/' + retry.attemptId + '/review';
  assert.deepEqual(await json(await approved), await json(await owner.request.post(reviewPath, { data: { decision: 'approve' } })));
  await drain();
  await client.reload();
  assert.equal(await client.getByRole('link', { name: 'Join Google Meet' }).getAttribute('href'), meetUrl);
  const result = await json(await client.request.get(clientPurchases + '/' + purchaseId));
  const { sessionId } = result.sessions[0];
  assert.equal(result.sessions[0].status, 'confirmed');
  const confirmations = [...sent.values()].filter(draft => /session is confirmed|^Session confirmed/.test(draft.subject));
  assert.deepEqual(confirmations.map(draft => draft.to).sort(), [clientEmail, ownerEmail]);
  assert(confirmations.every(draft => draft.text.includes(meetUrl) && draft.text.includes('IST')));
  assert.equal(events.size, 1);

  const createPurchase = async (context, start) => json(await context.post(clientPurchases, {
    data: { serviceId: 'clarity-online', starts: [iso(start)], requestKey: randomUUID() },
  }), 201);
  const lost = await createPurchase(client.request, firstSlot + 60 * minute);
  const late = await json(await client.request.post(clientPurchases + '/' + lost.purchaseId + '/manual-payment', { data: {} }));
  now += 31 * minute;
  await createPurchase(other.request, firstSlot + 60 * minute);
  await json(await client.request.post(clientPurchases + '/' + lost.purchaseId + '/attempts/' + late.attemptId + '/receipt', {
    headers: { 'content-type': 'image/png' }, data: png,
  }));
  await json(await owner.request.post(ownerPurchases + '/' + lost.purchaseId + '/attempts/' + late.attemptId + '/review', {
    data: { decision: 'approve' },
  }));
  await drain();
  await owner.goto('/owner/bookings');
  await owner.getByRole('button', { name: 'Needs resolution' }).click();
  await owner.getByRole('link', { name: 'Open booking ' + lost.purchaseId }).waitFor();
  assert.equal(events.size, 1);

  await client.getByRole('button', { name: 'Reschedule', exact: true }).click();
  await selectSlot(client, '2027-01-07');
  const moved = posted(client, '/reschedule');
  await client.getByRole('button', { name: 'Confirm new time' }).click();
  assert.equal((await json(await moved)).start, iso(movedSlot));
  await drain();
  const reminders = () => store.find('email', { 'booking.sessionId': sessionId, 'booking.kind': 'reminder' }, { sort: { dueAt: 1 } });
  const revised = await reminders();
  assert.equal(revised.filter(mail => mail.status === 'cancelled').length, 3);
  const pending = revised.filter(mail => mail.status === 'queued');
  assert.deepEqual(pending.map(mail => mail.dueAt), [1440, 120, 60].map(offset => movedSlot - offset * minute));
  assert.equal(createdEvents.length, 1);

  for (const reminder of pending.slice(0, 2)) {
    now = reminder.dueAt;
    await Promise.all([app.booking.email.runDue(), app.booking.email.runDue()]);
    assert.equal(sent.get(reminder._id)?.to, clientEmail);
  }
  now = pending[2].dueAt;
  await drain();
  const oneHour = sent.get(pending[2]._id);
  assert.match(oneHour.subject, /starts in 1 hour/);
  assert(oneHour.text.includes(meetUrl));
  const delivered = await client.request.post('/api/callbacks/booking/email', { data: {
    eventId: 'fixture-one-hour-delivery', mailId: oneHour.id, providerMessageId: oneHour.id, status: 'delivered',
  } });
  assert.equal(delivered.status(), 204);
  assert.equal((await store.get('email', oneHour.id)).status, 'delivered');
  assert.equal((await reminders()).filter(mail => sent.has(mail._id)).length, 3);

  await client.reload();
  await client.getByRole('button', { name: 'Reschedule', exact: true }).click();
  await selectSlot(client, '2027-01-08');
  const movedAgain = posted(client, '/reschedule');
  await client.getByRole('button', { name: 'Confirm new time' }).click();
  const movedSession = await json(await movedAgain);
  await drain();
  const latest = (await reminders()).filter(mail => mail.status === 'queued');
  assert(latest.length > 0);
  await client.locator(`time[datetime="${movedSession.start}"]`).waitFor();
  await client.getByRole('button', { name: 'Cancel appointment' }).click();
  const cancelled = posted(client, '/cancel');
  await client.getByRole('button', { name: 'Confirm cancellation', exact: true }).click();
  await json(await cancelled);
  now = latest.at(-1).dueAt;
  await drain();
  assert.equal(events.size, 0);
  assert((await reminders()).filter(mail => latest.some(item => item._id === mail._id))
    .every(mail => mail.status === 'cancelled' && !sent.has(mail._id)));
});
