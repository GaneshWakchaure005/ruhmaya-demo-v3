import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { BookingError } from '../src/booking/contracts.js';
import { loadMeetConfig } from '../src/meet/config.js';
import { createGoogleMeet } from '../src/meet/google-meet.js';
import { meetingPresence } from '../src/meet/presence.js';
import { createMeetPresenceFeature } from '../src/meet/routes.js';
import { createRuhmayaApp } from '../src/ruhmaya/app.js';
import { hashStaffPassword } from '../src/ruhmaya/staff.js';

const credentials = { clientId: 'fixture-app', clientSecret: 'fixture-secret', refreshToken: 'fixture-refresh' };
const link = 'https://meet.google.com/aaa-bbbb-ccc';
const expected = { client: 'users/101', instructor: 'users/202' };
const conference = 'conferenceRecords/current';
const participantPath = '/v2/' + conference + '/participants';
const time = (seconds: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, seconds)).toISOString();
const activeSpace = { name: 'spaces/fixture', activeConference: { conferenceRecord: conference } };
const credentialsEnv = {
  RUHMAYA_MEET_CLIENT_ID: credentials.clientId,
  RUHMAYA_MEET_CLIENT_SECRET: credentials.clientSecret,
  RUHMAYA_MEET_REFRESH_TOKEN: credentials.refreshToken
};
const manualEnv = {
  RUHMAYA_MEET_TEST_LINK: link,
  RUHMAYA_MEET_TEST_CLIENT_GOOGLE_USER_ID: expected.client,
  RUHMAYA_MEET_TEST_INSTRUCTOR_GOOGLE_USER_ID: expected.instructor
};

function participant(id: string, user: string) {
  return { name: conference + '/participants/' + id, signedinUser: { user } };
}

test('Meet matches the expected identities across pages and detects leave and reconnection across devices', async () => {
  let clientSessions = [{ startTime: time(2) }] as { startTime: string; endTime?: string }[];
  let active = true;
  let includeClient = false;
  let refreshes = 0;
  const google = createGoogleMeet(credentials, async (request, init) => {
    const url = new URL(String(request));
    if (url.hostname === 'oauth2.googleapis.com') {
      refreshes++;
      assert.equal(init?.method, 'POST');
      assert.equal(init?.redirect, 'error');
      assert.deepEqual(Object.fromEntries(init?.body as URLSearchParams), {
        client_id: credentials.clientId, client_secret: credentials.clientSecret,
        refresh_token: credentials.refreshToken, grant_type: 'refresh_token'
      });
      return Response.json({ access_token: 'fixture-token', expires_in: 3600 });
    }
    assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer fixture-token');
    if (url.pathname === '/v2/spaces/aaa-bbbb-ccc') return Response.json(active ? activeSpace : { name: 'spaces/fixture' });
    if (url.pathname === participantPath) {
      if (url.searchParams.get('pageToken') === 'second+page') {
        return Response.json({ participants: includeClient ? [participant('client', expected.client)] : [] });
      }
      return Response.json({
        participants: [
          participant('instructor', expected.instructor),
          { ...participant('guest', 'users/303'), displayName: 'Client' },
          { name: conference + '/participants/anonymous', anonymousUser: { displayName: 'Client' } }
        ],
        nextPageToken: 'second+page'
      });
    }
    if (url.pathname === participantPath + '/instructor/participantSessions') {
      return Response.json({ participantSessions: [{ startTime: time(1) }] });
    }
    if (url.pathname === participantPath + '/client/participantSessions') {
      if (url.searchParams.has('pageToken')) return Response.json({ participantSessions: clientSessions.slice(1) });
      return Response.json({ participantSessions: clientSessions.slice(0, 1), nextPageToken: 'next' });
    }
    assert.fail('Unexpected request to ' + url.pathname);
  });
  const read = async () => meetingPresence(await google.participantSessions(link + '?authuser=0', expected));
  const initial = await read();
  assert.equal(initial.bothConnected, false);
  assert.equal(initial.client?.status, 'not_joined');
  assert.equal(initial.instructor?.status, 'present');

  includeClient = true;
  assert.equal((await read()).bothConnected, true);

  clientSessions = [{ startTime: time(2), endTime: time(4) }, { startTime: time(3) }];
  const twoDevices = await read();
  assert.equal(twoDevices.bothConnected, true);
  assert.equal(twoDevices.client?.reconnections, 0);

  clientSessions[1].endTime = time(5);
  const disconnected = await read();
  assert.equal(disconnected.bothConnected, false);
  assert.deepEqual(disconnected.client, { status: 'left', joinedAt: time(2), leftAt: time(5), reconnections: 0 });

  clientSessions.push({ startTime: time(6) });
  const reconnected = await read();
  assert.equal(reconnected.bothConnected, true);
  assert.deepEqual(reconnected.client, { status: 'present', joinedAt: time(6), leftAt: null, reconnections: 1 });

  active = false;
  assert.deepEqual(await read(), { conferenceActive: false, bothConnected: false, client: null, instructor: null });
  assert.equal(refreshes, 1);
});

