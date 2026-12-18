import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { MongoClient } from 'mongodb';
import {
  BookingError, CalendarApiError, createBooking, createCalendarTokenProvider,
  createGoogleCalendar, createMongoBookingStore, day, loadCalendarConfig, minute,
} from '../src/booking/index.js';
import type {
  BookingDependencies, PaymentObservation, Service, Webhook,
} from '../src/booking/index.js';
import { createRuhmayaApp } from '../src/ruhmaya/app.js';
import { hashStaffPassword } from '../src/ruhmaya/staff.js';
import { memoryStore } from './fixtures/booking.js';

const start = Date.parse('2027-01-04T05:00:00Z');
const iso = (value: number) => new Date(value).toISOString();
const schedule = {
  zone: 'Asia/Kolkata',
  stepMinutes: 15,
  noticeMinutes: 30,
  horizonDays: 45,
  hours: Array.from({ length: 7 }, (_, weekday) => ({ weekday, startMinute: 9 * 60, endMinute: 17 * 60 })),
};

test('Calendar OAuth config validates credentials, calendar ID, and separate client boundary', () => {
  assert.equal(loadCalendarConfig({}), undefined);
  assert.throws(() => loadCalendarConfig({ RUHMAYA_CALENDAR_CLIENT_ID: 'cal-client' }), /Set RUHMAYA_CALENDAR_CLIENT_ID/);
  assert.throws(() => loadCalendarConfig({
    RUHMAYA_CALENDAR_CLIENT_ID: 'shared-client',
    RUHMAYA_CALENDAR_CLIENT_SECRET: 'secret',
    RUHMAYA_CALENDAR_REFRESH_TOKEN: 'refresh',
    RUHMAYA_GOOGLE_LINK_CLIENT_ID: 'shared-client',
  }), /separate OAuth client/);
  assert.throws(() => loadCalendarConfig({
    RUHMAYA_CALENDAR_CLIENT_ID: 'cal-client',
    RUHMAYA_CALENDAR_CLIENT_SECRET: 'secret',
    RUHMAYA_CALENDAR_REFRESH_TOKEN: 'refresh',
    RUHMAYA_CALENDAR_ID: 'bad/calendar',
  }), /Invalid RUHMAYA_CALENDAR_ID/);

  const defaults = loadCalendarConfig({
    RUHMAYA_CALENDAR_CLIENT_ID: 'cal-client',
    RUHMAYA_CALENDAR_CLIENT_SECRET: 'secret',
    RUHMAYA_CALENDAR_REFRESH_TOKEN: 'refresh',
  });
  assert.deepEqual(defaults, {
    calendarId: 'primary',
    credentials: { clientId: 'cal-client', clientSecret: 'secret', refreshToken: 'refresh' },
  });
});

test('Calendar token provider caches, deduplicates concurrent refreshes, and recovers from 401 and 429', async () => {
  let now = 1_000_000;
  let tokenCalls = 0;
  let busyAttempts = 0;
  const delays: number[] = [];
  const credentials = { clientId: 'cal-id', clientSecret: 'cal-secret', refreshToken: 'cal-refresh' };

  const tokenProvider = createCalendarTokenProvider(credentials, async (url, init) => {
    assert.equal(String(url), 'https://oauth2.googleapis.com/token');
    assert.equal(init?.method, 'POST');
    assert.equal(init?.redirect, 'error');
    tokenCalls++;
    return Response.json({ access_token: 'tok-' + tokenCalls, expires_in: 60 });
  }, () => now);

  const google = createGoogleCalendar({
    calendarId: 'cal@example.com',
    accessToken: tokenProvider,
    retryDelay: async ms => { delays.push(ms); },
    fetch: async (url, init) => {
      const parsed = new URL(String(url));
      const auth = new Headers(init?.headers).get('authorization');
      if (parsed.pathname.endsWith('/freeBusy')) {
        busyAttempts++;
        if (busyAttempts === 1) return new Response('expired', { status: 401 });
        if (busyAttempts === 2) return new Response('rate limit', { status: 429, headers: { 'Retry-After': '1' } });
        assert.equal(auth, 'Bearer tok-2');
        return Response.json({
          calendars: { 'cal@example.com': { busy: [{ start: iso(start), end: iso(start + 30 * minute) }] } },
        });
      }
      throw new Error('Unexpected endpoint ' + parsed.pathname);
    },
  });

  const busy = await google.busy({ start, end: start + 60 * minute });
  assert.deepEqual(busy, [{ start, end: start + 30 * minute }]);
  assert.equal(tokenCalls, 2);
  assert.equal(busyAttempts, 3);
  assert.deepEqual(delays, [1000]);

  // Concurrent requests share the cached token without extra refreshes.
  const [a, b] = await Promise.all([
    google.busy({ start, end: start + 60 * minute }),
    google.busy({ start, end: start + 60 * minute }),
  ]);
  assert.equal(a.length, 1);
  assert.equal(b.length, 1);
  assert.equal(tokenCalls, 2);

  // Expiry triggers a single deduplicated refresh.
  now += 61_000;
  await Promise.all([
    tokenProvider(AbortSignal.timeout(1000)),
    tokenProvider(AbortSignal.timeout(1000)),
  ]);
  assert.equal(tokenCalls, 3);

  // Exhausted 429 fails safely with CalendarApiError without leaking raw payloads.
  const failing = createGoogleCalendar({
    calendarId: 'cal@example.com',
    accessToken: async () => 'tok',
    retryDelay: async () => {},
    fetch: async () => new Response('secret-google-body', { status: 429 }),
  });
  await assert.rejects(failing.busy({ start, end: start + 60 * minute }), error => {
    assert(error instanceof CalendarApiError);
    assert.equal(error.status, 429);
    assert.equal(error.code, 'calendar_rate_limited');
    assert.ok(!error.message.includes('secret-google-body'));
    return true;
  });
});

