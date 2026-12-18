import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { MongoClient } from 'mongodb';
import type { Db } from 'mongodb';
import type { CalendarInput, CalendarResult, PaymentObservation, Webhook } from '../src/booking/index.js';
import { createRuhmayaBookingFeature } from '../src/booking/ruhmaya.js';
import { Access } from '../src/ruhmaya/access.js';
import type { Principal } from '../src/ruhmaya/access.js';
import { createRuhmayaApp } from '../src/ruhmaya/app.js';
import { Catalogue, offerOf } from '../src/ruhmaya/catalogue.js';
import { Records } from '../src/ruhmaya/records.js';
import type { RecordBase, RecordTable } from '../src/ruhmaya/records.js';
import { hashStaffPassword } from '../src/ruhmaya/staff.js';
import { bookingPolicy, businessSchedule } from './fixtures/ruhmaya-deployment.mjs';
import { memoryStore } from './fixtures/booking.js';

const mongoUri = process.env.RUHMAYA_TEST_MONGODB_URI;
const owner: Principal = { kind: 'staff', id: 'owner', role: 'owner' };
const minute = 60_000;
const day = 24 * 60 * minute;
// Monday 4 January 2027, 06:30 IST. 12:00 IST is 06:30 UTC.
const now = Date.parse('2027-01-04T01:00:00Z');
const noonIst = Date.parse('2027-01-04T06:30:00Z');
const iso = (time: number) => new Date(time).toISOString();

// Copied from the approved offering image (stage plan §4.2).
const approved = [
  ['clarity-online', 'Ruhmaya Clarity Session', 'clarity', 'online', 99_900, 'session', 1, null],
  ['clarity-in-person', 'Ruhmaya Clarity Session', 'clarity', 'in_person', 120_000, 'session', 1, null],
  ['self-discovery-online', 'Ruhmaya Self Discovery Session', 'self-discovery', 'online', 399_900, 'programme', 4, 4],
  ['self-discovery-in-person', 'Ruhmaya Self Discovery Session', 'self-discovery', 'in_person', 399_900, 'programme', 4, 4],
  ['progress-online', 'Ruhmaya Progress Session', 'progress', 'online', 119_900, 'session', 1, null],
  ['progress-in-person', 'Ruhmaya Progress Session', 'progress', 'in_person', 140_000, 'session', 1, null],
] as const;

/** Records whose memory tables are shared between catalogues, like one MongoDB database. */
class SharedRecords extends Records {
  private readonly tables = new Map<string, RecordTable<RecordBase>>();
  override table<T extends RecordBase>(name: string): RecordTable<T> {
    if (!this.tables.has(name)) this.tables.set(name, super.table<RecordBase>(name));
    return this.tables.get(name) as unknown as RecordTable<T>;
  }
}

const stores = [['memory', undefined], ['MongoDB', mongoUri]] as const;

async function database(t: TestContext, uri?: string) {
  if (!uri) return new SharedRecords();
  const client = await MongoClient.connect(uri);
  const db: Db = client.db('ruhmaya_offers_' + randomUUID().replaceAll('-', ''));
  t.after(async () => { try { await db.dropDatabase(); } finally { await client.close(); } });
  return new Records(db);
}

async function catalogue(records: Records) {
  const value = new Catalogue(records, new Access(records));
  await value.initialize();
  return value;
}

