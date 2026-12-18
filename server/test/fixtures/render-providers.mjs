import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';

const issuer = 'https://identity.example.test';
const meet = 'https://meet.google.com/abc-defg-hij';
const { publicKey, privateKey } = await generateKeyPair('RS256', { extractable: true });
const events = new Map();
const messages = new Map();

globalThis.fetch = async (input, options) => {
  const url = new URL(input);
  const headers = new Headers(options?.headers);
  if (url.origin === issuer) {
    if (url.pathname === '/.well-known/openid-configuration') {
      return Response.json({
        issuer, authorization_endpoint: issuer + '/authorize', token_endpoint: issuer + '/token',
        jwks_uri: issuer + '/jwks', id_token_signing_alg_values_supported: ['RS256'],
      });
    }
    if (url.pathname === '/jwks') return Response.json({ keys: [await exportJWK(publicKey)] });
    if (url.pathname === '/token') {
      const body = new URLSearchParams(options.body);
      const [nonce, challenge, verified] = body.get('code').split('.');
      assert.equal(createHash('sha256').update(body.get('code_verifier')).digest('base64url'), challenge);
      assert.equal(body.get('redirect_uri'), process.env.RUHMAYA_ORIGIN + '/api/callbacks/client-sign-in');
      const id_token = await new SignJWT({ nonce, email: 'client@example.test', email_verified: verified === 'yes' })
        .setProtectedHeader({ alg: 'RS256' }).setSubject('fixture-client').setIssuer(issuer)
        .setAudience(process.env.RUHMAYA_OIDC_CLIENT_ID).setIssuedAt().setExpirationTime('5m').sign(privateKey);
      return Response.json({ id_token, access_token: 'fixture', token_type: 'Bearer' });
    }
  }
  if (url.href === 'https://oauth2.googleapis.com/token') {
    assert.equal(options.body.get('refresh_token'), process.env.RUHMAYA_CALENDAR_REFRESH_TOKEN);
    return Response.json({ access_token: 'calendar-fixture', expires_in: 3600 });
  }
  if (url.origin === 'https://www.googleapis.com') {
    assert.equal(headers.get('authorization'), 'Bearer calendar-fixture');
    if (url.pathname === '/calendar/v3/freeBusy') {
      return Response.json({ calendars: { primary: { busy: [] } } });
    }
    const path = '/calendar/v3/calendars/primary/events';
    if (url.pathname === path && options.method === 'GET') {
      return Response.json({ accessRole: 'owner', timeZone: 'Asia/Kolkata', items: [...events.values()], nextSyncToken: 'fixture' });
    }
    if (url.pathname.startsWith(path + '/') && options.method === 'GET') {
      const event = events.get(url.pathname.slice(path.length + 1));
      return event ? Response.json(event) : new Response(null, { status: 404 });
    }
    if (url.pathname === path && options.method === 'POST') {
      const event = JSON.parse(options.body);
      assert(!events.has(event.id), 'Calendar attempted to insert a duplicate event');
      assert.equal(event.conferenceData.createRequest.conferenceSolutionKey.type, 'hangoutsMeet');
      const created = { ...event, etag: 'fixture-event', hangoutLink: meet };
      events.set(event.id, created);
      return Response.json(created);
    }
  }
  if (url.href === 'https://api.resend.com/emails') {
    assert.equal(headers.get('authorization'), 'Bearer ' + process.env.RUHMAYA_RESEND_API_KEY);
    const key = headers.get('idempotency-key');
    assert(key);
    const message = JSON.parse(options.body);
    assert.equal(message.from, process.env.RUHMAYA_MAIL_FROM);
    if (process.env.RUHMAYA_CALENDAR_CLIENT_ID && message.subject === 'Your RUHMAYA session is confirmed' && message.to.includes('client@example.test')) {
      assert(message.text.includes(meet));
    }
    if (messages.has(key)) assert.deepEqual(messages.get(key), message);
    messages.set(key, message);
    return Response.json({ id: 'fixture-' + createHash('sha256').update(key).digest('hex') });
  }
  throw new Error('Unmapped provider fixture request');
};
