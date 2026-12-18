// Run after building the RUHMAYA client. Google endpoints are simulated, including JWKS.
import assert from 'node:assert/strict';
import { randomUUID, createHash } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { generateKeyPair, exportJWK, SignJWT } from 'jose';
import { chromium } from 'playwright';
import { createRuhmayaApp } from '../../../server/src/ruhmaya/app.ts';
import { hashStaffPassword } from '../../../server/src/ruhmaya/staff.ts';
import { disposableMongo } from './recording-database.mjs';

test('participants link from their own application screens and keep verified status after restart', async t => {
  const mongo = await disposableMongo();
  t.after(() => mongo.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const server = createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const origin = 'http://127.0.0.1:' + server.address().port;
  const clientId = randomUUID(), password = 'fixture password';
  const env = {
    BRAINER_MODE: 'memory', RUHMAYA_ORIGIN: origin, MONGODB_URI: mongo.uri, MONGODB_DATABASE: 'link_browser_test',
    RUHMAYA_GOOGLE_LINK_CLIENT_ID: 'participant-app', RUHMAYA_GOOGLE_LINK_CLIENT_SECRET: 'fixture-secret',
    RUHMAYA_STAFF_ACCOUNTS: JSON.stringify([{ id: 'teacher', username: 'teacher', role: 'instructor',
      passwordHash: await hashStaffPassword(password) }])
  };
  const clients = {
    browser: { signInPath: '/client/sign-in' }, actions: ['history:read'],
    async authenticate(req) {
      if (req.headers.cookie?.split(';').some(pair => pair.trim() === 'fixture_client=signed-in')) {
        return { kind: 'client', id: clientId };
      }
    }
  };
  const grants = new Map();
  const keys = await generateKeyPair('RS256');
  const jwk = { ...await exportJWK(keys.publicKey), kid: 'test-key', alg: 'RS256' };
  t.mock.method(globalThis, 'fetch', async (input, options) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.href === 'https://www.googleapis.com/oauth2/v3/certs') return Response.json({ keys: [jwk] });
    if (url.href === 'https://oauth2.googleapis.com/token') {
      const grant = grants.get(options.body.get('code'));
      assert.ok(grant);
      assert.equal(options.body.get('redirect_uri'), grant.redirect);
      assert.equal(createHash('sha256').update(options.body.get('code_verifier')).digest('base64url'), grant.challenge);
      const token = await new SignJWT({ nonce: grant.nonce }).setProtectedHeader({ alg: 'RS256', kid: jwk.kid })
        .setIssuer('https://accounts.google.com').setAudience(env.RUHMAYA_GOOGLE_LINK_CLIENT_ID)
        .setSubject(grant.subject).setIssuedAt().setExpirationTime('5m').sign(keys.privateKey);
      return Response.json({ token_type: 'Bearer', access_token: grant.subject, id_token: token });
    }
    assert.equal(url.origin + url.pathname, 'https://people.googleapis.com/v1/people/me');
    const subject = new Headers(options.headers).get('authorization').split(' ')[1];
    return Response.json({ resourceName: 'people/' + subject, metadata: { sources: [{ type: 'PROFILE', id: subject }] } });
  });
  let app = await createRuhmayaApp({ env, clients });
  server.on('request', (req, res) => app.app(req, res));
  t.after(() => app.close());

  for (const [screen, subject] of [['/client/history', '123'], ['/staff', '456']]) {
    const context = await browser.newContext();
    try {
      if (screen === '/staff') {
        const login = await context.request.post(origin + '/api/staff/session', { data: { username: 'teacher', password } });
        assert.equal(login.status(), 200);
      } else await context.addCookies([{ url: origin, name: 'fixture_client', value: 'signed-in', sameSite: 'Strict' }]);
      const page = await context.newPage();
      await page.route('https://accounts.google.com/**', async route => {
        const query = new URL(route.request().url()).searchParams;
        const callback = new URL(query.get('redirect_uri'));
        assert.equal(callback.origin, origin);
        const code = randomUUID();
        grants.set(code, { subject, redirect: callback.href, nonce: query.get('nonce'), challenge: query.get('code_challenge') });
        callback.search = new URLSearchParams({ code, state: query.get('state') });
        await route.fulfill({ contentType: 'text/html', body: '<a href="' + callback.href.replaceAll('&', '&amp;') + '">Continue to RUHMAYA</a>' });
      });
      await page.goto(origin + screen);
      await page.getByRole('button', { name: 'Link Google Account' }).click();
      await page.getByRole('link', { name: 'Continue to RUHMAYA' }).click();
      try {
        await page.getByText('Google account linked and verified.').waitFor({ timeout: 8000 });
      } catch {
        const location = new URL(page.url());
        assert.fail('Link did not complete on ' + screen + ' at ' + location.origin + location.pathname +
          ' with outcome ' + location.searchParams.get('googleLink'));
      }
      assert.equal(page.url(), origin + screen);
      assert.equal(await page.getByRole('button', { name: 'Link Google Account' }).count(), 0);
    } finally { await context.close(); }
  }
  await app.close();
  app = await createRuhmayaApp({ env, clients });
  const context = await browser.newContext();
  try {
    await context.addCookies([{ url: origin, name: 'fixture_client', value: 'signed-in', sameSite: 'Strict' }]);
    const page = await context.newPage();
    await page.goto(origin + '/client/history');
    await page.getByText('Google account linked and verified.').waitFor();
  } finally { await context.close(); }
  const rows = await mongo.client.db(env.MONGODB_DATABASE).collection('ruhmaya_google_identities').find().toArray();
  assert.deepEqual(rows.map(row => [row.role, row.googleUserId]).sort(), [['client', 'users/123'], ['instructor', 'users/456']]);
});