for (const [label, uri] of stores) {
  test(`six offers are listed with the approved names, formats and prices (${label})`, { skip: label === 'MongoDB' && !uri }, async t => {
    const offers = await (await catalogue(await database(t, uri))).list();
    assert.deepEqual(offers.map(offer => [offer.id, offer.name, offer.programme, offer.format, offer.amountMinor,
      offer.priceBasis, offer.sessionCount, offer.programmeWeeks]), approved);
    for (const offer of offers) {
      assert.equal(offer.durationMinutes, 45);
      assert.equal(offer.currency, 'INR');
      assert.equal(offer.intakeRequired, true);
      assert.equal(offer.schedulingEligible, true);
      assert.deepEqual(offer.pendingTerms, []);
    }
  });

  test(`seeding twice keeps one row per offer and keeps owner edits (${label})`, { skip: label === 'MongoDB' && !uri }, async t => {
    const records = await database(t, uri);
    const first = await catalogue(records);
    await first.edit(owner, 'clarity-in-person', { amountMinor: 125_000 });
    const second = await catalogue(records);
    assert.equal((await second.get('clarity-in-person')).amountMinor, 125_000);
    assert.deepEqual((await second.list()).map(offer => offer.id), approved.map(([id]) => id));
    if (records.db) {
      const rows = await records.db.collection('ruhmaya_services').find({ _id: { $in: approved.map(([id]) => id) } as never }).toArray();
      assert.equal(rows.length, 6);
    }
  });

  test(`migration copies an owner-edited legacy price once and never overwrites an edited offer (${label})`, { skip: label === 'MongoDB' && !uri }, async t => {
    const records = await database(t, uri);
    const services = records.table<RecordBase & { description: string | null; amountMinor: number; updatedBy?: string; updatedAt?: number }>('services');
    // Rows as the previous release stored them: the owner edited Clarity and Progress; Self Discovery is untouched.
    await services.insert({ _id: 'clarity', createdAt: 1, description: 'Owner clarity text.', amountMinor: 109_900, updatedBy: 'owner', updatedAt: 2 });
    await services.insert({ _id: 'self-discovery', createdAt: 1, description: null, amountMinor: 1, });
    await services.insert({ _id: 'progress', createdAt: 1, description: 'Owner progress text.', amountMinor: 129_900, updatedBy: 'owner', updatedAt: 2 });
    // The owner already set the new Progress Online price before this release ran its migration.
    await services.insert({ _id: 'progress-online', createdAt: 1, description: 'New progress text.', amountMinor: 130_000, updatedBy: 'owner', updatedAt: 3 });

    const migrated = await catalogue(records);
    const clarity = await migrated.get('clarity-online');
    assert.deepEqual([clarity.amountMinor, clarity.description], [109_900, 'Owner clarity text.']);
    assert.equal((await migrated.get('self-discovery-online')).amountMinor, 399_900);
    assert.equal((await migrated.get('progress-online')).amountMinor, 130_000);
    assert.equal((await migrated.get('clarity-in-person')).amountMinor, 120_000);

    await migrated.edit(owner, 'clarity-online', { amountMinor: 111_100 });
    const again = await catalogue(records);
    assert.equal((await again.get('clarity-online')).amountMinor, 111_100);
    for (const legacy of ['clarity', 'self-discovery', 'progress']) assert.ok(await services.get(legacy), legacy + ' row kept');
  });

  test(`legacy ids quote the online offer and cannot be edited (${label})`, { skip: label === 'MongoDB' && !uri }, async t => {
    const value = await catalogue(await database(t, uri));
    assert.equal(offerOf('clarity'), 'clarity-online');
    assert.equal(offerOf('progress-in-person'), 'progress-in-person');
    assert.equal(offerOf('clarity-hybrid'), undefined);
    assert.deepEqual(await value.quote('clarity'), await value.quote('clarity-online'));
    assert.equal((await value.get('self-discovery')).id, 'self-discovery-online');
    await assert.rejects(value.edit(owner, 'clarity', { amountMinor: 1 }), { status: 422, code: 'LEGACY_SERVICE' });
    await assert.rejects(value.edit(owner, 'unknown', { amountMinor: 1 }), { status: 404 });
  });

  test(`an owner price edit on one offer changes only that offer's next quote (${label})`, { skip: label === 'MongoDB' && !uri }, async t => {
    const value = await catalogue(await database(t, uri));
    const before = await value.list();
    await value.edit(owner, 'progress-in-person', { amountMinor: 150_000 });
    assert.equal((await value.quote('progress-in-person')).amountMinor, 150_000);
    const after = await value.list();
    assert.deepEqual(after.filter(offer => offer.id !== 'progress-in-person'), before.filter(offer => offer.id !== 'progress-in-person'));
  });
}

/** Mounted RUHMAYA app with Booking, using the deployment example's schedule and policy and a fake calendar. */
const publicOrigin = 'https://offers.example.test';

