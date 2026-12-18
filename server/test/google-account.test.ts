import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { test } from 'node:test';
import { generateKeyPair, SignJWT } from 'jose';
import { disposableMongo } from '../../client/test/e2e/recording-database.mjs';
import { authorizationUrl, googleIdentityVerifier, loadLinkConfig } from '../src/google-account/provider.js';
import { googleAccountFeature } from '../src/google-account/routes.js';
import { createRuhmayaApp } from '../src/ruhmaya/app.js';
import { hashStaffPassword } from '../src/ruhmaya/staff.js';

const config = { origin: 'https://ruhmaya.example', clientId: 'participant-app', clientSecret: 'fixture' };

test('linking is optional, has its own OAuth credentials and requires a fixed secure origin', () => {
  assert.equal(loadLinkConfig({ RUHMAYA_MEET_CLIENT_ID: 'organizer' }), undefined);
  const env = { RUHMAYA_GOOGLE_LINK_CLIENT_ID: config.clientId, RUHMAYA_GOOGLE_LINK_CLIENT_SECRET: config.clientSecret, RUHMAYA_ORIGIN: config.origin };
  assert.deepEqual(loadLinkConfig(env), config);
  for (const origin of ['http://remote.example', 'https://localhost/bad', 'https://bad@localhost', '']) {
    assert.throws(() => loadLinkConfig({ ...env, RUHMAYA_ORIGIN: origin }));
  }
  assert.throws(() => loadLinkConfig({ ...env, RUHMAYA_MEET_CLIENT_ID: config.clientId }));
  assert.throws(() => loadLinkConfig({ ...env, RUHMAYA_GOOGLE_LINK_CLIENT_SECRET: '' }));
  assert.throws(() => loadLinkConfig({ ...env, NODE_ENV: 'production', RUHMAYA_ORIGIN: 'http://localhost:5173' }));
  assert.equal(loadLinkConfig({ ...env, RUHMAYA_ORIGIN: 'http://localhost:5173' })?.origin, 'http://localhost:5173');
});

test('signed Google ID token and authenticated People profile must identify the same account', async t => {
  const keys = await generateKeyPair('RS256');
  const wrongKeys = await generateKeyPair('RS256');
  const base = { iss: 'https://accounts.google.com', aud: config.clientId, nonce: 'expected', sub: '123456' };
  for (const [name, changes] of Object.entries({
    verified: {}, nonce: { nonce: 'wrong' }, issuer: { iss: 'elsewhere' }, audience: { aud: 'other' }, presenter: { azp: 'other' },
    expired: { exp: 1 }, signature: {}, profile: {}, source: {}, denied: {}
  })) await t.test(name, async () => {
    const jwt = await new SignJWT({ ...base, iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 300, ...changes })
      .setProtectedHeader({ alg: 'RS256' }).sign(name === 'signature' ? wrongKeys.privateKey : keys.privateKey);
    const verify = googleIdentityVerifier(config, async (input, options) => {
      if (input === 'https://oauth2.googleapis.com/token') {
        assert.deepEqual(Object.fromEntries(options!.body as URLSearchParams), {
          grant_type: 'authorization_code', client_id: config.clientId, client_secret: config.clientSecret, code: 'fixture-code',
          redirect_uri: config.origin + '/api/callbacks/google-account/client', code_verifier: 'fixture-verifier'
        });
        return Response.json({ token_type: 'Bearer', access_token: 'fixture-token', id_token: jwt });
      }
      assert.equal(String(input), 'https://people.googleapis.com/v1/people/me?personFields=metadata&sources=READ_SOURCE_TYPE_PROFILE');
      assert.equal(new Headers(options!.headers).get('Authorization'), 'Bearer fixture-token');
      if (name === 'denied') return new Response(null, { status: 403 });
      return Response.json({ resourceName: name === 'profile' ? 'people/999' : 'people/123456',
        metadata: { sources: [{ type: name === 'source' ? 'CONTACT' : 'PROFILE', id: '123456' }] } });
    }, async () => keys.publicKey);
    if (name === 'verified') assert.equal(await verify('client', 'fixture-code', 'fixture-verifier', 'expected'), 'users/123456');
    else await assert.rejects(verify('client', 'fixture-code', 'fixture-verifier', 'expected'));
  });
});