test('Meet recording roster excludes departed guests and matches active people by account across pages', async () => {
  const guest = participant('guest', 'users/303');
  const anonymous = { name: conference + '/participants/anonymous', anonymousUser: { displayName: 'Client' } };
  const phone = { name: conference + '/participants/dialin', phoneUser: { displayName: 'Phone' } };
  let extra: typeof guest | typeof anonymous | typeof phone | undefined = guest;
  let instructorPresent = true;
  let conferenceActive = true;
  let pageUnavailable = false;
  const google = createGoogleMeet(credentials, async request => {
    const url = new URL(String(request));
    if (url.hostname === 'oauth2.googleapis.com') return Response.json({ access_token: 'fixture-token', expires_in: 3600 });
    if (url.pathname === '/v2/spaces/aaa-bbbb-ccc') {
      return Response.json(conferenceActive ? activeSpace : { name: activeSpace.name });
    }
    assert.equal(url.pathname, participantPath);
    assert.equal(url.searchParams.get('filter'), 'latest_end_time IS NULL');
    if (url.searchParams.get('pageToken') === 'next') {
      if (pageUnavailable) return new Response(null, { status: 503 });
      return Response.json({ participants: extra ? [extra] : [] });
    }
    return Response.json({
      participants: [
        participant('client', expected.client), participant('client-companion', expected.client),
        ...(instructorPresent ? [participant('instructor', expected.instructor)] : [])
      ],
      nextPageToken: 'next'
    });
  });
  const roster = () => google.recordingRoster(link, expected);
  const bothPresent = { conferenceId: conference, clientConnected: true, instructorConnected: true, bothConnected: true };
  for (const unexpected of [guest, anonymous, phone]) {
    extra = unexpected;
    assert.deepEqual(await roster(), { ...bothPresent, hasUnexpectedParticipant: true });
    extra = undefined;
    assert.deepEqual(await roster(), { ...bothPresent, hasUnexpectedParticipant: false });
  }
  instructorPresent = false;
  extra = guest;
  assert.deepEqual(await roster(), { ...bothPresent, instructorConnected: false, bothConnected: false, hasUnexpectedParticipant: true });
  pageUnavailable = true;
  await assert.rejects(roster(), { status: 503, code: 'MEET_API_UNAVAILABLE' });
  conferenceActive = false;
  assert.deepEqual(await roster(), {
    conferenceId: null, clientConnected: false, instructorConnected: false, bothConnected: false, hasUnexpectedParticipant: false
  });
});

