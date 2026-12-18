import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import express from 'express';
import { createBrainerManagement } from '../src/brainer/embed.js';
import { createBrainer } from '../src/brainer/index.js';
import { createBrainerObjectStore } from '../src/brainer/object-store.js';

test('mounts management under a host route and shares its inference runtime with the host', async t => {
  const management = await createBrainerManagement({ env: { BRAINER_MODE: 'memory' } });
  t.after(() => management.close());
  const host = express();
  host.get('/healthz', (_req, res) => res.json({ service: 'host' }));
  host.use('/internal/brainer', management.app);
  const server = host.listen(0, '127.0.0.1');
  t.after(() => new Promise<void>(resolve => { server.close(() => resolve()); }));
  await new Promise<void>((resolve, reject) => server.once('listening', resolve).once('error', reject));
  const address = server.address();
  assert(address && typeof address === 'object');
  const root = 'http://127.0.0.1:' + address.port;
  const base = root + '/internal/brainer';

  const redirect = await fetch(base + '?from=host', { redirect: 'manual' });
  assert.equal(redirect.status, 308);
  assert.equal(redirect.headers.get('location'), '/internal/brainer/?from=host');
  assert.deepEqual(await (await fetch(root + '/healthz')).json(), { service: 'host' });
  assert.deepEqual(await (await fetch(base + '/healthz')).json(), { status: 'ok' });
  assert.equal((await fetch(root + '/api/requests')).status, 404);
  assert.equal((await fetch(base + '/api/session')).status, 404);
  const health = await (await fetch(base + '/api/health')).json();
  assert.equal(health.mode, 'local');
  assert.equal(health.demoApplicationKey, undefined);
  const configuration = await (await fetch(base + '/api/configuration')).json();
  assert.equal(configuration.value.applications, undefined);
  assert.equal(configuration.value.monthlyBudgetUsd, null);
  assert.equal(configuration.value.requestsPerMinute, 60);

  const saved = await fetch(base + '/api/configuration', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      expectedVersion: configuration._id,
      configuration: { ...configuration.value, monthlyBudgetUsd: 5 }
    })
  });
  assert.equal(saved.status, 200);
  const requestId = randomUUID();
  await management.brainer.text.low({
    requestId,
    input: { messages: [{ role: 'user', content: 'hello from the host' }] }
  });
  const response = await fetch(base + '/api/requests');
  assert.equal(response.status, 200);
  const { rows } = await response.json();
  assert.equal(rows[0].requestId, requestId);
  assert.equal(rows[0].status, 'success');

  const messages = [
    { role: 'user', content: 'Hello' }, { role: 'assistant', content: 'Hi' }, { role: 'user', content: 'Test a follow-up' }
  ];
  const chat = (history = messages) => fetch(base + '/api/test-chat', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ tier: 'medium', messages: history })
  });
  assert.equal((await chat(messages.slice(0, 2))).status, 400);
  const reply = await chat();
  assert.equal(reply.status, 200);
  const { requestId: chatId, text, model } = await reply.json();
  assert.equal(text, 'Test a follow-up');
  assert.equal(model, 'local/standard');
  const { rows: [loggedChat] } = await (await fetch(base + '/api/requests?query=' + chatId)).json();
  assert.equal(loggedChat.featureId, undefined);
  assert.equal(loggedChat.tier, 'medium');
});

test('requires the application MongoDB URI when the application database is set', async () => {
  await assert.rejects(createBrainer({
    MONGODB_DATABASE: 'application', BRAINER_MONGODB_URI: 'mongodb://legacy-brainer'
  }), /Set MONGODB_URI/);
});

test('namespaced R2 settings keep unrelated host credentials out of Brainer', async () => {
  await assert.rejects(createBrainer({
    BRAINER_R2_BUCKET: 'brainer', CLOUDFLARE_ACCOUNT_ID: 'host-account', R2_ACCESS_KEY_ID: 'host-key', R2_SECRET_ACCESS_KEY: 'host-secret'
  }), /Set all four R2 settings together/);
});

test('Brainer uses its r2store domain alongside an independent files domain', () => {
  const env = {
    R2_ACCOUNT_ID: 'a'.repeat(32),
    R2_BUCKET: 'host-files',
    R2_ACCESS_KEY_ID: 'host-key',
    R2_SECRET_ACCESS_KEY: 'host-secret'
  };
  assert.equal(createBrainerObjectStore(env), undefined);
  assert.throws(() => createBrainerObjectStore({ ...env, R2_BRAINER_BUCKET: 'brainer' }), /R2_BRAINER_ACCESS_KEY_ID/);
  const storage = createBrainerObjectStore({
    ...env,
    R2_BRAINER_BUCKET: 'brainer',
    R2_BRAINER_ACCESS_KEY_ID: 'brainer-key',
    R2_BRAINER_SECRET_ACCESS_KEY: 'brainer-secret'
  });
  assert.equal(typeof storage?.write, 'function');
});