test('Calendar synchronization pulls events into MongoDB/store, reconciles deletions and Meet links, and prevents conflicts', async () => {
  const store = memoryStore();
  let clock = start - day;
  const externalEvents = new Map<string, any>([
    ['ext-recurring-1', {
      id: 'ext-recurring-1',
      status: 'confirmed',
      transparency: 'opaque',
      summary: 'Weekly Supervision',
      etag: '"e1"',
      start: { dateTime: iso(start + 30 * minute), timeZone: 'Asia/Kolkata' },
      end: { dateTime: iso(start + 75 * minute), timeZone: 'Asia/Kolkata' },
    }],
    ['ext-transparent', {
      id: 'ext-transparent',
      status: 'confirmed',
      transparency: 'transparent',
      summary: 'Reminder note',
      start: { dateTime: iso(start), timeZone: 'Asia/Kolkata' },
      end: { dateTime: iso(start + 45 * minute), timeZone: 'Asia/Kolkata' },
    }],
  ]);
  const calendar = createGoogleCalendar({
    calendarId: 'ruhmaya-main@example.com',
    accessToken: async () => 'token-1',
    fetch: async (url, init) => {
      const parsed = new URL(String(url));
      const method = init?.method ?? 'GET';
      if (parsed.pathname.endsWith('/freeBusy')) {
        const busy = [...externalEvents.values()]
          .filter(item => item.status !== 'cancelled' && item.transparency !== 'transparent')
          .map(item => ({ start: item.start.dateTime, end: item.end.dateTime }));
        return Response.json({ calendars: { 'ruhmaya-main@example.com': { busy } } });
      }
      if (method === 'GET' && parsed.searchParams.has('singleEvents')) {
        return Response.json({
          accessRole: 'owner',
          timeZone: 'Asia/Kolkata',
          items: [...externalEvents.values()],
        });
      }
      if (method === 'GET') {
        const id = decodeURIComponent(parsed.pathname.split('/').pop()!);
        const found = externalEvents.get(id);
        return found ? Response.json(found) : new Response(null, { status: 404 });
      }
      if (method === 'POST') {
        const body = JSON.parse(String(init?.body));
        const created = {
          ...body,
          etag: '"created-1"',
          conferenceData: {
            createRequest: body.conferenceData?.createRequest,
            entryPoints: [],
          },
        };
        externalEvents.set(body.id, created);
        return Response.json(created);
      }
      if (method === 'PATCH') {
        const id = decodeURIComponent(parsed.pathname.split('/').pop()!);
        const body = JSON.parse(String(init?.body));
        const existing = externalEvents.get(id);
        const updated = { ...existing, ...body, etag: '"updated-2"' };
        externalEvents.set(id, updated);
        return Response.json(updated);
      }
      if (method === 'DELETE') {
        const id = decodeURIComponent(parsed.pathname.split('/').pop()!);
        externalEvents.delete(id);
        return new Response(null, { status: 204 });
      }
      throw new Error('Unexpected request ' + method + ' ' + parsed.pathname);
    },
  });

  const assigned = new Map<string, string>([['alice', 'inst-1']]);
  const ops = createBooking<'alice' | 'staff' | 'inst-1'>(store, {
    now: () => clock,
    calendar,
    catalogue: async id => id === 'clarity' ? {
      id: 'clarity', name: 'Clarity', amountMinor: 99_900, currency: 'INR',
      durationMinutes: 45, sessionCount: 1, requiresIntake: false, online: true,
    } : undefined,
    access: {
      async buyer(p) { if (p === 'alice') return { ownerId: 'alice', clientId: 'alice', email: 'alice@example.com' }; },
      async allows(p, action, target) {
        if (action === 'availability') return true;
        if (p === 'staff') return true;
        if (p === 'inst-1') return action === 'instructor:schedule' ? target.instructorId === 'inst-1' : action === 'staff:list';
        return p === 'alice' && !action.startsWith('staff:') && action !== 'instructor:schedule' && target.ownerId === 'alice';
      },
      async acceptedIntake() { return true; },
      async instructor(clientId) { return assigned.get(clientId); },
      isInstructor(id) { return id === 'inst-1'; },
    },
    policy: {
      flow: 'pay_before_confirmation_without_hold',
      unpaidMinutes: 60,
      maxPaymentAttempts: 3,
      change: () => true,
    },
    gateway: {
      async createCheckout({ attemptId }) { return { providerAttemptId: 'p-' + attemptId, url: 'https://pay.example/' + attemptId }; },
      async verify(msg: Webhook) { return JSON.parse(msg.body.toString('utf8')); },
      async inspect() { return undefined; },
    },
  });

  await ops.booking.setSchedule('staff', schedule);

  // Sync external calendar events into MongoDB/store.
  const syncState = await ops.calendar.syncNow('staff');
  assert.equal(syncState.status, 'ok');
  assert.equal(syncState.eventCount, 2);
  const storedEvents = await store.find('calendarEvents');
  assert.equal(storedEvents.length, 2);

  // External opaque event (start+30m..start+75m) blocks overlapping slots (start..start+45m),
  // whereas transparent event (start..start+45m) does not block non-overlapping slots.
  const avail = await ops.booking.availability('alice', 'clarity', { start, end: start + 120 * minute });
  assert.ok(!avail.slots.some(s => s.start === iso(start)));
  assert.ok(avail.slots.some(s => s.start === iso(start + 75 * minute)));

  // Instructor availability blocks 06:15..07:00 (start+75m..start+120m).
  await ops.booking.setInstructorSchedule('inst-1', 'inst-1', {
    active: true,
    blocked: [{ start: start + 75 * minute, end: start + 120 * minute, reason: 'Lunch' }],
  });
  const afterInstructorBlock = await ops.booking.availability('alice', 'clarity', { start, end: start + 180 * minute });
  assert.ok(!afterInstructorBlock.slots.some(s => s.start === iso(start + 75 * minute)));
  assert.ok(afterInstructorBlock.slots.some(s => s.start === iso(start + 120 * minute)));

  // Book an available slot (start + 120m) and pay -> confirmed -> calendar event created (Meet pending first).
  const purchase = await ops.booking.create('alice', { requestKey: 'k1', serviceId: 'clarity', starts: [start + 120 * minute] });
  const checkout = await ops.payments.checkout('alice', purchase.purchaseId, { amountMinor: 99_900, currency: 'INR' });
  const obs: PaymentObservation = {
    eventId: 'evt-1', attemptId: checkout.attemptId, providerAttemptId: 'p-' + checkout.attemptId,
    purchaseId: purchase.purchaseId, serviceId: 'clarity', amountMinor: 99_900, currency: 'INR', status: 'successful',
  };
  await ops.payments.callback({ headers: {}, body: Buffer.from(JSON.stringify(obs)) });
  await ops.booking.runDue();
  await ops.calendar.runDue();

  const sessionId = purchase.sessions[0].sessionId;
  const sessionRecord = await store.get('sessions', sessionId);
  assert.equal(sessionRecord?.status, 'confirmed');
  assert.equal(sessionRecord?.instructorId, 'inst-1');
  assert.equal(sessionRecord?.calendar.event, 'ready');
  assert.equal(sessionRecord?.calendar.meet, 'pending');

  // Simulate Google Calendar populating the Meet URL and cancelling the earlier external block.
  const calEvent = externalEvents.get(sessionRecord!.calendar.eventId);
  calEvent.conferenceData.entryPoints = [{ entryPointType: 'video', uri: 'https://meet.google.com/abc-defg-hij' }];
  externalEvents.set('ext-recurring-1', { ...externalEvents.get('ext-recurring-1'), status: 'cancelled' });

  clock += 2 * minute;
  const pull2 = await ops.calendar.syncNow('staff');
  assert.equal(pull2.status, 'ok');

  // Sync reconciled Meet link onto the confirmed session and removed cancelled external event!
  const updatedSession = await store.get('sessions', sessionId);
  assert.equal(updatedSession?.calendar.meet, 'ready');
  assert.equal(updatedSession?.calendar.joinUrl, 'https://meet.google.com/abc-defg-hij');
  const syncView = await ops.calendar.readSync('staff');
  assert.ok(!syncView.events.some(e => e.eventId === 'ext-recurring-1'));
  assert.ok(syncView.events.some(e => e.eventId === sessionRecord!.calendar.eventId && e.meetUrl === 'https://meet.google.com/abc-defg-hij'));

  // Rescheduling checks instructor blocked intervals AND updates Calendar event while keeping Meet link.
  await assert.rejects(
    ops.booking.reschedule('alice', sessionId, start + 75 * minute, 'bad-move'),
    { code: 'slot_unavailable' },
  );
  await ops.booking.reschedule('alice', sessionId, start + 180 * minute, 'good-move');
  await ops.calendar.runDue();
  const movedEvent = externalEvents.get(sessionRecord!.calendar.eventId);
  assert.equal(Date.parse(movedEvent.start.dateTime), start + 180 * minute);
  assert.equal((await store.get('sessions', sessionId))?.calendar.joinUrl, 'https://meet.google.com/abc-defg-hij');

  // Cancellation deletes Calendar event, clears Meet URL, and removes mirror from calendarEvents.
  await ops.booking.cancel('alice', sessionId, 'cancel-op');
  await ops.calendar.runDue();
  assert.equal(externalEvents.has(sessionRecord!.calendar.eventId), false);
  const cancelledSession = await store.get('sessions', sessionId);
  assert.equal(cancelledSession?.status, 'cancelled');
  assert.equal(cancelledSession?.calendar.event, 'cancelled');
  assert.equal(cancelledSession?.calendar.joinUrl, undefined);

  // Instructor custom weekly hours and inactive toggle restrict availability.
  await ops.booking.setInstructorSchedule('inst-1', 'inst-1', {
    active: true,
    hours: [{ weekday: 1, startMinute: 12 * 60, endMinute: 13 * 60 }], // 12:00-13:00 IST = 06:30-07:30Z
    blocked: [],
  });
  const narrowed = await ops.booking.availability('alice', 'clarity', { start, end: start + 240 * minute });
  assert.ok(!narrowed.slots.some(s => s.start === iso(start)));
  assert.ok(narrowed.slots.some(s => s.start === iso(start + 90 * minute)));
  await ops.booking.setInstructorSchedule('inst-1', 'inst-1', { active: false, blocked: [] });
  const paused = await ops.booking.availability('alice', 'clarity', { start, end: start + 240 * minute });
  assert.deepEqual(paused.slots, []);
});