test('Meet refreshes expired tokens and retries a rejected token once, sharing concurrent refreshes', async () => {
  let now = 0;
  let refreshes = 0;
  let rejected = '';
  const google = createGoogleMeet(credentials, async (request, init) => {
    if (String(request) === 'https://oauth2.googleapis.com/token') {
      return Response.json({ access_token: 'token-' + ++refreshes, expires_in: 60 });
    }
    const token = new Headers(init?.headers).get('authorization');
    return rejected === token
      ? new Response('rejected', { status: 401 })
      : Response.json({ name: 'spaces/fixture' });
  }, () => now);
  const read = () => google.participantSessions(link, expected);
  await Promise.all([read(), read()]);
  assert.equal(refreshes, 1);
  now = 61_000;
  await read();
  assert.equal(refreshes, 2);
  rejected = 'Bearer token-2';
  await Promise.all([read(), read()]);
  assert.equal(refreshes, 3);

  const alwaysRejected = createGoogleMeet(credentials, async request => String(request).includes('oauth2.googleapis.com')
    ? Response.json({ access_token: 'bad-token', expires_in: 3600 })
    : new Response(null, { status: 401 }));
  await assert.rejects(alwaysRejected.participantSessions(link, expected), { status: 502, code: 'MEET_API_ERROR' });
});

test('Meet rejects invalid links and reports upstream errors without exposing Google responses', async () => {
  const failure = (status: number) => new Response('provider-private-data', { status });
  for (const [response, status, code] of [
    [failure(429), 503, 'MEET_API_UNAVAILABLE'],
    [failure(404), 404, 'MEET_SPACE_NOT_FOUND'],
    [failure(403), 502, 'MEET_API_ERROR'],
    [Response.json({ unexpected: true }), 502, 'MEET_API_ERROR']
  ] as const) {
    const google = createGoogleMeet(credentials, async request => String(request).includes('oauth2.googleapis.com')
      ? Response.json({ access_token: 'test-token', expires_in: 3600 })
      : response);
    await assert.rejects(google.participantSessions(link, expected), { status, code });
    await assert.rejects(google.participantSessions('https://meet.google.com@wrong.example/aaa-bbbb-ccc', expected),
      { status: 409, code: 'MEET_LINK_INVALID' });
  }
  const google = createGoogleMeet(credentials, async () => failure(400));
  await assert.rejects(google.participantSessions(link, expected), { status: 502, code: 'MEET_OAUTH_ERROR' });
  assert.throws(() => loadMeetConfig({ ...credentialsEnv, RUHMAYA_MEET_TEST_LINK: link }), /RUHMAYA_MEET_TEST_LINK/);
  assert.throws(() => loadMeetConfig({ RUHMAYA_MEET_CLIENT_ID: credentials.clientId }), /Set RUHMAYA_MEET_CLIENT_ID/);
});

