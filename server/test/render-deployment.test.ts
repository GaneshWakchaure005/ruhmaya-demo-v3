import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { MongoClient } from 'mongodb';
import { loadRuhmayaDeployment } from '../src/ruhmaya/deployment.js';
import { hashStaffPassword } from '../src/ruhmaya/staff.js';
import { configureRuhmaya } from '../src/ruhmaya/staging/deployment.js';

const mongoUri = process.env.RUHMAYA_TEST_MONGODB_URI;
const origin = 'https://staging.example.test';
const providers = {
  RUHMAYA_ORIGIN: origin,
  RUHMAYA_RESEND_API_KEY: 'fixture',
  RUHMAYA_MAIL_FROM: 'RUHMAYA <booking@example.test>',
  RUHMAYA_OWNER_EMAIL: 'owner@example.test',
};
const modulePath = 'server/dist/ruhmaya/staging/deployment.js';

test('Render email rollout requires Resend and disables Calendar and client sign-in', async () => {
  const env = { ...providers, MONGODB_URI: 'mongodb://fixture/ruhmaya' };
  for (const setting of ['RUHMAYA_RESEND_API_KEY', 'RUHMAYA_MAIL_FROM']) {
    await assert.rejects(async () => configureRuhmaya({ ...env, [setting]: '' }), new RegExp(setting));
  }
  await assert.rejects(async () => configureRuhmaya({ ...env, BRAINER_MODE: 'memory' }), /MongoDB persistence/);
  const { booking, clients } = await configureRuhmaya(env);
  assert.equal(clients, undefined);
  assert.equal(booking?.calendar?.syncEnabled, false);
  assert.deepEqual(booking?.policy.reminderBeforeMinutes, [1440, 120, 60]);
  assert(booking?.mail);
  await assert.rejects(booking.mail.send({
    id: 'expired-fixture', to: 'client@example.test', subject: 'Fixture', text: 'Fixture',
  }, AbortSignal.timeout(100), Date.now() - 24 * 60 * 60 * 1000), /outside the provider idempotency window/);
});

test('Render loader reports invalid settings without including their values', async () => {
  const env = {
    ...providers,
    MONGODB_URI: 'mongodb://fixture/ruhmaya',
    RUHMAYA_DEPLOYMENT_MODULE: fileURLToPath(new URL('../src/ruhmaya/staging/deployment.ts', import.meta.url)),
  };
  for (const [overrides, message] of [
    [{ RUHMAYA_RESEND_API_KEY: '' }, 'Set RUHMAYA_RESEND_API_KEY'],
    [{ RUHMAYA_ORIGIN: 'https://staging.example.test/private-fixture' }, 'Set RUHMAYA_ORIGIN to the public HTTPS origin without a path'],
  ] as const) {
    await assert.rejects(loadRuhmayaDeployment({ ...env, ...overrides }), { message });
  }
});