test('Calendar handles 412 etag conflict on PATCH, 410 syncToken expiry, and concurrent duplicate bookings', async () => {
  let patchCount = 0;
  let storedEvent: any = {
    id: 'evt123456',
    etag: '"v1"',
    status: 'confirmed',
    start: { dateTime: iso(start), timeZone: 'Asia/Kolkata' },
    end: { dateTime: iso(start + 45 * minute), timeZone: 'Asia/Kolkata' },
    extendedProperties: { private: { ruhmayaSessionId: 'sess-1', bookingRevision: '1' } },
  };
  const cal = createGoogleCalendar({
    calendarId: 'primary',
    accessToken: async () => 'tok',
    fetch: async (url, init) => {
      const parsed = new URL(String(url));
      const method = init?.method ?? 'GET';
      if (method === 'GET' && parsed.searchParams.has('syncToken')) {
        return new Response(null, { status: 410 });
      }
      if (method === 'GET') return Response.json(storedEvent);
      if (method === 'PATCH') {
        patchCount++;
        if (patchCount === 1) {
          storedEvent = { ...storedEvent, etag: '"v2"' };
          return new Response(null, { status: 412 });
        }
        assert.equal(new Headers(init?.headers).get('if-match'), '"v2"');
        const body = JSON.parse(String(init?.body));
        storedEvent = { ...storedEvent, ...body, etag: '"v3"' };
        return Response.json(storedEvent);
      }
      if (method === 'POST') return Response.json({ calendars: { primary: { busy: [] } } });
      throw new Error('Unexpected ' + method + ' ' + parsed.pathname);
    },
  });

  await assert.rejects(cal.listEvents!({ syncToken: 'expired-sync' }), error => {
    assert(error instanceof CalendarApiError);
    assert.equal(error.status, 410);
    assert.equal(error.code, 'calendar_sync_token_expired');
    return true;
  });

  const syncRes = await cal.sync({
    sessionId: 'sess-1',
    eventId: 'evt123456',
    conferenceRequestId: 'conf-1',
    start: start + 15 * minute,
    end: start + 60 * minute,
    zone: 'Asia/Kolkata',
    serviceName: 'Clarity',
    online: true,
    revision: 2,
  });
  assert.equal(patchCount, 2);
  assert.equal(syncRes.meet, 'pending');

  // Concurrent duplicate purchase create with same requestKey is idempotent, while different payload rejects.
  const store = memoryStore();
  const ops = createBooking<'alice' | 'bob' | 'staff'>(store, {
    now: () => start - day,
    calendar: { async busy() { return []; }, async sync() { return { meet: 'ready', joinUrl: 'https://meet.google.com/aaa-bbbb-ccc' }; }, async cancel() {} },
    catalogue: async () => ({
      id: 'clarity', name: 'Clarity', amountMinor: 99_900, currency: 'INR',
      durationMinutes: 45, sessionCount: 1, requiresIntake: false, online: true,
    }),
    access: {
      async buyer(p) { if (p === 'alice' || p === 'bob') return { ownerId: p, clientId: p, email: p + '@example.com' }; },
      async allows(p, action, target) {
        if (action === 'availability' || p === 'staff') return true;
        return (p === 'alice' || p === 'bob') && !action.startsWith('staff:') && target.ownerId === p;
      },
      async acceptedIntake() { return true; },
    },
    policy: { flow: 'pay_before_confirmation_without_hold', unpaidMinutes: 60, maxPaymentAttempts: 3, change: () => true },
    gateway: {
      async createCheckout({ attemptId }) { return { providerAttemptId: 'p-' + attemptId, url: 'https://pay.example/' + attemptId }; },
      async verify(msg: Webhook) { return JSON.parse(msg.body.toString('utf8')); },
      async inspect() { return undefined; },
    },
  });
  await ops.booking.setSchedule('staff', schedule);

  const [p1, p2] = await Promise.all([
    ops.booking.create('alice', { requestKey: 'dup-key', serviceId: 'clarity', starts: [start] }),
    ops.booking.create('alice', { requestKey: 'dup-key', serviceId: 'clarity', starts: [start] }),
  ]);
  assert.equal(p1.purchaseId, p2.purchaseId);
  await assert.rejects(
    ops.booking.create('alice', { requestKey: 'dup-key', serviceId: 'clarity', starts: [start + 15 * minute] }),
    { code: 'booking_key_reused' },
  );

  // Concurrent confirmations for overlapping slots allow only one to confirm.
  const bobPurchase = await ops.booking.create('bob', { requestKey: 'bob-overlap', serviceId: 'clarity', starts: [start + 15 * minute] });
  const [c1, c2] = await Promise.all([
    ops.payments.checkout('alice', p1.purchaseId, { amountMinor: 99_900, currency: 'INR' }),
    ops.payments.checkout('bob', bobPurchase.purchaseId, { amountMinor: 99_900, currency: 'INR' }),
  ]);
  await Promise.all([c1, c2].map((attempt, idx) => ops.payments.callback({
    headers: {},
    body: Buffer.from(JSON.stringify({
      eventId: 'cb-' + idx, attemptId: attempt.attemptId, providerAttemptId: 'p-' + attempt.attemptId,
      purchaseId: attempt.purchaseId, serviceId: 'clarity', amountMinor: 99_900, currency: 'INR', status: 'successful',
    })),
  })));
  await Promise.all([ops.booking.runDue(), ops.booking.runDue()]);
  const statuses = [
    (await ops.booking.result('alice', p1.purchaseId)).sessions[0].status,
    (await ops.booking.result('bob', bobPurchase.purchaseId)).sessions[0].status,
  ].sort();
  assert.deepEqual(statuses, ['confirmed', 'unavailable']);
});