test('Express Meet presence protects manual tests and checks booking assignment and verified mappings', async t => {
  const realFetch = fetch;
  let googleReads = 0;
  let upstreamStatus = 200;
  t.mock.method(globalThis, 'fetch', async (request: string) => {
    const url = new URL(request);
    if (url.hostname === 'oauth2.googleapis.com') return Response.json({ access_token: 'fixture-token', expires_in: 3600 });
    assert.equal(url.hostname, 'meet.googleapis.com');
    googleReads++;
    if (upstreamStatus !== 200) return new Response('private upstream message', { status: upstreamStatus });
    if (url.pathname === '/v2/spaces/aaa-bbbb-ccc') return Response.json(activeSpace);
    if (changeDuringRead) linked = { ...expected, client: 'users/changed' };
    if (url.pathname === participantPath) return Response.json({
      participants: [participant('client', expected.client), participant('instructor', expected.instructor)]
    });
    if (url.pathname.endsWith('/participantSessions')) return Response.json({ participantSessions: [{ startTime: time(1) }] });
    assert.fail('Unexpected request to ' + url.pathname);
  });

  const clientId = randomUUID();
  const sessionId = randomUUID();
  const password = 'fixture staff password';
  const passwordHash = await hashStaffPassword(password);
  const owner = { kind: 'staff', role: 'owner', id: 'owner' } as const;
  let linked = { ...expected };
  let changeDuringRead = false;
  let databaseUnavailable = false;
  const application = await createRuhmayaApp({
    env: {
      BRAINER_MODE: 'memory', ...credentialsEnv, ...manualEnv,
      RUHMAYA_STAFF_ACCOUNTS: JSON.stringify([
        { id: owner.id, username: owner.id, role: owner.role, passwordHash },
        ...['assigned', 'other'].map(id => ({ id, username: id, role: 'instructor', passwordHash }))
      ])
    },
    features: services => [createMeetPresenceFeature(services,
      loadMeetConfig(credentialsEnv)!, {
        async meeting(_principal, id) {
          if (id !== sessionId) throw new BookingError(404, 'session_not_found');
          return {
            sessionId, clientId, joinUrl: link, purchaseId: randomUUID(), status: 'confirmed',
            start: time(0), end: time(60), zone: 'UTC', eventStatus: 'ready', meetStatus: 'ready'
          };
        }
      }, async (client, instructor) => {
        if (databaseUnavailable) throw new Error('fixture database unavailable');
        if (client === clientId && instructor === 'assigned') return linked;
      })]
  });
  const server = application.app.listen(0, '127.0.0.1');
  t.after(async () => {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    await application.close();
  });
  await new Promise<void>((resolve, reject) => server.once('listening', resolve).once('error', reject));
  const address = server.address();
  assert(address && typeof address !== 'string');
  const origin = 'http://127.0.0.1:' + address.port;

  async function signIn(username: string) {
    const response = await realFetch(origin + '/api/staff/session', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username, password })
    });
    assert.equal(response.status, 200);
    const cookie = response.headers.get('set-cookie')?.split(';')[0];
    assert(cookie);
    return cookie;
  }
  const manualPath = origin + '/api/owner/meet/test/presence';
  const bookingPath = origin + '/api/owner/meet/sessions/' + sessionId + '/presence';
  const ownerCookie = await signIn('owner');
  const assignedCookie = await signIn('assigned');
  await application.services.access.registerClient(clientId);
  await application.services.access.assign(owner, clientId, 'assigned');
  assert.equal((await realFetch(manualPath)).status, 401);
  assert.equal((await realFetch(manualPath, { headers: { cookie: assignedCookie } })).status, 403);
  assert.equal(googleReads, 0);

  const manual = await realFetch(manualPath, { headers: { cookie: ownerCookie } });
  assert.equal(manual.status, 200);
  assert.equal(manual.headers.get('cache-control'), 'private, no-store');
  assert.equal((await manual.json()).bothConnected, true);
  const booked = await realFetch(bookingPath, { headers: { cookie: assignedCookie } });
  assert.equal(booked.status, 200);
  assert.equal((await booked.json()).bothConnected, true);

  databaseUnavailable = true;
  const priorGoogleReads = googleReads;
  const unavailable = await realFetch(bookingPath, { headers: { cookie: assignedCookie } });
  assert.equal(unavailable.status, 503);
  assert.equal((await unavailable.json()).error.code, 'MEET_IDENTITIES_UNAVAILABLE');
  assert.equal(googleReads, priorGoogleReads);
  databaseUnavailable = false;

  changeDuringRead = true;
  const changed = await realFetch(bookingPath, { headers: { cookie: assignedCookie } });
  assert.equal(changed.status, 409);
  assert.equal((await changed.json()).error.code, 'MEET_SESSION_CHANGED');
  changeDuringRead = false;

  await application.services.access.assign(owner, clientId, 'other');
  assert.equal((await realFetch(bookingPath, { headers: { cookie: assignedCookie } })).status, 403);
  const unmapped = await realFetch(bookingPath, { headers: { cookie: ownerCookie } });
  assert.equal(unmapped.status, 409);
  assert.equal((await unmapped.json()).error.code, 'MEET_IDENTITIES_UNAVAILABLE');

  upstreamStatus = 429;
  const failure = await realFetch(manualPath, { headers: { cookie: ownerCookie } });
  assert.equal(failure.status, 503);
  assert.deepEqual(await failure.json(), {
    error: { code: 'MEET_API_UNAVAILABLE', message: 'Google Meet is temporarily unavailable.' }
  });
});