async function offersApp(t: TestContext) {
  const password = 'offers test password';
  const passwordHash = await hashStaffPassword(password);
  const clientId = randomUUID();
  const synced: CalendarInput[] = [];
  const databaseName = 'ruhmaya_offers_app_' + randomUUID().replaceAll('-', '');
  const intakeForms = ['clarity', 'self-discovery', 'progress'].map(serviceId => ({
    serviceId, version: 'fixture', consent: 'Fixture consent',
    questions: [{ id: 'purpose', label: 'Purpose', type: 'text', maxLength: 50, required: true }],
  }));
  let booking!: Awaited<ReturnType<typeof createRuhmayaBookingFeature>>;
  const app = await createRuhmayaApp({
    env: {
      BRAINER_MODE: mongoUri ? 'production' : 'memory',
      RUHMAYA_ORIGIN: publicOrigin,
      MONGODB_URI: mongoUri, MONGODB_DATABASE: mongoUri ? databaseName : undefined,
      RUHMAYA_STAFF_ACCOUNTS: JSON.stringify([
        { id: 'owner', role: 'owner', username: 'owner', passwordHash },
        { id: 'instructor', role: 'instructor', username: 'instructor', passwordHash },
      ]),
      RUHMAYA_SUBMISSION_POLICY: JSON.stringify({
        intakeInbox: 'owner@example.com', enquiryInbox: 'owner@example.com',
        intakeRetention: { days: 10, ownerDeletion: true }, enquiryRetention: { days: 10, ownerDeletion: true }, intakeForms,
      }),
    },
    clients: {
      async authenticate(req) {
        if (req.get('x-fixture-client') === clientId) return { kind: 'client', id: clientId };
      },
      actions: ['booking:read', 'booking:change', 'history:read'],
    },
    async features(host) {
      booking = await createRuhmayaBookingFeature(host, {
        store: mongoUri ? undefined : memoryStore(), worker: { pollMs: 60_000 }, now: () => now,
        policy: bookingPolicy,
        clientEmail: async () => 'visitor@example.com',
        gateway: {
          async createCheckout({ attemptId }) { return { providerAttemptId: 'provider-' + attemptId, url: 'https://pay.example.com/' + attemptId }; },
          async verify(message: Webhook) {
            if (message.headers['x-fixture-signature'] === 'verified') return JSON.parse(message.body.toString('utf8'));
          },
          async inspect() { return undefined; },
        },
        calendar: {
          async busy() { return []; },
          async sync(input): Promise<CalendarResult> {
            synced.push(input);
            return input.online ? { meet: 'ready', joinUrl: 'https://meet.google.com/' + input.eventId } : { meet: 'not_requested' };
          },
          async cancel() {},
        },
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
        try { await client.db(databaseName).dropDatabase(); } finally { await client.close(); }
      }
    }
  });
  await new Promise<void>(resolve => server.once('listening', resolve));
  await app.services.access.registerClient(clientId);
  const origin = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
  const buyer = { 'x-fixture-client': clientId };

  function request(path: string, method = 'GET', payload?: unknown, headers?: HeadersInit) {
    return fetch(origin + path, {
      method, headers: { 'content-type': 'application/json', origin: publicOrigin, ...headers },
      body: payload === undefined ? undefined : JSON.stringify(payload),
    });
  }
  async function staff(username: string) {
    const response = await request('/api/staff/session', 'POST', { username, password });
    assert.equal(response.status, 200);
    return { cookie: response.headers.get('set-cookie')!.split(';')[0] };
  }
  const ownerSession = await staff('owner');
  assert.equal((await request('/api/owner/booking/schedule', 'PUT', businessSchedule, ownerSession)).status, 200);
  const { revision } = await (await request('/api/ruhmaya/staff/payment-settings', 'GET', undefined, ownerSession)).json() as { revision: number };
  assert.equal((await request('/api/ruhmaya/staff/payment-settings', 'PUT',
    { revision, inPersonAddress: 'Fixture studio, Pune' }, ownerSession)).status, 200);

  async function slots(offer: string, from: number, to = from + day) {
    const response = await request('/api/public/booking/availability/' + offer + '?from=' + encodeURIComponent(iso(from)) +
      '&to=' + encodeURIComponent(iso(to)));
    assert.equal(response.status, 200);
    const body = await response.json() as { zone: string; slots: { start: string | number }[] };
    return body.slots.map(slot => new Date(slot.start).toISOString());
  }

  /** Book and pay for an offer, then run the calendar worker. Returns the purchase id and its sessions. */
  async function bookAndPay(offer: string, starts: readonly number[]) {
    const programme = offerOf(offer)!.replace(/-(online|in-person)$/, '');
    const intake = await request('/api/public/intake', 'POST', {
      serviceId: programme, formVersion: 'fixture', consent: true, answers: { purpose: 'Fixture details' },
    });
    assert.equal(intake.status, 201);
    const { intakeId, receiptToken } = await intake.json();
    const created = await request('/api/client/booking/purchases', 'POST', {
      serviceId: offer, intakeId, intakeReceiptToken: receiptToken, requestKey: randomUUID(), starts: starts.map(iso),
    }, buyer);
    assert.equal(created.status, 201, await created.clone().text());
    const { purchaseId, sessions } = await created.json() as { purchaseId: string; sessions: { sessionId: string }[] };
    const quote = await (await request('/api/public/services/' + offer)).json() as { amountMinor: number; currency: string };
    const checkout = await request('/api/client/booking/purchases/' + purchaseId + '/checkout', 'POST',
      { amountMinor: quote.amountMinor, currency: quote.currency }, buyer);
    assert.equal(checkout.status, 200, await checkout.clone().text());
    const attempt = await checkout.json();
    const observation: PaymentObservation = {
      amountMinor: attempt.amountMinor, currency: attempt.currency, attemptId: attempt.attemptId, purchaseId,
      serviceId: attempt.serviceId, eventId: randomUUID(), providerAttemptId: 'provider-' + attempt.attemptId, status: 'successful',
    };
    const callback = await request('/api/callbacks/booking/payment', 'POST', observation, { 'x-fixture-signature': 'verified' });
    assert.equal(callback.status, 204, await callback.clone().text());
    // MongoDB confirms and syncs through the background workers; memory mode needs one explicit run.
    const until = Date.now() + 5000;
    while (!sessions.every(session => synced.some(input => input.sessionId === session.sessionId))) {
      if (Date.now() >= until) assert.fail('Sessions were not synced to the calendar: ' + purchaseId);
      await booking.booking.runDue();
      await booking.calendar.runDue();
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    return { purchaseId, sessions, amountMinor: attempt.amountMinor as number };
  }

  return { app, clientId, buyer, ownerSession, synced, request, staff, slots, bookAndPay };
}

test('staff without service:edit cannot change a price, and the owner cannot edit a legacy id', async t => {
  const { request, staff, ownerSession } = await offersApp(t);
  const instructor = await staff('instructor');
  assert.equal((await request('/api/owner/services/progress-in-person', 'PATCH', { amountMinor: 1 }, instructor)).status, 403);
  assert.equal((await request('/api/owner/services/clarity', 'PATCH', { amountMinor: 1 }, ownerSession)).status, 422);
  assert.equal((await request('/api/owner/services/progress-in-person', 'PATCH', { amountMinor: 150_000 }, ownerSession)).status, 200);
  assert.equal((await (await request('/api/public/services/progress-in-person')).json()).amountMinor, 150_000);
  assert.equal((await (await request('/api/public/services/clarity')).json()).id, 'clarity-online');
  assert.equal((await request('/api/public/services/clarity-hybrid')).status, 400);
});

test('slot list is Monday to Friday 12:00 to 16:00 IST, five a day, none at the weekend', async t => {
  const { slots } = await offersApp(t);
  const monday = Date.parse('2027-01-03T18:30:00Z'); // Monday 00:00 IST
  const expected = [0, 1, 2, 3, 4].map(hour => iso(noonIst + hour * 60 * minute));
  assert.deepEqual(await slots('clarity-online', monday), expected);
  assert.deepEqual(await slots('progress-in-person', monday), expected);
  assert.deepEqual(await slots('clarity-online', monday + 5 * day), []);
  assert.deepEqual(await slots('clarity-online', monday + 6 * day), []);
});

test('online offers book with a Meet request and in-person offers book without a conference', async t => {
  const { bookAndPay, synced } = await offersApp(t);
  await bookAndPay('clarity-online', [noonIst]);
  await bookAndPay('clarity-in-person', [noonIst + 60 * minute]);
  assert.deepEqual(synced.map(input => [input.start, input.online]), [[noonIst, true], [noonIst + 60 * minute, false]]);
});

test('self discovery holds four weekly 45-minute sessions for one price', async t => {
  const { bookAndPay, synced, request, buyer } = await offersApp(t);
  const weeks = [0, 1, 2, 3].map(week => noonIst + week * 7 * day);
  const { purchaseId, sessions, amountMinor } = await bookAndPay('self-discovery-in-person', weeks);
  assert.equal(amountMinor, 399_900);
  assert.equal(sessions.length, 4);
  assert.deepEqual(synced.map(input => [input.start, input.end - input.start, input.online]),
    weeks.map(start => [start, 45 * minute, false]));
  const result = await (await request('/api/client/booking/purchases/' + purchaseId, 'GET', undefined, buyer)).json();
  assert.equal(result.service.sessionCount, 4);
});

test('an online booking hides the same slot from the in-person offer', async t => {
  const { bookAndPay, slots } = await offersApp(t);
  await bookAndPay('progress-online', [noonIst]);
  const monday = Date.parse('2027-01-03T18:30:00Z');
  const remaining = [1, 2, 3, 4].map(hour => iso(noonIst + hour * 60 * minute));
  assert.deepEqual(await slots('progress-in-person', monday), remaining);
  assert.deepEqual(await slots('clarity-in-person', monday), remaining);
});

test('a purchase stored under the legacy id clarity still loads in the client and staff views', async t => {
  const { bookAndPay, request, buyer, clientId, ownerSession, synced } = await offersApp(t);
  const { purchaseId } = await bookAndPay('clarity', [noonIst]);
  assert.equal(synced[0].online, true);
  const client = await request('/api/client/booking/purchases/' + purchaseId, 'GET', undefined, buyer);
  assert.equal(client.status, 200);
  assert.equal((await client.json()).service.id, 'clarity');
  const staff = await request('/api/owner/booking/purchases/' + purchaseId, 'GET', undefined, ownerSession);
  assert.equal(staff.status, 200);
  for (const headers of [buyer, ownerSession]) {
    const history = await request((headers === buyer ? '/api/client' : '/api/owner') + '/clients/' + clientId + '/history', 'GET', undefined, headers);
    assert.equal(history.status, 200);
    assert.deepEqual((await history.json()).sessions.map((session: { serviceId: string }) => session.serviceId), ['clarity-online']);
  }
});