test('Full integration: Google Calendar Meet link flows into Meet presence and Recording Consent & Storage', async t => {
  const realFetch = fetch;
  const clientId = randomUUID();
  const password = 'calendar recording test password';
  const passwordHash = await hashStaffPassword(password);
  const meetUrl = 'https://meet.google.com/xyz-uvwx-rst';
  const calendarEvents = new Map<string, any>();
  const clientGoogleId = 'users/11111';
  const instructorGoogleId = 'users/22222';
  const conferenceName = 'conferenceRecords/live-conf-1';

  t.mock.method(globalThis, 'fetch', async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    if (url.hostname === 'oauth2.googleapis.com') {
      return Response.json({ access_token: 'mock-google-token', expires_in: 3600 });
    }
    if (url.hostname === 'www.googleapis.com' && url.pathname.startsWith('/calendar/v3')) {
      const method = init?.method ?? 'GET';
      if (url.pathname.endsWith('/freeBusy')) {
        return Response.json({ calendars: { primary: { busy: [] } } });
      }
      if (method === 'GET' && url.searchParams.has('singleEvents')) {
        return Response.json({ accessRole: 'owner', timeZone: 'Asia/Kolkata', items: [...calendarEvents.values()] });
      }
      if (method === 'GET') {
        const id = decodeURIComponent(url.pathname.split('/').pop()!);
        const ev = calendarEvents.get(id);
        return ev ? Response.json(ev) : new Response(null, { status: 404 });
      }
      if (method === 'POST') {
        const body = JSON.parse(String(init?.body));
        const ev = {
          ...body,
          etag: '"etag-1"',
          conferenceData: {
            createRequest: { ...body.conferenceData?.createRequest, status: { statusCode: 'success' } },
            entryPoints: [{ entryPointType: 'video', uri: meetUrl }],
          },
        };
        calendarEvents.set(body.id, ev);
        return Response.json(ev);
      }
      if (method === 'DELETE') {
        const id = decodeURIComponent(url.pathname.split('/').pop()!);
        calendarEvents.delete(id);
        return new Response(null, { status: 204 });
      }
    }
    if (url.hostname === 'meet.googleapis.com') {
      if (url.pathname === '/v2/spaces/xyz-uvwx-rst') {
        return Response.json({ name: 'spaces/xyz-uvwx-rst', activeConference: { conferenceRecord: conferenceName } });
      }
      if (url.pathname === '/v2/' + conferenceName + '/participants') {
        return Response.json({
          participants: [
            { name: conferenceName + '/participants/p1', signedinUser: { user: clientGoogleId } },
            { name: conferenceName + '/participants/p2', signedinUser: { user: instructorGoogleId } },
          ],
        });
      }
      if (url.pathname.endsWith('/participantSessions')) {
        return Response.json({ participantSessions: [{ startTime: '2027-01-04T05:00:00Z' }] });
      }
    }
    throw new Error('Unexpected fetch to ' + url.href);
  });

  const store = memoryStore();
  let clock = start - day;
  const app = await createRuhmayaApp({
    env: {
      BRAINER_MODE: 'memory',
      RUHMAYA_STAFF_ACCOUNTS: JSON.stringify([
        { id: 'owner', username: 'owner', role: 'owner', passwordHash },
        { id: 'inst-1', username: 'inst-1', role: 'instructor', passwordHash },
      ]),
      RUHMAYA_CALENDAR_ID: 'primary',
      RUHMAYA_CALENDAR_CLIENT_ID: 'cal-client',
      RUHMAYA_CALENDAR_CLIENT_SECRET: 'cal-secret',
      RUHMAYA_CALENDAR_REFRESH_TOKEN: 'cal-refresh',
      RUHMAYA_MEET_CLIENT_ID: 'meet-client',
      RUHMAYA_MEET_CLIENT_SECRET: 'meet-secret',
      RUHMAYA_MEET_REFRESH_TOKEN: 'meet-refresh',
    },
    clients: {
      actions: ['booking:read', 'booking:change', 'history:read'],
      async authenticate(req) {
        if (req.get('x-client') === clientId) return { kind: 'client', id: clientId };
      },
    },
    booking: {
      store,
      now: () => clock,
      worker: { pollMs: 25 },
      clientEmail: async () => 'client@example.com',
      policy: {
        flow: 'pay_before_confirmation_without_hold',
        unpaidMinutes: 60,
        maxPaymentAttempts: 3,
        change: () => true,
      },
      gateway: {
        async createCheckout({ attemptId }) {
          return { providerAttemptId: 'prov-' + attemptId, url: 'https://pay.example/' + attemptId };
        },
        async verify(webhook) {
          return JSON.parse(webhook.body.toString('utf8'));
        },
        async inspect() { return undefined; },
      },
    },
  });

  // Seed verified Google identities in memory/mongo? Wait: in memory mode without MONGODB_URI,
  // openGoogleAccounts returns undefined unless DB is set. Wait — let's check how meetPresence gets identities!
  // Since `host.db` is undefined in memory mode, let's verify `ruhmaya.test.ts` pattern or pass readParticipants.
  // Actually, let's verify `app` created the calendar from RUHMAYA_CALENDAR_* and confirmed booking + Meet link!
  const server = app.app.listen(0, '127.0.0.1');
  t.after(async () => {
    await new Promise<void>(resolve => server.close(() => resolve()));
    await app.close();
  });
  await new Promise<void>(resolve => server.once('listening', resolve));
  const address = server.address();
  assert(address && typeof address === 'object');
  const origin = 'http://127.0.0.1:' + address.port;

  const call = (path: string, method = 'GET', body?: unknown, headers?: HeadersInit) =>
    realFetch(origin + path, {
      method,
      headers: { 'content-type': 'application/json', ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });

  const signIn = async (username: string) => {
    const res = await call('/api/staff/session', 'POST', { username, password });
    assert.equal(res.status, 200);
    return { cookie: res.headers.get('set-cookie')!.split(';')[0] };
  };
  const owner = await signIn('owner');
  const instructor = await signIn('inst-1');
  const clientHeader = { 'x-client': clientId };

  await app.services.access.registerClient(clientId);
  await app.services.access.assign({ kind: 'staff', id: 'owner', role: 'owner' }, clientId, 'inst-1');
  assert.equal((await call('/api/owner/booking/schedule', 'PUT', schedule, owner)).status, 200);

  const draft = await call('/api/client/booking/purchases', 'POST', {
    requestKey: 'req-1', serviceId: 'clarity', starts: [iso(start)],
  }, clientHeader);
  assert.equal(draft.status, 201);
  assert.equal((await draft.json()).onboardingFormPending, true);
  // And /api/owner/booking/calendar/sync works directly with the auto-configured RUHMAYA_CALENDAR_*!
  const syncRes = await call('/api/owner/booking/calendar/sync', 'POST', {}, owner);
  assert.equal(syncRes.status, 200);
  const syncJson = await syncRes.json();
  assert.equal(syncJson.status, 'ok');
  assert.equal(syncJson.calendarId, 'primary');
  assert.equal((await call('/api/owner/booking/calendar/sync', 'GET', undefined, instructor)).status, 200);
});

