import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { createRuhmayaApp } from '../src/ruhmaya/app.js';
import { loadRuhmayaDeployment } from '../src/ruhmaya/deployment.js';
import { hashStaffPassword } from '../src/ruhmaya/staff.js';

const serverFile = (path: string) => fileURLToPath(new URL(path, import.meta.url));
const mongoUri = process.env.RUHMAYA_TEST_MONGODB_URI;
const publicOrigin = 'https://staging.example.test';
const deploymentModule = serverFile('./fixtures/ruhmaya-deployment.mjs');
const serverArgs = ['--import', serverFile('../register-tsx.mjs'), serverFile('../src/index.ts')];

test('deployment configuration loading fails when an explicitly configured module cannot be loaded', async () => {
  const env = {};
  assert.deepEqual(await loadRuhmayaDeployment(env), { env });
  await assert.rejects(loadRuhmayaDeployment({
    RUHMAYA_DEPLOYMENT_MODULE: serverFile('./fixtures/' + randomUUID() + '.mjs')
  }), /Could not load RUHMAYA_DEPLOYMENT_MODULE/);
});

test('production startup requires RUHMAYA_ORIGIN and MONGODB_URI before connecting', async () => {
  const env = { BRAINER_MODE: 'production' };
  await assert.rejects(
    createRuhmayaApp({ env: { ...env, MONGODB_URI: 'invalid-fixture-uri' } }),
    { message: 'Set RUHMAYA_ORIGIN to the public application origin' }
  );
  await assert.rejects(
    createRuhmayaApp({ env: { ...env, RUHMAYA_ORIGIN: publicOrigin, MONGODB_URI: ' ' } }),
    { message: 'Set MONGODB_URI for the application database' }
  );
  await assert.rejects(
    createRuhmayaApp({ env: { ...env, RUHMAYA_ORIGIN: 'file:///tmp', MONGODB_URI: 'invalid-fixture-uri' } }),
    { message: 'Set RUHMAYA_ORIGIN to a valid HTTP or HTTPS origin' }
  );
});

test('the entry point checks production settings before loading the deployment module', async () => {
  await assert.rejects(promisify(execFile)(process.execPath, serverArgs, {
    env: {
      PATH: process.env.PATH, BRAINER_MODE: 'production', BRAINER_LOG_LEVEL: 'info',
      RUHMAYA_DEPLOYMENT_MODULE: serverFile('./fixtures/' + randomUUID() + '.mjs'),
    },
  }), (error: Error & { stdout?: string; code?: number }) => {
    assert.equal(error.code, 1);
    const log = JSON.parse(error.stdout ?? '');
    assert.equal(log.event, 'ruhmaya_start_failed');
    assert.equal(log.reason, 'Set RUHMAYA_ORIGIN to the public application origin');
    return true;
  });
});

test('production startup requires a mail provider when booking notices are configured', async () => {
  const options = await loadRuhmayaDeployment({
    BRAINER_MODE: 'production', RUHMAYA_ORIGIN: publicOrigin, MONGODB_URI: 'invalid-fixture-uri',
    RUHMAYA_DEPLOYMENT_MODULE: deploymentModule
  });
  assert(options.booking?.mail && options.booking.policy.notices);
  delete options.booking.mail;
  await assert.rejects(createRuhmayaApp(options), { message: 'Configure a mail provider for RUHMAYA booking notices' });
});

test('server entry point loads Booking and Aladin from deployment configuration', { skip: !mongoUri, timeout: 20_000 }, async t => {
  const password = 'deployment smoke fixture password';
  const passwordHash = await hashStaffPassword(password);
  const answer = 'Use the contact page.';
  const server = spawn(process.execPath, serverArgs, {
    env: {
      PATH: process.env.PATH,
      BRAINER_MODE: 'production', BRAINER_HOST: '127.0.0.1', BRAINER_PORT: '0', BRAINER_LOG_LEVEL: 'info',
      MONGODB_URI: mongoUri, MONGODB_DATABASE: 'ruhmaya_deployment_verify_' + randomUUID().replaceAll('-', ''),
      RUHMAYA_DEPLOYMENT_MODULE: deploymentModule, RUHMAYA_ORIGIN: publicOrigin,
      RUHMAYA_DEPLOYMENT_TEST_ANSWER: answer,
      RUHMAYA_STAFF_ACCOUNTS: JSON.stringify([{ id: 'owner', role: 'owner', username: 'owner', passwordHash }])
    },
    stdio: ['ignore', 'pipe', 'inherit']
  });
  const exited = once(server, 'exit');
  t.after(async () => {
    server.kill('SIGTERM');
    await exited;
  });
  let origin: string | undefined;
  const ownerEmailWarnings = [];
  for await (const line of createInterface({ input: server.stdout })) {
    const log = JSON.parse(line);
    if (log.event === 'ruhmaya_owner_email_missing') ownerEmailWarnings.push(log.reason);
    if (log.event === 'ruhmaya_listening') {
      origin = 'http://127.0.0.1:' + log.port;
      break;
    }
    assert.notEqual(log.event, 'ruhmaya_start_failed', log.reason);
  }
  assert(origin, 'The server did not listen.');
  assert.deepEqual(ownerEmailWarnings, ['Set RUHMAYA_OWNER_EMAIL to receive owner booking notices']);

  const health = await fetch(origin + '/healthz');
  assert.deepEqual(await health.json(), { status: 'ok' });
  assert.equal((await fetch(origin + '/api/owner/booking/schedule')).status, 401);
  const session = await fetch(origin + '/api/staff/session', {
    method: 'POST', headers: { Origin: publicOrigin, 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'owner', password })
  });
  assert.equal(session.status, 200);
  const cookie = session.headers.getSetCookie()[0]?.split(';', 1)[0];
  assert(cookie);
  const schedule = await fetch(origin + '/api/owner/booking/schedule', {
    method: 'PUT', headers: { Origin: publicOrigin, cookie, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      zone: 'Asia/Kolkata', stepMinutes: 15, noticeMinutes: 0, horizonDays: 30,
      hours: [{ weekday: 1, startMinute: 480, endMinute: 1080 }]
    })
  });
  assert.equal(schedule.status, 200);
  const start = '2027-01-04T04:30:00.000Z';
  const slots = await fetch(origin + '/api/public/booking/availability/clarity?' + new URLSearchParams({
    from: start, to: '2027-01-04T05:30:00.000Z'
  }));
  assert.equal(slots.status, 200);
  assert((await slots.json()).slots.some((slot: { start: string }) => slot.start === start));
  const visitor = await fetch(origin + '/api/public/aladin/visitor', {
    method: 'POST', headers: { Origin: publicOrigin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ question: 'How should I get in touch?' })
  });
  assert.equal(visitor.status, 200);
  assert.deepEqual(await visitor.json(), { status: 'answer', answer });
  assert.equal((await fetch(origin + '/api/client/clients/' + randomUUID() + '/history')).status, 404);
  assert.equal((await fetch(origin + '/api/public/intake/clarity')).status, 503);

  server.kill('SIGTERM');
  assert.deepEqual(await exited, [0, null]);
});
