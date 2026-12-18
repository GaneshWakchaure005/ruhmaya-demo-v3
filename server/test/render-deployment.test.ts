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
  RUHMAYA_OIDC_ISSUER: 'https://identity.example.test',
  RUHMAYA_OIDC_CLIENT_ID: 'staging-identity',
  RUHMAYA_OIDC_CLIENT_SECRET: 'fixture',
  RUHMAYA_RESEND_API_KEY: 'fixture',
  RUHMAYA_MAIL_FROM: 'RUHMAYA <booking@example.test>',
  RUHMAYA_OWNER_EMAIL: 'owner@example.test',
};
const modulePath = 'server/dist/ruhmaya/staging/deployment.js';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jBFsAAAAASUVORK5CYII=', 'base64');

test('Render requires OIDC and Resend settings with Calendar disabled', async () => {
  const env = { ...providers, MONGODB_URI: 'mongodb://fixture/ruhmaya' };
  for (const setting of [
    'RUHMAYA_OIDC_ISSUER', 'RUHMAYA_OIDC_CLIENT_ID', 'RUHMAYA_OIDC_CLIENT_SECRET',
    'RUHMAYA_RESEND_API_KEY', 'RUHMAYA_MAIL_FROM',
  ]) {
    await assert.rejects(async () => configureRuhmaya({ ...env, [setting]: '' }), new RegExp(setting));
  }
  await assert.rejects(async () => configureRuhmaya({ ...env, BRAINER_MODE: 'memory' }), /MongoDB persistence/);
  const { booking, clients, features } = await configureRuhmaya(env);
  assert.equal(clients?.browser?.signInPath, '/api/public/client-sign-in');
  assert(features);
  assert(booking?.clientEmail);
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
    [{ RUHMAYA_OIDC_ISSUER: 'http://identity.example.test/private-fixture' }, 'Set RUHMAYA_OIDC_ISSUER to an HTTPS issuer URL'],
    [{ RUHMAYA_ORIGIN: 'https://staging.example.test/private-fixture' }, 'Set RUHMAYA_ORIGIN to the public HTTPS origin without a path'],
  ] as const) {
    await assert.rejects(loadRuhmayaDeployment({ ...env, ...overrides }), { message });
  }
});

test('compiled Render deployment signs in clients and confirms bookings by email without Calendar', {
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
  const access = await json(await request('/api/public/client-access'));
  assert.equal(access.signInPath, '/api/public/client-sign-in');
  assert.equal((await request('/api/client/session')).status, 401);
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

  const signIn = async (verified: boolean, returnTo: string) => {
    const begin = await request(access.signInPath + '?' + new URLSearchParams({ returnTo }));
    assert.equal(begin.status, 302);
    const authorization = new URL(begin.headers.get('location')!);
    assert.equal(authorization.origin, providers.RUHMAYA_OIDC_ISSUER);
    const params = authorization.searchParams;
    const query = new URLSearchParams({
      state: params.get('state')!,
      code: [params.get('nonce'), params.get('code_challenge'), verified ? 'yes' : 'no'].join('.'),
    });
    const callback = '/api/callbacks/client-sign-in?' + query;
    assert.equal((await request(callback)).status, 401);
    const headers = { cookie: cookie(begin) };
    const response = await request(callback, { headers });
    assert.equal((await request(callback, { headers })).status, 401);
    return response;
  };
  assert.equal((await signIn(false, '/book/clarity-online')).status, 401);
  const signedIn = await signIn(true, '/book/clarity-online?resume=fixture');
  assert.equal(signedIn.status, 302, await signedIn.text());
  assert.equal(signedIn.headers.get('location'), origin + '/book/clarity-online?resume=fixture');
  const clientCookie = cookie(signedIn, '__Host-ruhmaya-client');
  const readClient = (cookie: string) => request('/api/client/session', { headers: { cookie } });
  const client = await json(await readClient(clientCookie));
  const signedInAgain = await signIn(true, '//other.example.test');
  assert.equal(signedInAgain.headers.get('location'), '/services');
  assert.deepEqual(await json(await readClient(cookie(signedInAgain, '__Host-ruhmaya-client'))), client);
  assert.equal((await request(schedulePath, { headers: { cookie: clientCookie } })).status, 401);

  const settings = '/api/ruhmaya/staff/payment-settings';
  await json(await send(settings, 'PUT', { revision: 0, upiId: 'fixture@bank', payeeName: 'RUHMAYA fixture' }, owner));
  await json(await request(settings + '/qr', {
    method: 'PUT', headers: { Origin: origin, cookie: owner, 'Content-Type': 'image/png' }, body: png,
  }));
  const purchase = await json(await send('/api/client/booking/purchases', 'POST', {
    requestKey: randomUUID(), serviceId: 'clarity-online', starts: [start.toISOString()],
  }, clientCookie), 201);
  const purchasePath = '/api/client/booking/purchases/' + purchase.purchaseId;
  const attempt = await json(await send(purchasePath + '/manual-payment', 'POST', {}, clientCookie));
  const attemptPath = '/' + purchase.purchaseId + '/attempts/' + attempt.attemptId;
  await json(await request('/api/client/booking/purchases' + attemptPath + '/receipt', {
    method: 'POST', headers: { Origin: origin, cookie: clientCookie, 'Content-Type': 'image/png' }, body: png,
  }));
  const review = '/api/owner/booking/purchases' + attemptPath + '/review';
  const approved = await json(await send(review, 'POST', { decision: 'approve' }, owner));
  assert.deepEqual(await json(await send(review, 'POST', { decision: 'approve' }, owner)), approved);

  const email = db.collection('ruhmaya_booking_email');
  const query = { 'booking.purchaseId': purchase.purchaseId };
  const deadline = Date.now() + 12_000;
  let notices = await email.find(query).toArray();
  while (notices.filter(mail => mail.booking.kind === 'confirmation' && mail.status === 'accepted').length < 2 && Date.now() < deadline) {
    await delay(100);
    notices = await email.find(query).toArray();
  }
  const confirmations = notices.filter(mail => mail.booking.kind === 'confirmation');
  assert.deepEqual(confirmations.map(mail => mail.to).sort(), ['client@example.test', 'owner@example.test']);
  assert(confirmations.every(mail => mail.status === 'accepted' && !mail.text.includes('https://meet.google.com/')));
  assert.deepEqual(notices.filter(mail => mail.booking.kind === 'reminder').map(mail => mail.booking.reminderBeforeMinutes).sort((a, b) => b - a), [1440, 120, 60]);
  const logout = await send(access.signOutPath, 'POST', {}, clientCookie);
  assert.equal(logout.status, 204);
  assert.equal((await readClient(clientCookie)).status, 401);
});