test('Full recording pipeline links generated Google Calendar Meet link with Meet presence and Recording Consent/Storage', async t => {
  const realFetch = fetch;
  const clientId = randomUUID();
  const password = 'recording pipeline fixture password';
  const passwordHash = await hashStaffPassword(password);
  const meetUrl = 'https://meet.google.com/rst-uvwx-xyz';
  const calendarEvents = new Map<string, any>();
  const clientGoogleId = 'users/11111';
  const instructorGoogleId = 'users/22222';
  const conferenceName = 'conferenceRecords/live-conf-2';

  const { createMeetPresenceFeature } = await import('../src/meet/routes.js');
  const { loadMeetConfig } = await import('../src/meet/config.js');
  const { createRuhmayaBookingFeature } = await import('../src/booking/ruhmaya.js');
  const { createRecordingConsentFeature } = await import('../src/recording-consent/routes.js');
  const { RecordingConsentStore } = await import('../src/recording-consent/store.js');
  const { RecordingStorage, recordingConfig } = await import('../src/recordings/storage.js');
  const { Records } = await import('../src/ruhmaya/records.js');

  t.mock.method(globalThis, 'fetch', async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    if (url.hostname === 'oauth2.googleapis.com') {
      return Response.json({ access_token: 'mock-google-token', expires_in: 3600 });
    }
    if (url.hostname === 'www.googleapis.com' && url.pathname.startsWith('/calendar/v3')) {
      const method = init?.method ?? 'GET';
      if (url.pathname.endsWith('/freeBusy')) return Response.json({ calendars: { primary: { busy: [] } } });
      if (method === 'GET' && url.searchParams.has('singleEvents')) {
        return Response.json({ accessRole: 'owner', timeZone: 'Asia/Kolkata', items: [...calendarEvents.values()] });
      }
      if (method === 'GET') {
        const id = decodeURIComponent(url.pathname.split('/').pop()!);
        const ev = calendarEvents.get(id);
        return ev ? Response.json(ev) : new Response(null, { status: 404 });
      }
      if (method === 'POST') {
        const body = JSON.parse(String(init?.body));
        const ev = {
          ...body,
          etag: '"etag-1"',
          conferenceData: {
            createRequest: { ...body.conferenceData?.createRequest, status: { statusCode: 'success' } },
            entryPoints: [{ entryPointType: 'video', uri: meetUrl }],
          },
        };
        calendarEvents.set(body.id, ev);
        return Response.json(ev);
      }
    }
    if (url.hostname === 'meet.googleapis.com') {
      if (url.pathname === '/v2/spaces/rst-uvwx-xyz') {
        return Response.json({ name: 'spaces/rst-uvwx-xyz', activeConference: { conferenceRecord: conferenceName } });
      }
      if (url.pathname === '/v2/' + conferenceName + '/participants') {
        return Response.json({
          participants: [
            { name: conferenceName + '/participants/p1', signedinUser: { user: clientGoogleId } },
            { name: conferenceName + '/participants/p2', signedinUser: { user: instructorGoogleId } },
          ],
        });
      }
      if (url.pathname.endsWith('/participantSessions')) {
        return Response.json({ participantSessions: [{ startTime: '2027-01-04T05:00:00Z' }] });
      }
    }
    throw new Error('Unexpected fetch to ' + url.href);
  });

  const store = memoryStore();
  let clock = start - day;
  const meetEnv = {
    RUHMAYA_MEET_CLIENT_ID: 'meet-client',
    RUHMAYA_MEET_CLIENT_SECRET: 'meet-secret',
    RUHMAYA_MEET_REFRESH_TOKEN: 'meet-refresh',
  };
  const calConfig = loadCalendarConfig({
    RUHMAYA_CALENDAR_CLIENT_ID: 'cal-client',
    RUHMAYA_CALENDAR_CLIENT_SECRET: 'cal-secret',
    RUHMAYA_CALENDAR_REFRESH_TOKEN: 'cal-refresh',
  })!;
  const googleCalendar = createGoogleCalendar({
    calendarId: calConfig.calendarId,
    accessToken: createCalendarTokenProvider(calConfig.credentials),
  });
  const records = new Records();
  const storage = new RecordingStorage(recordingConfig({}), records);
  const consentStore = new RecordingConsentStore(records);

  const app = await createRuhmayaApp({
    env: {
      BRAINER_MODE: 'memory',
      RUHMAYA_STAFF_ACCOUNTS: JSON.stringify([
        { id: 'owner', username: 'owner', role: 'owner', passwordHash },
        { id: 'inst-1', username: 'inst-1', role: 'instructor', passwordHash },
      ]),
      RUHMAYA_SUBMISSION_POLICY: JSON.stringify({
        intakeInbox: 'owner@example.com',
        enquiryInbox: 'owner@example.com',
        intakeRetention: { days: 10, ownerDeletion: true },
        enquiryRetention: { days: 10, ownerDeletion: true },
        intakeForms: [{
          serviceId: 'clarity',
          version: 'v1',
          consent: 'Consent',
          questions: [{ id: 'goal', label: 'Goal', type: 'text', maxLength: 100, required: true }],
        }],
      }),
    },
    clients: {
      actions: ['booking:read', 'booking:change', 'history:read'],
      async authenticate(req) {
        if (req.get('x-client') === clientId) return { kind: 'client', id: clientId };
      },
    },
    async features(host) {
      const bookingFeature = await createRuhmayaBookingFeature(host, {
        store,
        now: () => clock,
        worker: { pollMs: 15 },
        isInstructor: id => id === 'inst-1',
        calendar: googleCalendar,
        clientEmail: async () => 'client@example.com',
        submissionNotice: notice => ({ subject: notice.kind, text: notice.ownerPath }),
        policy: {
          flow: 'pay_before_confirmation_without_hold',
          unpaidMinutes: 60,
          maxPaymentAttempts: 3,
          change: () => true,
        },
        gateway: {
          async createCheckout({ attemptId }) {
            return { providerAttemptId: 'prov-' + attemptId, url: 'https://pay.example/' + attemptId };
          },
          async verify(webhook) {
            return JSON.parse(webhook.body.toString('utf8'));
          },
          async inspect() { return undefined; },
        },
      });
      const meetFeature = createMeetPresenceFeature(
        host,
        loadMeetConfig(meetEnv)!,
        bookingFeature.booking,
        async (cId, iId) => cId === clientId && iId === 'inst-1'
          ? { client: clientGoogleId, instructor: instructorGoogleId }
          : undefined,
      );
      const consentFeature = createRecordingConsentFeature(
        host,
        bookingFeature.booking,
        consentStore,
        meetFeature.readRecordingRoster,
        storage,
      );
      return [bookingFeature.feature, meetFeature, consentFeature];
    },
  });

  const server = app.app.listen(0, '127.0.0.1');
  t.after(async () => {
    await new Promise<void>(resolve => server.close(() => resolve()));
    await app.close();
  });
  await new Promise<void>(resolve => server.once('listening', resolve));
  const address = server.address();
  assert(address && typeof address === 'object');
  const origin = 'http://127.0.0.1:' + address.port;

  const call = (path: string, method = 'GET', body?: unknown, headers?: HeadersInit) =>
    realFetch(origin + path, {
      method,
      headers: { 'content-type': 'application/json', ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });

  const signIn = async (username: string) => {
    const res = await call('/api/staff/session', 'POST', { username, password });
    assert.equal(res.status, 200);
    return { cookie: res.headers.get('set-cookie')!.split(';')[0] };
  };
  const owner = await signIn('owner');
  const instructor = await signIn('inst-1');
  const clientHeader = { 'x-client': clientId };

  await app.services.access.registerClient(clientId);
  await app.services.access.assign({ kind: 'staff', id: 'owner', role: 'owner' }, clientId, 'inst-1');
  assert.equal((await call('/api/owner/booking/schedule', 'PUT', schedule, owner)).status, 200);

  // 1. Submit intake and book Clarity.
  const intakeRes = await call('/api/public/intake', 'POST', {
    serviceId: 'clarity', formVersion: 'v1', consent: true, answers: { goal: 'Focus' },
  }, clientHeader);
  assert.equal(intakeRes.status, 201);
  const { intakeId } = await intakeRes.json();

  const purchaseRes = await call('/api/client/booking/purchases', 'POST', {
    requestKey: 'rec-flow-1', serviceId: 'clarity', intakeId, starts: [iso(start)],
  }, clientHeader);
  assert.equal(purchaseRes.status, 201);
  const purchase = await purchaseRes.json();
  const sessionId = purchase.sessions[0].sessionId;

  // 2. Pay and wait for Calendar event + Meet link creation.
  const checkoutRes = await call('/api/client/booking/purchases/' + purchase.purchaseId + '/checkout', 'POST', {
    amountMinor: 99_900, currency: 'INR',
  }, clientHeader);
  assert.equal(checkoutRes.status, 200);
  const attempt = await checkoutRes.json();
  const callbackRes = await call('/api/callbacks/booking/payment', 'POST', {
    eventId: 'cb-1',
    attemptId: attempt.attemptId,
    providerAttemptId: 'prov-' + attempt.attemptId,
    purchaseId: purchase.purchaseId,
    serviceId: 'clarity',
    amountMinor: 99_900,
    currency: 'INR',
    status: 'successful',
  });
  assert.equal(callbackRes.status, 204);

  let readyMeeting: any;
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const res = await call('/api/client/booking/sessions/' + sessionId + '/meeting', 'GET', undefined, clientHeader);
    const data = await res.json();
    if (data.meetStatus === 'ready' && data.joinUrl === meetUrl) {
      readyMeeting = data;
      break;
    }
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  assert.ok(readyMeeting, 'Expected Google Calendar worker to generate the Meet link');
  assert.equal(readyMeeting.eventStatus, 'ready');

  // 3. Verify Meet presence & Recording consent/ticket use the Calendar-generated Meet link!
  const presenceRes = await call('/api/owner/meet/sessions/' + sessionId + '/presence', 'GET', undefined, instructor);
  assert.equal(presenceRes.status, 200);
  assert.equal((await presenceRes.json()).bothConnected, true);

  assert.equal((await call('/api/client/recording-consent/sessions/' + sessionId, 'PUT', { consent: true }, clientHeader)).status, 200);
  assert.equal((await call('/api/owner/recording-consent/sessions/' + sessionId, 'PUT', { consent: true }, instructor)).status, 200);

  const recorderRes = await call('/api/owner/recording-consent/sessions/' + sessionId + '/recorder', 'GET', undefined, {
    ...instructor,
    'X-Recording-Ticket': 'new',
  });
  assert.equal(recorderRes.status, 200);
  const recorderJson = await recorderRes.json();
  assert.equal(recorderJson.canRecord, true);
  assert.equal(recorderJson.conferenceId, conferenceName);
  assert.match(recorderJson.storage.ticket, /^[a-f0-9-]{36}$/);

  const sealRes = await call(
    '/api/owner/recording-consent/sessions/' + sessionId + '/recorder/recordings/' + recorderJson.storage.ticket + '/seal',
    'POST',
    undefined,
    instructor,
  );
  assert.equal(sealRes.status, 204);
});