test('compiled Render deployment serves Booking and dispatches existing mail without OIDC or Calendar', {
  skip: !mongoUri || process.env.RUHMAYA_TEST_RENDER_BUILD !== '1', timeout: 40_000,
}, async t => {
  const password = 'staging owner fixture';
  const database = 'ruhmaya_render_verify_' + randomUUID().replaceAll('-', '');
  const mongo = await MongoClient.connect(mongoUri!);
  const db = mongo.db(database);
  const server = spawn(process.execPath, [
    '--import', fileURLToPath(new URL('./fixtures/render-providers.mjs', import.meta.url)),
    'server/dist/index.js',
  ], {
    cwd: fileURLToPath(new URL('../../', import.meta.url)),
    env: {
      PATH: process.env.PATH, NODE_ENV: 'production', BRAINER_MODE: 'production', BRAINER_LOG_LEVEL: 'info',
      BRAINER_HOST: '127.0.0.1', PORT: '0', RUHMAYA_DEPLOYMENT_MODULE: modulePath,
      MONGODB_URI: mongoUri, MONGODB_DATABASE: database, ...providers,
      RUHMAYA_STAFF_ACCOUNTS: JSON.stringify([{
        id: 'owner', role: 'owner', username: 'owner', passwordHash: await hashStaffPassword(password),
      }]),
    },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  const exited = once(server, 'exit');
  t.after(async () => {
    server.kill('SIGTERM');
    await exited;
    try { await db.dropDatabase(); } finally { await mongo.close(); }
  });
  let loopback: string | undefined;
  for await (const line of createInterface({ input: server.stdout })) {
    const log = JSON.parse(line);
    assert.notEqual(log.event, 'ruhmaya_start_failed', log.reason);
    if (log.event === 'ruhmaya_listening') {
      loopback = 'http://127.0.0.1:' + log.port;
      break;
    }
  }
  assert(loopback, 'The built server did not listen.');
  const request = (path: string, init?: RequestInit) => fetch(loopback + path, { ...init, redirect: 'manual' });
  const cookie = (response: Response, name?: string) => {
    const value = response.headers.getSetCookie().find(header => !name || header.startsWith(name + '='));
    assert(value);
    assert.match(value, /; Secure/);
    return value.split(';', 1)[0];
  };
  const json = async (response: Response, status = 200) => {
    const body = await response.json();
    assert.equal(response.status, status, JSON.stringify(body));
    return body;
  };
  const send = (path: string, method: string, body: object, cookie?: string) => request(path, {
    method, headers: { Origin: origin, 'Content-Type': 'application/json', ...(cookie ? { cookie } : {}) },
    body: JSON.stringify(body),
  });
  assert.deepEqual(await json(await request('/healthz')), { status: 'ok' });
  assert.equal(await json(await request('/api/public/client-access')), null);
  assert.equal((await request('/api/client/session')).status, 404);
  const schedulePath = '/api/owner/booking/schedule';
  assert.equal((await request(schedulePath)).status, 401);
  const login = await send('/api/staff/session', 'POST', { username: 'owner', password });
  assert.equal(login.status, 200);
  const owner = cookie(login);
  const start = new Date(Date.now() + 3 * 24 * 60 * 60 * 1000);
  start.setUTCHours(6, 30, 0, 0);
  const range = new URLSearchParams({ from: start.toISOString(), to: new Date(+start + 60 * 60 * 1000).toISOString() });
  const availability = '/api/public/booking/availability/clarity-online?' + range;
  assert.equal((await json(await request(availability), 503)).error.code, 'booking_schedule_unconfigured');
  await json(await send(schedulePath, 'PUT', {
    zone: 'Asia/Kolkata', stepMinutes: 60, noticeMinutes: 30, horizonDays: 45,
    hours: [{ weekday: start.getUTCDay(), startMinute: 720, endMinute: 1020 }],
  }, owner));
  assert.equal((await request(schedulePath, { headers: { cookie: owner } })).status, 200);
  assert((await json(await request(availability))).slots.some((slot: { start: string }) => slot.start === start.toISOString()));

  const sessionId = randomUUID();
  await db.collection<{ _id: string; status: string; revision: number; start: number }>('ruhmaya_booking_sessions').insertOne({
    _id: sessionId, status: 'confirmed', revision: 1, start: +start,
  });
  const now = Date.now();
  const confirmation = {
    _id: randomUUID(), source: { type: 'booking', id: sessionId }, status: 'queued',
    to: 'staging-mail@example.test', subject: 'Your RUHMAYA session is confirmed', text: 'Fixture booking confirmation',
    createdAt: now, dueAt: now, attempts: [],
    booking: { purchaseId: randomUUID(), sessionId, revision: 1, kind: 'confirmation' },
  };
  const email = db.collection<typeof confirmation & { providerMessageId?: string }>('ruhmaya_booking_email');
  await email.insertOne(confirmation);
  const deadline = now + 12_000;
  let sent = await email.findOne({ _id: confirmation._id });
  while (sent?.status !== 'accepted' && Date.now() < deadline) {
    await delay(100);
    sent = await email.findOne({ _id: confirmation._id });
  }
  assert.equal(sent?.status, 'accepted');
  assert.equal(sent.attempts.length, 1);
  assert.match(sent.providerMessageId, /^fixture-/);
});