test('authenticated linking with disposable MongoDB', { skip: !process.env.RUHMAYA_TEST_MONGOD }, async t => {
  const mongo = await disposableMongo();
  t.after(() => mongo.close());
  const db = mongo.client.db('link_test');
  const clientId = randomUUID(), otherClient = randomUUID();
  const password = 'fixture password', passwordHash = await hashStaffPassword(password);
  let exchanges = 0;
  const app = await createRuhmayaApp({
    env: { BRAINER_MODE: 'memory', RUHMAYA_ORIGIN: config.origin, RUHMAYA_STAFF_ACCOUNTS: JSON.stringify(
      ['owner', 'instructor'].map(role => ({ id: role, username: role, role, passwordHash }))) },
    clients: { actions: [], async authenticate(req) {
      const id = req.get('x-test-client');
      return id === clientId || id === otherClient ? { kind: 'client', id } : undefined;
    } },
    features: async host => [await googleAccountFeature(host, db, config, async (_role, code) => {
      exchanges++;
      if (code === 'failure') throw Error('fixture refusal');
      return 'users/' + code;
    })]
  });
  t.after(() => app.close());
  const server = app.app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise<void>(done => server.close(() => done())));
  const request = (path: string, headers: Record<string, string>, method = 'GET', body?: string) =>
    fetch('http://127.0.0.1:' + (server.address() as { port: number }).port + path, {
      method, headers: { origin: config.origin, ...headers }, redirect: 'manual', body
    });
  const cookie = (response: Response) => response.headers.get('set-cookie')!.split(';')[0];
  const client = { 'x-test-client': clientId };
  const other = { 'x-test-client': otherClient };
  const staff = async (username: string) => ({ cookie: cookie(await request('/api/staff/session', {
    'content-type': 'application/json'
  }, 'POST', JSON.stringify({ username, password }))) });
  const instructor = await staff('instructor');
  const owner = await staff('owner');
  const c = '/api/client/google-account', i = '/api/owner/google-account';
  const start = async (path: string, headers: Record<string, string>) => {
    const response = await request(path + '/start', headers, 'POST');
    assert.equal(response.status, 200);
    assert.match(response.headers.get('set-cookie')!, /HttpOnly/);
    assert.match(response.headers.get('set-cookie')!, /Secure/);
    const { url } = await response.json();
    const query = new URL(url).searchParams;
    const verifier = cookie(response).split('=')[1];
    const pkce = createHash('sha256').update(verifier).digest('base64url');
    const audience = path === c ? 'client' : 'owner';
    assert.equal(url, authorizationUrl(config, audience, query.get('state')!, query.get('nonce')!, pkce));
    assert.equal(query.get('scope'), 'openid profile');
    const combined = [headers.cookie, cookie(response)].filter(Boolean).join('; ');
    return { headers: { ...headers, cookie: combined }, path: path + '/complete', state: query.get('state')! };
  };
  function complete(attempt: Awaited<ReturnType<typeof start>>, field: string, headers: Record<string, string> = attempt.headers) {
    const body = new URLSearchParams(field);
    body.set('state', attempt.state);
    return request(attempt.path, { ...headers, 'content-type': 'application/x-www-form-urlencoded' }, 'POST', body.toString());
  }
  await t.test('only direct participants can start a same-origin flow', async () => {
    assert.equal((await request(c, {})).status, 401);
    assert.equal((await request(i, owner)).status, 403);
    assert.equal((await request(c + '/start', { ...client, origin: 'https://elsewhere.example' }, 'POST')).status, 403);
  });
  await t.test('state is expiring, bound to actor and browser, single-use, and replaceable', async () => {
    const first = await start(c, client);
    const second = await start(c, client);
    assert.match((await complete(first, 'code=1')).headers.get('location')!, /expired/);
    for (const headers of [client, { ...second.headers, ...other }]) {
      assert.match((await complete(second, 'code=1', headers)).headers.get('location')!, /expired/);
    }
    assert.match((await complete(second, 'error=access_denied')).headers.get('location')!, /cancelled/);
    assert.match((await complete(second, 'code=1')).headers.get('location')!, /expired/);
    const third = await start(c, client);
    await db.collection('ruhmaya_google_link_attempts').updateOne({}, { $set: { expiresAt: new Date(0) } });
    assert.match((await complete(third, 'code=1')).headers.get('location')!, /expired/);
    assert.equal(exchanges, 0);
    const denied = await start(c, client);
    assert.match((await complete(denied, 'code=failure')).headers.get('location')!, /unverified/);
    assert.equal(await db.collection('ruhmaya_google_identities').countDocuments(), 0);
  });
  await t.test('concurrent callbacks redeem once, persist only mapping data and prevent replacement', async () => {
    const attempt = await start(c, client);
    const responses = await Promise.all([1, 2].map(() => complete(attempt, 'code=123')));
    assert.deepEqual(responses.map(r => r.headers.get('location')).sort(), ['/client/history', '/client/history?googleLink=expired']);
    assert.equal(exchanges, 2); // One failed exchange above and one successful redemption.
    const stored = await db.collection('ruhmaya_google_identities').findOne({ principalId: clientId });
    assert.deepEqual(Object.keys(stored!).sort(), ['_id', 'googleUserId', 'principalId', 'role', 'verifiedAt', 'version']);
    assert.equal(stored!.googleUserId, 'users/123');
    assert.equal((await (await request(c, client)).json()).linked, true);
    assert.equal((await request(c + '/start', client, 'POST')).status, 409);
  });
  await t.test('global uniqueness includes instructors, who can link a distinct identity', async () => {
    const duplicate = await start(i, instructor);
    assert.equal((await complete(duplicate, 'code=123')).headers.get('location'), '/staff?googleLink=conflict');
    const fresh = await start(i, instructor);
    assert.equal((await complete(fresh, 'code=456')).headers.get('location'), '/staff');
    assert.equal((await (await request(i, instructor)).json()).linked, true);
    assert.equal(await db.collection('ruhmaya_google_identities').countDocuments(), 2);
  });
});