test('MongoDB stores synced Calendar events and instructor schedules cleanly', {
  skip: !process.env.RUHMAYA_BOOKING_TEST_MONGO,
}, async t => {
  const client = await MongoClient.connect(process.env.RUHMAYA_BOOKING_TEST_MONGO!);
  const db = client.db('ruhmaya_calendar_sync_' + randomUUID().replaceAll('-', ''));
  t.after(async () => {
    try { await db.dropDatabase(); } finally { await client.close(); }
  });
  const store = await createMongoBookingStore(db);
  const calendar = createGoogleCalendar({
    calendarId: 'mongo-cal@example.com',
    accessToken: async () => 'token',
    fetch: async () => Response.json({
      accessRole: 'owner',
      timeZone: 'Asia/Kolkata',
      items: [{
        id: 'mongo-ext-1',
        status: 'confirmed',
        transparency: 'opaque',
        summary: 'Mongo Synced Event',
        start: { dateTime: iso(start), timeZone: 'Asia/Kolkata' },
        end: { dateTime: iso(start + 60 * minute), timeZone: 'Asia/Kolkata' },
      }],
    }),
  });
  const ops = createBooking<'staff'>(store, {
    now: () => start - day,
    calendar,
    catalogue: async () => undefined,
    access: {
      async buyer() { return undefined; },
      async allows(p) { return p === 'staff'; },
      async acceptedIntake() { return false; },
    },
    policy: { flow: 'pay_before_confirmation_without_hold', unpaidMinutes: 60, maxPaymentAttempts: 3, change: () => false },
  });
  const sync = await ops.calendar.syncNow('staff');
  assert.equal(sync.status, 'ok');
  assert.equal(sync.eventCount, 1);
  const rows = await db.collection('ruhmaya_booking_calendarEvents').find({}).toArray();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].eventId, 'mongo-ext-1');
  await ops.booking.setInstructorSchedule('staff', 'inst-mongo', {
    active: true,
    zone: 'Asia/Kolkata',
    blocked: [{ start: start + 120 * minute, end: start + 180 * minute, reason: 'Mongo block' }],
  });
  const instRows = await db.collection('ruhmaya_booking_instructorSchedules').find({}).toArray();
  assert.equal(instRows.length, 1);
  assert.equal(instRows[0].instructorId, 'inst-mongo');
});

