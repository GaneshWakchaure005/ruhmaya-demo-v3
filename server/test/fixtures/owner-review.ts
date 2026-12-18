import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import type { TestContext } from 'node:test';
import { MongoClient } from 'mongodb';
import { createRuhmayaApp } from '../../src/ruhmaya/app.js';
import type { Calendar } from '../../src/booking/contracts.js';
import { hashStaffPassword } from '../../src/ruhmaya/staff.js';
import { memoryStore, schedule, setup } from './booking.js';

export const png = Buffer.from('89504e470d0a1a0a', 'hex');
export const jpeg = Buffer.from('ffd8ff', 'hex');
export const staffSettings = '/api/ruhmaya/staff/payment-settings';
export const publicSettings = '/api/ruhmaya/payment-settings';
export const staffPurchases = '/api/booking/staff/purchases';
export const purchases = '/api/booking/purchases';

export async function openBookingApp(t: TestContext, mongoUri?: string, calendar?: Calendar) {
  const fixture = await setup();
  const clientId = randomUUID();
  const otherId = randomUUID();
  const password = 'test password for the owner review fixture';
  const passwordHash = await hashStaffPassword(password);
  const database = 'ruhmaya_owner_review_' + randomUUID().replaceAll('-', '');
  const app = await createRuhmayaApp({
    env: {
      BRAINER_MODE: mongoUri ? 'production' : 'memory', MONGODB_URI: mongoUri, MONGODB_DATABASE: database,
      RUHMAYA_ORIGIN: 'https://ruhmaya.example', RUHMAYA_OWNER_EMAIL: 'owner@example.com',
      RUHMAYA_STAFF_ACCOUNTS: JSON.stringify([
        { id: 'owner', role: 'owner', username: 'owner', passwordHash },
        { id: 'instructor', role: 'instructor', username: 'instructor', passwordHash },
      ]),
      RUHMAYA_SUBMISSION_POLICY: JSON.stringify({
        intakeInbox: 'owner@example.com', enquiryInbox: 'owner@example.com',
        intakeRetention: { days: 10, ownerDeletion: true }, enquiryRetention: { days: 10, ownerDeletion: true },
      }),
    },
    clients: {
      async authenticate(req) {
        const id = req.get('x-test-client');
        if (id === clientId || id === otherId) return { kind: 'client', id };
      },
      actions: ['booking:read', 'booking:change'],
    },
    booking: {
      calendar: calendar ?? fixture.dependencies.calendar, mail: fixture.dependencies.mail, now: fixture.dependencies.now,
      policy: { ...fixture.dependencies.policy, notices: undefined },
      clientEmail: async client => `${client.id}@example.com`,
      online: () => true, store: mongoUri ? undefined : memoryStore(), worker: { pollMs: 60_000 },
    },
  });
  const server = app.app.listen(0, '127.0.0.1');
  t.after(async () => {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    try {
      await app.close();
    } finally {
      if (mongoUri) {
        const client = await MongoClient.connect(mongoUri);
        try { await client.db(database).dropDatabase(); } finally { await client.close(); }
      }
    }
  });
  await once(server, 'listening');
  const address = server.address();
  assert(address && typeof address === 'object');
  const root = `http://127.0.0.1:${address.port}`;
  function request(path: string, method = 'GET', headers: HeadersInit = {}, json?: unknown) {
    return fetch(root + path, {
      method, headers: { 'content-type': 'application/json', ...headers },
      body: json === undefined ? undefined : JSON.stringify(json),
    });
  }
  function blob(path: string, method: string, bytes: Buffer, kind: string, headers: HeadersInit) {
    return fetch(root + path, { method, headers: { 'content-type': kind, ...headers }, body: bytes });
  }
  async function signIn(username: string) {
    const result = await request('/api/staff/session', 'POST', {}, { username, password });
    assert.equal(result.status, 200);
    return { cookie: result.headers.get('set-cookie')!.split(';')[0] };
  }
  const owner = await signIn('owner');
  const response = await request('/api/booking/staff/schedule', 'PUT', owner, schedule);
  assert.equal(response.status, 200, await response.text());

  async function configurePayments() {
    assert.equal((await request(staffSettings, 'PUT', owner, { revision: 0, upiId: 'ruhmaya@upi', payeeName: 'RUHMAYA' })).status, 200);
    assert.equal((await blob(staffSettings + '/qr', 'PUT', png, 'image/png', owner)).status, 200);
  }
  return {
    owner, request, blob, signIn, configurePayments, app, ...fixture,
    client: { 'x-test-client': clientId }, other: { 'x-test-client': otherId },
  };
}