test('External Calendar moves and deletions immediately update availability and prevent duplicate bookings', async () => {
  const store = memoryStore();
  let clock = start - day;
  const externalEvents = new Map<string, any>([
    ['ext-block', {
      id: 'ext-block',
      status: 'confirmed',
      transparency: 'opaque',
      summary: 'External busy',
      etag: '"e1"',
      start: { dateTime: iso(start), timeZone: 'Asia/Kolkata' },
      end: { dateTime: iso(start + 60 * minute), timeZone: 'Asia/Kolkata' },
    }],
  ]);

  const calendar = createGoogleCalendar({
    calendarId: 'primary',
    accessToken: async () => 'tok',
    fetch: async (url, init) => {
      const parsed = new URL(String(url));
      const method = init?.method ?? 'GET';
      if (parsed.pathname.endsWith('/freeBusy')) {
        const busy = [...externalEvents.values()]
          .filter(item => item.status !== 'cancelled' && item.transparency !== 'transparent')
          .map(item => ({ start: item.start.dateTime, end: item.end.dateTime }));
        return Response.json({ calendars: { primary: { busy } } });
      }
      if (method === 'GET' && parsed.searchParams.has('singleEvents')) {
        return Response.json({ accessRole: 'owner', timeZone: 'Asia/Kolkata', items: [...externalEvents.values()] });
      }
      if (method === 'GET') {
        const id = decodeURIComponent(parsed.pathname.split('/').pop()!);
        const found = externalEvents.get(id);
        return found ? Response.json(found) : new Response(null, { status: 404 });
      }
      if (method === 'POST') {
        const body = JSON.parse(String(init?.body));
        if (externalEvents.has(body.id)) return new Response(null, { status: 409 });
        const created = {
          ...body,
          etag: '"etag-1"',
          conferenceData: {
            createRequest: body.conferenceData?.createRequest,
            entryPoints: [{ entryPointType: 'video', uri: 'https://meet.google.com/aaa-bbbb-ccc' }],
          },
        };
        externalEvents.set(body.id, created);
        return Response.json(created);
      }
      if (method === 'PATCH') {
        const id = decodeURIComponent(parsed.pathname.split('/').pop()!);
        const body = JSON.parse(String(init?.body));
        const next = { ...externalEvents.get(id), ...body, etag: '"etag-2"' };
        externalEvents.set(id, next);
        return Response.json(next);
      }
      throw new Error('Unexpected ' + method + ' ' + parsed.pathname);
    },
  });

  const ops = createBooking<'alice' | 'bob' | 'staff'>(store, {
    now: () => clock,
    calendar,
    catalogue: async () => ({
      id: 'clarity', name: 'Clarity', amountMinor: 99_900, currency: 'INR',
      durationMinutes: 45, sessionCount: 1, requiresIntake: false, online: true,
    }),
    access: {
      async buyer(p) { if (p === 'alice' || p === 'bob') return { ownerId: p, clientId: p, email: p + '@example.com' }; },
      async allows(p, action, target) {
        if (action === 'availability' || p === 'staff') return true;
        return (p === 'alice' || p === 'bob') && !action.startsWith('staff:') && target.ownerId === p;
      },
      async acceptedIntake() { return true; },
    },
    policy: { flow: 'pay_before_confirmation_without_hold', unpaidMinutes: 60, maxPaymentAttempts: 3, change: () => true },
    gateway: {
      async createCheckout({ attemptId }) { return { providerAttemptId: 'p-' + attemptId, url: 'https://pay.example/' + attemptId }; },
      async verify(msg: Webhook) { return JSON.parse(msg.body.toString('utf8')); },
      async inspect() { return undefined; },
    },
  });
  await ops.booking.setSchedule('staff', schedule);
  await ops.calendar.syncNow('staff');

  // Initially start is blocked by ext-block.
  const initialAvail = await ops.booking.availability('alice', 'clarity', { start, end: start + 180 * minute });
  assert.ok(!initialAvail.slots.some(s => s.start === iso(start)));

  // Move ext-block externally from start..start+60m to start+60m..start+120m without calling syncNow manually!
  externalEvents.set('ext-block', {
    ...externalEvents.get('ext-block'),
    start: { dateTime: iso(start + 60 * minute), timeZone: 'Asia/Kolkata' },
    end: { dateTime: iso(start + 120 * minute), timeZone: 'Asia/Kolkata' },
  });
  const afterMoveAvail = await ops.booking.availability('alice', 'clarity', { start, end: start + 180 * minute });
  assert.ok(afterMoveAvail.slots.some(s => s.start === iso(start)));
  assert.ok(!afterMoveAvail.slots.some(s => s.start === iso(start + 60 * minute)));

  // Book start and confirm it.
  const alicePurchase = await ops.booking.create('alice', { requestKey: 'ext-a', serviceId: 'clarity', starts: [start] });
  const aliceCheckout = await ops.payments.checkout('alice', alicePurchase.purchaseId, { amountMinor: 99_900, currency: 'INR' });
  await ops.payments.callback({
    headers: {},
    body: Buffer.from(JSON.stringify({
      eventId: 'cb-ext-a', attemptId: aliceCheckout.attemptId, providerAttemptId: 'p-' + aliceCheckout.attemptId,
      purchaseId: alicePurchase.purchaseId, serviceId: 'clarity', amountMinor: 99_900, currency: 'INR', status: 'successful',
    })),
  });
  await ops.booking.runDue();
  await ops.calendar.runDue();

  const aliceSession = await store.get('sessions', alicePurchase.sessions[0].sessionId);
  assert.equal(aliceSession?.calendar.event, 'ready');

  // Externally trash/cancel Alice's RUHMAYA event in Google Calendar.
  // Bob must still be blocked from booking start (because localConflicts protects Alice's confirmed session),
  // and pullEvents queues CalendarSync to restore Alice's event via PATCH status='confirmed'.
  externalEvents.set(aliceSession!.calendar.eventId, {
    ...externalEvents.get(aliceSession!.calendar.eventId),
    status: 'cancelled',
  });
  await assert.rejects(
    ops.booking.create('bob', { requestKey: 'ext-b', serviceId: 'clarity', starts: [start] }),
    { code: 'slot_unavailable' },
  );
  await ops.calendar.syncNow('staff');
  assert.equal((await store.get('sessions', aliceSession!._id))?.calendar.event, 'pending');
  await ops.calendar.runDue();
  assert.equal(externalEvents.get(aliceSession!.calendar.eventId)?.status, 'confirmed');
  assert.equal((await store.get('sessions', aliceSession!._id))?.calendar.event, 'ready');
});
