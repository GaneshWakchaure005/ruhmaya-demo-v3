import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import type { Server } from 'node:http';
import { MongoClient } from 'mongodb';
import { createRecordingConsentFeature } from '../src/recording-consent/routes.js';
import { RecordingConsentStore } from '../src/recording-consent/store.js';
import { createRuhmayaApp } from '../src/ruhmaya/app.js';
import type { RuhmayaOptions } from '../src/ruhmaya/app.js';
import type { Principal } from '../src/ruhmaya/access.js';
import type { HistorySources } from '../src/ruhmaya/history.js';
import { Problem } from '../src/ruhmaya/http.js';
import { createRuhmayaIntakeForm } from '../src/ruhmaya/intake-form.js';
import { Records } from '../src/ruhmaya/records.js';
import { hashStaffPassword } from '../src/ruhmaya/staff.js';
import { loadSubmissionPolicy } from '../src/ruhmaya/submissions.js';

const password = 'a test password used only in this fixture';
const identities = hashStaffPassword(password).then(passwordHash => JSON.stringify([
  { id: 'owner', role: 'owner', username: 'owner', passwordHash },
  { id: 'assigned', role: 'instructor', username: 'assigned', passwordHash },
  { id: 'outsider', role: 'instructor', username: 'outsider', passwordHash }
]));
const fixtureForm = {
  serviceId: 'clarity', version: 'fixture-v1', consent: 'Fixture consent.',
  questions: [
    { id: 'goal', label: 'What would you like to discuss?', type: 'text', maxLength: 300, required: true },
    { id: 'contacted', label: 'Previously contacted', type: 'boolean', required: false }
  ]
};
const validIntake = { serviceId: 'clarity', formVersion: 'fixture-v1', consent: true, answers: { goal: 'Fixture appointment goal.', contacted: false } };
const validEnquiry = { name: 'Example Name', email: 'visitor@example.test', areaOfInterest: 'General enquiry', message: 'A fixture enquiry.' };
const submissionPolicy = JSON.stringify({
  enquiryInbox: 'staff@example.test', intakeInbox: 'staff@example.test', intakeForms: [fixtureForm],
  intakeRetention: { days: 10, ownerDeletion: true }, enquiryRetention: { days: 10, ownerDeletion: true }
});

async function fixture(t: TestContext, options: RuhmayaOptions = {}) {
  const application = await createRuhmayaApp({
    ...options,
    env: { BRAINER_MODE: 'memory', RUHMAYA_STAFF_ACCOUNTS: await identities, ...options.env }
  });
  const server: Server = application.app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve, reject) => server.once('listening', resolve).once('error', reject));
  const address = server.address();
  assert(address && typeof address === 'object');
  const origin = 'http://127.0.0.1:' + address.port;
  let closing: Promise<void> | undefined;
  const close = () => closing ??= new Promise<void>(resolve => server.close(() => resolve())).then(() => application.close());
  t.after(close);

  function call(path: string, method = 'GET', body?: unknown, cookie?: string, headers?: HeadersInit) {
    const combined = new Headers(headers);
    if (cookie) combined.set('cookie', cookie);
    if (body !== undefined) combined.set('content-type', 'application/json');
    return fetch(origin + path, { method, body: body === undefined ? undefined : JSON.stringify(body), headers: combined, redirect: 'manual' });
  }

  async function signIn(username: string) {
    const response = await call('/api/staff/session', 'POST', { username, password });
    assert.equal(response.status, 200);
    const cookie = response.headers.get('set-cookie');
    assert(cookie?.includes('HttpOnly') && cookie.includes('SameSite=Lax'));
    return cookie.split(';', 1)[0];
  }

  return { ...application, origin, call, signIn, close };
}

test('public catalogue and health stay open while staff sessions protect both Brainer mounts', async t => {
  const { call, signIn } = await fixture(t);
  assert.equal((await call('/healthz')).status, 200);
  assert.equal((await call('/api/public/services')).status, 200);
  assert.equal((await call('/api/configuration')).status, 401);
  assert.equal((await call('/brainer/api/health')).status, 401);
  assert.equal((await call('/api/owner/services')).status, 401);
  const browser = await call('/brainer/', 'GET', undefined, undefined, { Accept: 'text/html' });
  assert.equal(browser.status, 401);
  assert.equal(browser.headers.get('location'), null);
  assert.equal((await browser.json()).error.code, 'UNAUTHENTICATED');
  assert.equal((await call('/api/staff/session', 'POST', { username: 'owner', password: 'incorrect' })).status, 401);
  const { cookie, instructor } = { cookie: await signIn('owner'), instructor: await signIn('outsider') };
  assert.equal((await call('/auth/staff/sign-in', 'GET', undefined, cookie)).status, 404);
  assert.deepEqual(await (await call('/api/staff/session', 'GET', undefined, cookie)).json(), { kind: 'staff', id: 'owner', role: 'owner' });
  assert.equal((await call('/api/configuration', 'GET', undefined, cookie)).status, 200);
  assert.equal((await call('/brainer/api/configuration', 'GET', undefined, cookie)).status, 200);
  assert.equal((await call('/api/configuration', 'GET', undefined, instructor)).status, 403);
  const settings = await (await call('/brainer/api/configuration', 'GET', undefined, cookie)).json();
  const update = { expectedVersion: settings._id, configuration: { ...settings.value, monthlyBudgetUsd: 5 } };
  assert.equal((await call('/brainer/api/configuration', 'PUT', update, cookie, { Origin: 'https://wrong.example' })).status, 403);
  assert.equal((await call('/brainer/api/configuration', 'PUT', update, cookie)).status, 200);
  const versions = await (await call('/brainer/api/configuration/history', 'GET', undefined, cookie)).json();
  assert.equal(versions[0].actor, 'owner');
  assert.equal((await call('/api/staff/session', 'DELETE', undefined, cookie)).status, 204);
  assert.equal((await call('/api/configuration', 'GET', undefined, cookie)).status, 401);
});

test('RUHMAYA shell deep links use separate assets and client identity requires the approved adapter', async t => {
  const applicationDirectory = await mkdtemp(join(tmpdir(), 'ruhmaya-web-'));
  t.after(() => rm(applicationDirectory, { recursive: true, force: true }));
  await mkdir(join(applicationDirectory, 'assets'));
  await writeFile(join(applicationDirectory, 'ruhmaya.html'), '<title>RUHMAYA fixture</title>');
  await writeFile(join(applicationDirectory, 'assets', 'app.js'), 'export {};');
  const clientId = randomUUID();
  const { call, signIn } = await fixture(t, {
    applicationDirectory,
    clients: {
      actions: ['history:read'],
      browser: { signInPath: '/identity/client', signInBeforeIntake: true },
      async authenticate(req) {
        if (req.get('cookie') === 'test-client-session=verified') return { kind: 'client', id: clientId };
      }
    }
  });
  for (const url of ['/', '/intake/clarity', '/owner/intakes/' + randomUUID(), '/client/history']) {
    const page = await call(url);
    assert.equal(page.status, 200);
    assert.match(await page.text(), /RUHMAYA fixture/);
    assert.equal(page.headers.get('cache-control'), 'no-store');
  }
  assert.equal((await call('/_ruhmaya/assets/app.js')).status, 200);
  assert.equal((await call('/_ruhmaya/ruhmaya.html')).status, 401);
  assert.equal((await call('/brainer/')).status, 401);
  assert.equal((await call('/api/owner/intakes')).status, 401);
  assert.equal((await call('/api/staff/session', 'GET', undefined, 'test-client-session=verified')).status, 401);
  assert.equal((await call('/api/client/session', 'GET', undefined, await signIn('owner'))).status, 401);
  assert.equal((await call('/api/public/intake', 'POST', validIntake)).status, 401);
  assert.deepEqual(await (await call('/api/public/client-access')).json(), {
    signInPath: '/identity/client', signInBeforeIntake: true
  });
  const client = await call('/api/client/session', 'GET', undefined, 'test-client-session=verified');
  assert.equal(client.headers.get('cache-control'), 'private, no-store');
  assert.deepEqual(await client.json(), { kind: 'client', id: clientId });
});

test('authorised catalogue edit changes the next public read and quote', async t => {
  const { call, signIn, services } = await fixture(t);
  const initial = await (await call('/api/public/services')).json();
  assert.deepEqual(initial.map((row: { id: string; amountMinor: number }) => [row.id, row.amountMinor]), [
    ['clarity-online', 99_900], ['clarity-in-person', 120_000], ['self-discovery-online', 399_900],
    ['self-discovery-in-person', 399_900], ['progress-online', 119_900], ['progress-in-person', 140_000]
  ]);
  assert.equal(initial[0].durationMinutes, 45);
  assert.equal(initial[2].sessionCount, 4);
  assert.equal(initial[2].programmeWeeks, 4);
  assert.equal(initial[2].durationMinutes, 45);
  assert.equal(initial[4].priceBasis, 'session');
  assert(initial.every((row: { schedulingEligible: boolean }) => row.schedulingEligible));
  const path = '/api/owner/services/clarity-online';
  const update = { amountMinor: 109_900, description: 'Updated clarity description.' };
  assert.equal((await call(path, 'PATCH', update)).status, 401);
  assert.equal((await call(path, 'PATCH', update, await signIn('outsider'))).status, 403);
  const owner = await signIn('owner');
  assert.equal((await call(path, 'PATCH', { amountMinor: -1 }, owner)).status, 400);
  assert.equal((await call(path, 'PATCH', update, owner)).status, 200);
  assert.equal((await (await call('/api/public/services/clarity-online')).json()).description, update.description);
  assert.equal((await services.catalogue.quote('clarity')).amountMinor, update.amountMinor);
});

test('intake and enquiries are saved before failed email and reflection fields are rejected', async t => {
  const notified: { submissionId: string; recipient: string }[] = [];
  let existsBeforeEmail: (kind: 'intake' | 'enquiry', id: string) => Promise<unknown>;
  const { call, signIn, services } = await fixture(t, {
    env: { RUHMAYA_SUBMISSION_POLICY: submissionPolicy },
    email: {
      async submit(notice) {
        assert(await existsBeforeEmail(notice.kind, notice.submissionId));
        notified.push(notice);
        throw new Error('Fixture delivery failure');
      },
      async status() { return undefined; }
    }
  });
  const system: Principal = { kind: 'staff', id: 'owner', role: 'owner' };
  existsBeforeEmail = (kind, id) => services.submissions.readForStaff(system, kind, id);
  const owner = await signIn('owner');
  const badEnquiry = await call('/api/public/enquiries', 'POST', { ...validEnquiry, email: 'bad', name: '' });
  assert.equal(badEnquiry.status, 400);
  assert.deepEqual((await badEnquiry.json()).error.issues.map((issue: { path: string }) => issue.path), ['name', 'email']);
  const badIntake = await call('/api/public/intake', 'POST', { ...validIntake, answers: { reflectionEntry: 'private', goal: '' } });
  assert.equal(badIntake.status, 400);
  assert.deepEqual((await badIntake.json()).error.issues.map((issue: { path: string }) => issue.path), ['answers.goal', 'answers.reflectionEntry']);
  const missingConsent = await call('/api/public/intake', 'POST', { ...validIntake, consent: false });
  assert.equal((await missingConsent.json()).error.issues[0].path, 'consent');
  assert.equal((await call('/api/public/intake/progress')).status, 503);
  assert.equal((await call('/api/public/reflections', 'POST', { entry: 'private' })).status, 404);
  assert.equal((await call('/api/reflections', 'POST', { entry: 'private' }, owner)).status, 404);
  const enquiries = await call('/api/public/enquiries', 'POST', validEnquiry);
  assert.equal(enquiries.status, 201);
  const { enquiryId } = await enquiries.json();
  const intake = await call('/api/public/intake', 'POST', validIntake);
  assert.equal(intake.status, 201);
  const { intakeId, receiptToken } = await intake.json();
  const ref = await services.submissions.resolveAccepted({ intakeId, serviceId: 'clarity', receiptToken });
  assert(ref.clientId);
  await assert.rejects(services.submissions.resolveAccepted({ intakeId, serviceId: 'self-discovery', receiptToken }), /Access denied/);
  await assert.rejects(services.submissions.resolveAccepted({ intakeId, serviceId: 'clarity', receiptToken: 'a'.repeat(64) }), /Access denied/);
  assert.deepEqual(notified.map(notice => [notice.submissionId, notice.recipient]), [[enquiryId, 'staff@example.test'], [intakeId, 'staff@example.test']]);
  assert.equal((await call('/api/public/enquiries/' + enquiryId)).status, 404);
  assert.equal((await call('/api/owner/enquiries')).status, 401);
  const savedEnquiry = await (await call('/api/owner/enquiries/' + enquiryId, 'GET', undefined, owner)).json();
  assert.equal(savedEnquiry.delivery.state, 'failed');
  assert.equal(savedEnquiry.message, validEnquiry.message);
  const path = '/api/owner/intakes/' + intakeId;
  const savedIntake = await (await call(path, 'GET', undefined, owner)).json();
  assert.equal(savedIntake.delivery.state, 'failed');
  assert.equal(savedIntake.receiptDigest, undefined);
  assert.equal(savedIntake.consent.wording, fixtureForm.consent);
  assert.equal((await call(path, 'DELETE', undefined, owner)).status, 204);
  assert.equal((await call(path, 'GET', undefined, owner)).status, 404);
  await assert.rejects(services.submissions.resolveAccepted({ intakeId, serviceId: 'clarity', receiptToken }), /Access denied/);
});

test('enquiries reject invalid names and areas of interest with field-specific messages', async t => {
  const { call, signIn } = await fixture(t);
  const owner = await signIn('owner');
  const nameInvalid = 'Enter a name using letters, spaces, hyphens, or apostrophes.';
  const interestInvalid = 'Enter an area of interest that includes letters and uses common punctuation.';
  const consecutiveSpaces = 'Multiple consecutive spaces are not allowed';
  const cases = [
    [{ name: ' \t\u00a0 ', areaOfInterest: ' \t\n ' }, ['Enter your name.', 'Enter an area of interest.']],
    [{ name: 'o          m', areaOfInterest: 'N          ashik' }, [consecutiveSpaces, consecutiveSpaces]],
    [{ name: 'Anne\t\u00a0Marie', areaOfInterest: 'Workshop\u00a0 group session' }, [consecutiveSpaces, consecutiveSpaces]],
    [{ name: '  Anne Marie', areaOfInterest: 'Group session  ' }, [consecutiveSpaces, consecutiveSpaces]],
    [{ name: '12345', areaOfInterest: '1242.=======' }, [nameInvalid, interestInvalid]],
    [{ name: 'Jane@Doe', areaOfInterest: '$232@uued' }, [nameInvalid, interestInvalid]],
    [{ name: 'Anne2', areaOfInterest: '123 / 456' }, [nameInvalid, interestInvalid]],
    [{ name: "--’--", areaOfInterest: '?! / &++' }, [nameInvalid, interestInvalid]],
    [{ name: 'A'.repeat(201), areaOfInterest: 'A'.repeat(201) },
      ['Name must be 200 characters or fewer.', 'Area of interest must be 200 characters or fewer.']]
  ] as const;
  for (const [input, messages] of cases) {
    const response = await call('/api/public/enquiries', 'POST', { ...validEnquiry, ...input });
    assert.equal(response.status, 400, JSON.stringify(input));
    const { error } = await response.json();
    assert.equal(error.code, 'VALIDATION');
    assert.deepEqual(error.issues.map(({ path, message }: { path: string; message: string }) => [path, message]), [
      ['name', messages[0]], ['areaOfInterest', messages[1]]
    ]);
  }
  const records = await (await call('/api/owner/enquiries', 'GET', undefined, owner)).json();
  assert.deepEqual(records.items, []);
});

test('enquiries preserve Unicode names and free-text interests with single spaces', async t => {
  const { call, signIn } = await fixture(t);
  const owner = await signIn('owner');
  const cases = [
    [" Jose\u0301ne\u2011Marie\u00a0O’Connor ", ' Workshop / group session (2026) & Q&A ',
      'Jose\u0301ne\u2011Marie O’Connor', 'Workshop / group session (2026) & Q&A'],
    [" आशा 李 D'Arcy-Smith ", ' आत्म-खोज、 1:1 ', "आशा 李 D'Arcy-Smith", 'आत्म-खोज、 1:1'],
    [" 'Ana ", ' Pricing for 1:1 sessions (under ₹2,000) ', "'Ana", 'Pricing for 1:1 sessions (under ₹2,000)'],
    [' A ' + 'B'.repeat(198), ' 1:1 ' + 'A'.repeat(196),
      'A ' + 'B'.repeat(198), '1:1 ' + 'A'.repeat(196)]
  ];
  for (const [name, areaOfInterest, savedName, savedInterest] of cases) {
    const response = await call('/api/public/enquiries', 'POST', { ...validEnquiry, name, areaOfInterest });
    assert.equal(response.status, 201);
    const { enquiryId, status } = await response.json();
    assert.equal(status, 'accepted');
    const record = await (await call('/api/owner/enquiries/' + enquiryId, 'GET', undefined, owner)).json();
    assert.equal(record.name, savedName);
    assert.equal(record.areaOfInterest, savedInterest);
  }
});

test('unapproved client access and intake are disabled in the normal host', async t => {
  const { call } = await fixture(t);
  assert.equal((await call('/api/client/clients/' + randomUUID() + '/history')).status, 404);
  assert.equal((await call('/api/public/intake/clarity')).status, 503);
  assert.equal((await call('/api/public/intake', 'POST', validIntake)).status, 503);
  assert.equal((await call('/api/public/booking/availability/clarity')).status, 404);
  assert.equal((await call('/api/public/aladin/visitor', 'POST', { question: 'Clarity' })).status, 404);
});

test('history shows four appointments and source corrections under current permissions', async t => {
  const clientId = randomUUID();
  const otherId = randomUUID();
  const purchaseId = randomUUID();
  const sessions = Array.from({ length: 4 }, (_, i) => ({
    clientId, purchaseId, sessionId: randomUUID(), serviceId: 'self-discovery' as const,
    startsAt: new Date(Date.UTC(2027, 0, 1 + 7 * i)).toISOString(), timeZone: 'Asia/Kolkata', status: 'confirmed'
  }));
  const payments = [{ clientId, purchaseId, paymentId: randomUUID(), amountMinor: 399_900, currency: 'INR', status: 'pending' }];
  const summaries = [
    { clientId, sessionId: sessions[0].sessionId, summaryId: randomUUID(), status: 'ready', keyPoints: ['A previous summary.'], nextSteps: [], updatedAt: 100 },
    { clientId: otherId, sessionId: sessions[1].sessionId, summaryId: randomUUID(), status: 'ready', keyPoints: ['Other client data.'], nextSteps: [], updatedAt: 100 }
  ];
  const history: HistorySources = {
    bookings: async () => sessions,
    payments: async () => payments,
    summaries: async () => summaries,
    recordings: async () => [{ clientId, sessionId: sessions[0].sessionId, recordingId: 'recording-id', status: 'ready' }],
    followUps: async () => [{ clientId, sessionId: sessions[0].sessionId, followUpId: 'f1', status: 'pending', pending: true, nextStep: 'Agree a date.' }]
  };
  const { call, signIn, services } = await fixture(t, {
    env: { RUHMAYA_SUBMISSION_POLICY: submissionPolicy }, history,
    clients: {
      actions: ['history:read', 'booking:read', 'summary:read', 'preference:write'],
      authenticate: async req => req.get('authorization') === 'Fixture client' ? { kind: 'client', id: clientId } : undefined
    }
  });
  await services.access.registerClient(clientId);
  await services.access.registerClient(otherId);
  await services.submissions.acceptIntake(validIntake, { kind: 'client', id: clientId });
  const owner = await signIn('owner');
  const instructor = await signIn('assigned');
  const outsider = await signIn('outsider');
  const path = '/api/owner/clients/' + clientId;
  assert.equal((await call(path + '/assignment', 'PUT', { instructorId: 'assigned' }, owner)).status, 200);
  const readStaff = () => call(path + '/history', 'GET', undefined, instructor);
  const first = await (await readStaff()).json();
  assert.equal(first.sessions.length, 4);
  assert.equal(first.sessions[0].pendingNextSteps[0].nextStep, 'Agree a date.');
  assert.equal(first.sessions[1].summary, null);
  assert.equal(first.intake[0].answers.goal, validIntake.answers.goal);
  assert.equal(first.payments[0].status, 'pending');
  assert.equal((await call(path + '/history', 'GET', undefined, outsider)).status, 403);
  assert.equal((await call(path + '/preferences', 'PUT', { key: 'communication', value: 'Email', sourceRef: 'intake-v1' }, instructor)).status, 200);
  await services.context.setObservation({
    kind: 'delegated', actor: { kind: 'staff', id: 'assigned', role: 'instructor' },
    workflowId: 'follow-up', grants: [{ action: 'observation:write', clientId }]
  }, clientId, { key: 'communication', value: 'AI observation', inferenceId: 'inference-1' });
  payments[0].status = 'successful';
  sessions[1].startsAt = '2027-01-09T00:00:00.000Z';
  summaries[0].keyPoints = ['Corrected summary.'];
  const second = await (await readStaff()).json();
  assert.equal(second.sessions[1].startsAt, sessions[1].startsAt);
  assert.deepEqual(second.sessions[0].summary.keyPoints, ['Corrected summary.']);
  assert.equal(second.payments[0].status, 'successful');
  assert.equal(second.preferences.find((row: { source: { kind: string } }) => row.source.kind === 'ai').source.inferenceId, 'inference-1');
  assert.equal(second.preferences.find((row: { source: { kind: string } }) => row.source.kind === 'explicit').source.sourceRef, 'intake-v1');
  const clientHeaders = { Authorization: 'Fixture client' };
  const client = await (await call('/api/client/clients/' + clientId + '/history', 'GET', undefined, undefined, clientHeaders)).json();
  assert.equal(client.intake[0].answers, undefined);
  assert.equal(client.sessions[0].summary, null);
  assert.deepEqual(client.sessions[0].recordings, []);
  assert.deepEqual(client.sessions[0].pendingNextSteps, []);
  assert.equal(client.preferences.length, 1);
  assert.equal((await call('/api/client/clients/' + otherId + '/history', 'GET', undefined, undefined, clientHeaders)).status, 403);
  const delegated: Principal = {
    kind: 'delegated', actor: { kind: 'staff', id: 'assigned', role: 'instructor' },
    workflowId: 'context-agent', grants: [{ action: 'history:read', clientId }]
  };
  const limited = await services.context.read(delegated, clientId);
  assert.equal(limited.sessions.length, 0);
  assert.equal(limited.intake[0].answers, undefined);
  await assert.rejects(services.context.read(delegated, otherId), /Access denied/);
});

test('private chat preserves order and idempotency and checks the live assignment', async t => {
  const clientId = randomUUID();
  const otherId = randomUUID();
  const { call, signIn, services } = await fixture(t, {
    clients: {
      actions: ['chat:read', 'chat:send', 'history:read'],
      authenticate: async req => {
        if (req.get('authorization') === 'Fixture client') return { kind: 'client', id: clientId };
        if (req.get('authorization') === 'Fixture outsider') return { kind: 'client', id: otherId };
      }
    }
  });
  await services.access.registerClient(clientId);
  await services.access.registerClient(otherId);
  const owner = await signIn('owner');
  const assigned = await signIn('assigned');
  const outsider = await signIn('outsider');
  const ownerPath = '/api/owner/clients/' + clientId;
  const clientPath = '/api/client/clients/' + clientId;
  const auth = { Authorization: 'Fixture client' };
  assert.equal((await call(ownerPath + '/assignment', 'PUT', { instructorId: 'assigned' }, owner)).status, 200);
  const { threadId } = await (await call(clientPath + '/chat', 'GET', undefined, undefined, auth)).json();
  assert(threadId);
  const messages = '/chat/' + threadId + '/messages';
  const payload = { requestId: randomUUID(), text: 'First message' };
  const repeated = await Promise.all([1, 2].map(() => call(clientPath + messages, 'POST', payload, undefined, auth)));
  assert.deepEqual(repeated.map(response => response.status), [201, 201]);
  const repeatedIds = await Promise.all(repeated.map(async response => (await response.json()).messageId));
  assert.equal(repeatedIds[0], repeatedIds[1]);
  assert.equal((await call(clientPath + messages, 'POST', { ...payload, text: 'Different' }, undefined, auth)).status, 409);
  assert.equal((await call(ownerPath + messages, 'POST', { requestId: randomUUID(), text: 'Second message' }, assigned)).status, 201);
  const history = await (await call(ownerPath + messages, 'GET', undefined, assigned)).json();
  assert.deepEqual(history.items.map((row: { text: string }) => row.text), ['First message', 'Second message']);
  assert.equal((await call(ownerPath + messages, 'GET', undefined, outsider)).status, 403);
  assert.equal((await call(clientPath + messages, 'POST', { requestId: randomUUID(), text: 'Other' }, undefined, { Authorization: 'Fixture outsider' })).status, 403);
  assert.equal((await (await call(clientPath + '/history', 'GET', undefined, undefined, auth)).json()).thread.threadId, threadId);
  assert.equal((await call(ownerPath + '/assignment', 'PUT', { instructorId: 'outsider' }, owner)).status, 200);
  assert.equal((await call(ownerPath + messages, 'GET', undefined, assigned)).status, 403);
  assert.equal((await call(ownerPath + messages, 'GET', undefined, outsider)).status, 403);
  const next = await (await call(clientPath + '/chat', 'GET', undefined, undefined, auth)).json();
  assert.notEqual(next.threadId, threadId);
  const nextHistory = await (await call(clientPath + '/chat/' + next.threadId + '/messages', 'GET', undefined, undefined, auth)).json();
  assert.deepEqual(nextHistory.items, []);
});

const mongoUri = process.env.RUHMAYA_TEST_MONGODB_URI;
test('manual Meet consent runs only in local development and simulates both roles without Booking', async t => {
  const env = {
    NODE_ENV: 'development',
    RUHMAYA_MEET_CLIENT_ID: 'test-app',
    RUHMAYA_MEET_CLIENT_SECRET: 'test-secret',
    RUHMAYA_MEET_REFRESH_TOKEN: 'test-refresh',
    RUHMAYA_MEET_TEST_LINK: 'https://meet.google.com/aaa-bbbb-ccc',
    RUHMAYA_MEET_TEST_CLIENT_GOOGLE_USER_ID: 'users/1',
    RUHMAYA_MEET_TEST_INSTRUCTOR_GOOGLE_USER_ID: 'users/2'
  };
  const path = '/api/owner/recording-consent/test';
  const disabled = await fixture(t, { env: { ...env, NODE_ENV: 'test' } });
  const disabledOwner = await disabled.signIn('owner');
  assert.equal((await disabled.call(path, 'GET', undefined, disabledOwner)).status, 404);
  assert.equal((await disabled.call(path + '/client', 'PUT', { consent: true }, disabledOwner)).status, 404);

  let connected = [{ signedinUser: { user: 'users/1' } }, { signedinUser: { user: 'users/2' } }] as object[];
  let conferenceActive = true;
  let rosterUnavailable = false;
  let rosterReads = 0;
  const realFetch = fetch;
  t.mock.method(globalThis, 'fetch', async (input: string, init?: RequestInit) => {
    const url = new URL(input);
    if (url.hostname === '127.0.0.1') return realFetch(input, init);
    if (url.hostname === 'oauth2.googleapis.com') return Response.json({ access_token: 'test-token', expires_in: 3600 });
    assert.equal(url.hostname, 'meet.googleapis.com');
    if (url.pathname === '/v2/spaces/aaa-bbbb-ccc') {
      return Response.json({
        name: 'spaces/test', activeConference: conferenceActive ? { conferenceRecord: 'conferenceRecords/test' } : undefined
      });
    }
    assert.equal(url.pathname, '/v2/conferenceRecords/test/participants');
    assert.equal(url.searchParams.get('filter'), 'latest_end_time IS NULL');
    rosterReads++;
    if (rosterUnavailable) return new Response(null, { status: 503 });
    return Response.json({ participants: connected.map((person, index) => ({
      name: 'conferenceRecords/test/participants/p' + index, ...person
    })) });
  });
  const host = await fixture(t, { env });
  const owner = await host.signIn('owner');
  const instructor = await host.signIn('assigned');
  const read = async () => {
    const response = await host.call(path, 'GET', undefined, owner);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'private, no-store');
    return response.json();
  };
  const write = async (role: string, consent: boolean) => {
    const response = await host.call(path + '/' + role, 'PUT', { consent }, owner);
    assert.equal(response.status, 200);
    return response.json();
  };

  assert.equal((await host.call(path)).status, 401);
  assert.equal((await host.call(path + '/client', 'PUT', { consent: true }, instructor)).status, 403);
  assert.equal((await host.call(path + '/other', 'PUT', { consent: true }, owner)).status, 400);
  assert.equal((await host.call(path + '/client', 'PUT', { consent: true }, owner, { Origin: 'https://other.example' })).status, 403);
  const pending = await read();
  assert.equal(pending.client.status, 'pending');
  assert.equal(pending.canRecord, false);
  assert.equal(pending.conferenceId, 'conferenceRecords/test');
  assert.equal(pending.clientConnected, true);
  assert.equal(pending.instructorConnected, true);
  assert.equal(rosterReads, 1);

  conferenceActive = false;
  const ended = await read();
  assert.equal(ended.conferenceId, null);
  assert.equal(ended.clientConnected, false);
  assert.equal(ended.instructorConnected, false);
  assert.equal(ended.bothConnected, false);
  assert.equal(ended.canRecord, false);

  conferenceActive = true;
  const expected = connected;
  connected = [];
  const empty = await read();
  assert.equal(empty.conferenceId, pending.conferenceId);
  assert.equal(empty.clientConnected, false);
  assert.equal(empty.instructorConnected, false);
  assert.equal(empty.hasUnexpectedParticipant, false);
  connected = expected;

  const checksBeforeWrite = rosterReads;
  assert.equal((await write('client', true)).canRecord, false);
  assert.equal(rosterReads, checksBeforeWrite);
  assert.equal((await write('instructor', true)).canRecord, true);

  const instructorAccount = connected.pop()!;
  const disconnected = await read();
  assert.equal(disconnected.bothConnected, false);
  assert.equal(disconnected.clientConnected, true);
  assert.equal(disconnected.instructorConnected, false);
  assert.equal(disconnected.canRecord, false);
  connected.push(instructorAccount);
  assert.equal((await read()).canRecord, true);
  connected.push({ anonymousUser: { displayName: 'Guest' } });
  const withGuest = await read();
  assert.equal(withGuest.bothConnected, true);
  assert.equal(withGuest.hasUnexpectedParticipant, true);
  assert.equal(withGuest.canRecord, false);
  connected.pop();
  assert.equal((await read()).canRecord, true);

  rosterUnavailable = true;
  const withdrawal = await write('client', false);
  assert.equal(withdrawal.client.status, 'withdrawn');
  assert.equal(typeof withdrawal.client.withdrawnAt, 'number');
  assert.equal(withdrawal.canRecord, false);
  const unavailable = await read();
  assert.equal(unavailable.client.status, 'withdrawn');
  assert.equal(unavailable.conferenceId, null);
  assert.equal(unavailable.bothConnected, null);
  assert.equal(unavailable.canRecord, false);
  const headers = { 'X-Recording-Consent-Session': withdrawal.sessionId };
  assert.equal((await host.call(path + '/client', 'PUT', { consent: true }, owner, headers)).status, 409);
  assert.equal((await read()).client.status, 'withdrawn');
  const restarted = await fixture(t, { env });
  const restartedOwner = await restarted.signIn('owner');
  const fresh = await (await restarted.call(path, 'GET', undefined, restartedOwner)).json();
  assert.notEqual(fresh.sessionId, withdrawal.sessionId);
  assert.equal((await restarted.call(path + '/client', 'PUT', { consent: true }, restartedOwner, headers)).status, 409);
  assert.equal((await (await restarted.call(path, 'GET', undefined, restartedOwner)).json()).client.status, 'pending');
});

test('recording consent requires both decisions and fresh presence, with withdrawal and session-scoped permissions', async t => {
  const [clientId, otherClientId, sessionId, otherSessionId] = Array.from({ length: 4 }, () => randomUUID());
  const start = '2027-01-04T04:30:00.000Z';
  const end = '2027-01-04T05:30:00.000Z';
  let roster = { bothConnected: true, hasUnexpectedParticipant: false };
  let presenceUnavailable = false;
  let reads = 0;
  let beforePresence: (() => Promise<void>) | undefined;
  let appointmentStatus: 'confirmed' | 'cancelled' = 'confirmed';
  const host = await fixture(t, {
    clients: {
      actions: ['booking:read'],
      async authenticate(req) {
        const id = req.get('authorization') === 'Fixture client' ? clientId : otherClientId;
        if (req.get('authorization')) return { kind: 'client', id };
      }
    },
    features: services => [createRecordingConsentFeature(services, {
      async session(_principal, id) {
        return { sessionId: id, clientId, purchaseId: randomUUID(), revision: 1, start, end, zone: 'UTC',
          status: appointmentStatus, eventStatus: 'ready', meetStatus: 'ready' };
      }
    }, new RecordingConsentStore(new Records(services.db)), async () => {
      reads++;
      await beforePresence?.();
      if (presenceUnavailable) throw new Problem(503, 'MEET_API_UNAVAILABLE', 'Unavailable');
      return roster;
    })]
  });
  await host.services.access.registerClient(clientId);
  await host.services.access.registerClient(otherClientId);
  const owner = await host.signIn('owner');
  const instructor = await host.signIn('assigned');
  const outsider = await host.signIn('outsider');
  const suffix = '/recording-consent/sessions/';
  await host.call('/api/owner/clients/' + clientId + '/assignment', 'PUT', { instructorId: 'assigned' }, owner);
  const ownerRoute = '/api/owner' + suffix + sessionId;
  const clientRoute = '/api/client' + suffix + sessionId;
  const clientAuth = { Authorization: 'Fixture client' };
  const write = (consent: boolean) => host.call(clientRoute, 'PUT', { consent }, undefined, clientAuth);
  const read = async (cookie = owner) => {
    const result = await host.call(ownerRoute, 'GET', undefined, cookie);
    assert.equal(result.status, 200);
    assert.equal(result.headers.get('cache-control'), 'private, no-store');
    return result.json();
  };

  assert.equal((await host.call(clientRoute, 'PUT', { consent: true })).status, 401);
  assert.equal((await host.call(clientRoute, 'PUT', { consent: true }, undefined, { Authorization: 'Fixture other' })).status, 403);
  assert.equal((await host.call(ownerRoute, 'PUT', { consent: true }, owner)).status, 403);
  assert.equal((await host.call(ownerRoute, 'PUT', { consent: true }, outsider)).status, 403);
  assert.equal((await host.call(clientRoute, 'PUT', { consent: true, role: 'instructor' }, undefined, clientAuth)).status, 400);
  assert.equal((await host.call(clientRoute, 'PUT', { consent: true }, undefined, { ...clientAuth, Origin: 'https://other.example' })).status, 403);
  assert.equal((await read()).client.status, 'pending');
  assert.equal(reads, 0);

  const first = await (await write(true)).json();
  assert.equal(first.client.status, 'granted');
  assert.equal(typeof first.client.grantedAt, 'number');
  assert.equal(first.instructor.status, 'pending');
  assert.equal(first.canRecord, false);
  assert.equal((await (await write(true)).json()).client.grantedAt, first.client.grantedAt);
  assert.equal(reads, 0);
  const second = await host.call(ownerRoute, 'PUT', { consent: true }, instructor);
  assert.equal(second.status, 200);
  assert.equal((await second.json()).canRecord, true);
  assert.equal((await (await host.call(clientRoute, 'GET', undefined, undefined, clientAuth)).json()).canRecord, true);
  const otherSession = await host.call('/api/owner' + suffix + otherSessionId, 'GET', undefined, owner);
  assert.equal((await otherSession.json()).client.status, 'pending');

  roster = { bothConnected: true, hasUnexpectedParticipant: true };
  const withGuest = await read();
  assert.equal(withGuest.bothConnected, true);
  assert.equal(withGuest.hasUnexpectedParticipant, true);
  assert.equal(withGuest.canRecord, false);
  assert.equal(withGuest.client.status, 'granted');
  assert.equal(withGuest.instructor.status, 'granted');
  roster = { bothConnected: true, hasUnexpectedParticipant: false };
  const afterGuestLeft = await read();
  assert.equal(afterGuestLeft.hasUnexpectedParticipant, false);
  assert.equal(afterGuestLeft.canRecord, true);

  roster = { bothConnected: false, hasUnexpectedParticipant: false };
  assert.equal((await read()).canRecord, false);
  roster = { bothConnected: true, hasUnexpectedParticipant: false };
  assert.equal((await read()).canRecord, true);
  presenceUnavailable = true;
  const outage = await read();
  assert.equal(outage.bothConnected, null);
  assert.equal(outage.hasUnexpectedParticipant, null);
  assert.equal(outage.canRecord, false);
  assert.equal(outage.client.status, 'granted');
  presenceUnavailable = false;

  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  beforePresence = async () => { entered.resolve(); await release.promise; };
  const duringWithdrawal = read();
  await entered.promise;
  try {
    const withdrawal = await write(false);
    assert.equal(withdrawal.status, 200);
    const state = await withdrawal.json();
    assert.equal(state.client.status, 'withdrawn');
    assert.equal(state.client.grantedAt, first.client.grantedAt);
    assert.equal(typeof state.client.withdrawnAt, 'number');
    assert.equal(state.canRecord, false);
  } finally {
    release.resolve();
    beforePresence = undefined;
  }
  assert.equal((await duringWithdrawal).canRecord, false);
  assert.equal((await (await write(true)).json()).canRecord, true);

  appointmentStatus = 'cancelled';
  assert.equal((await read()).canRecord, false);
  assert.equal((await write(true)).status, 409);
  assert.equal((await write(false)).status, 200);
  appointmentStatus = 'confirmed';
  await write(true);
  await host.call('/api/owner/clients/' + clientId + '/assignment', 'PUT', { instructorId: 'outsider' }, owner);
  assert.equal((await host.call(ownerRoute, 'GET', undefined, instructor)).status, 403);
  const reassigned = await read(outsider);
  assert.equal(reassigned.client.status, 'pending');
  assert.equal(reassigned.instructor.status, 'pending');
  assert.equal(reassigned.canRecord, false);
});

test('MongoDB persists parallel session consent decisions and withdrawal across store instances', { skip: !mongoUri }, async t => {
  const client = await MongoClient.connect(mongoUri!);
  const db = client.db('ruhmaya_consent_test_' + randomUUID().replaceAll('-', ''));
  t.after(async () => { try { await db.dropDatabase(); } finally { await client.close(); } });
  const scope = { sessionId: randomUUID(), clientId: randomUUID(), instructorId: 'assigned', assignmentId: randomUUID() };
  const first = new RecordingConsentStore(new Records(db), () => 1000);
  const second = new RecordingConsentStore(new Records(db), () => 2000);
  await Promise.all([first.set(scope, 'client', true), second.set(scope, 'instructor', true)]);
  const persisted = await second.read(scope);
  assert.deepEqual(persisted?.client, { status: 'granted', grantedAt: 1000, withdrawnAt: null });
  assert.deepEqual(persisted?.instructor, { status: 'granted', grantedAt: 2000, withdrawnAt: null });
  await second.set(scope, 'client', false);
  assert.deepEqual((await first.read(scope))?.client, { status: 'withdrawn', grantedAt: 1000, withdrawnAt: 2000 });
  assert.equal(await db.collection('ruhmaya_recording_consents').countDocuments(), 1);
});

test('MongoDB shares Brainer lifecycle and persists staff sessions, catalogue edits and submissions across restarts', { skip: !mongoUri }, async t => {
  const env = {
    BRAINER_MODE: 'production', RUHMAYA_ORIGIN: 'https://ruhmaya.example.test',
    MONGODB_URI: mongoUri, MONGODB_DATABASE: 'ruhmaya_agent1_test_' + randomUUID().replaceAll('-', ''),
    RUHMAYA_SUBMISSION_POLICY: submissionPolicy
  };
  const first = await fixture(t, { env: { ...env, RUHMAYA_SUBMISSION_POLICY: undefined } });
  const owner = await first.signIn('owner');
  assert(owner.startsWith('__Host-ruhmaya_staff='));
  assert.equal((await first.call('/api/owner/services/clarity-online', 'PATCH', { amountMinor: 88_800 }, owner)).status, 200);
  const receipt = await (await first.call('/api/public/enquiries', 'POST', validEnquiry)).json();
  const database = first.services.db;
  assert(database);
  assert.equal(await database.collection('ruhmaya_enquiries').countDocuments(), 1);
  assert((await database.listCollections({}, { nameOnly: true }).toArray()).some(collection => collection.name === 'brainer_requests'));
  assert((await database.collection('ruhmaya_staff_sessions').indexes()).some(index => index.expireAfterSeconds === 0));
  await first.close();
  const restarted = await fixture(t, { env });
  assert.equal((await restarted.call('/api/staff/session', 'GET', undefined, owner)).status, 200);
  assert.equal((await (await restarted.call('/api/public/services/clarity')).json()).amountMinor, 88_800);
  const enquiry = await (await restarted.call('/api/owner/enquiries/' + receipt.enquiryId, 'GET', undefined, owner)).json();
  assert.equal(enquiry.delivery.state, 'unconfigured');
  assert.equal(Date.parse(enquiry.expiresAt), enquiry.createdAt + 10 * 86_400_000);
  assert.equal((await restarted.call('/api/staff/session', 'DELETE', undefined, owner)).status, 204);
  assert.equal((await restarted.call('/api/configuration', 'GET', undefined, owner)).status, 401);
});

test('mounted Booking and Aladin reconcile verified payments, slot conflicts, meeting details and reminders', { skip: !mongoUri }, async t => {
  let now = Date.parse('2027-01-04T01:00:00Z');
  let workflowVersion = 'v1';
  const start = '2027-01-04T04:30:00.000Z';
  const zone = 'Asia/Kolkata';
  const clientId = randomUUID();
  const otherId = randomUUID();
  const meet = 'https://meet.google.com/abc-defg-hij';
  const ownerEmail = 'owner@example.test';
  const mail = new Map<string, { subject: string; text: string; to: string }>();
  const disabledOwner = {
    async outcome() { return undefined; },
    async dispatch() { return { status: 'rejected', code: 'fixture_disabled' } as const; }
  };
  const host = await fixture(t, {
    env: {
      BRAINER_MODE: 'production', RUHMAYA_ORIGIN: 'https://ruhmaya.example.test',
      RUHMAYA_OWNER_EMAIL: ownerEmail, MONGODB_URI: mongoUri,
      MONGODB_DATABASE: 'ruhmaya_agent1_test_' + randomUUID().replaceAll('-', ''),
      RUHMAYA_SUBMISSION_POLICY: submissionPolicy
    },
    clients: {
      actions: ['booking:read', 'booking:change', 'history:read'],
      async authenticate(req) {
        if (req.get('authorization') === 'Fixture buyer') return { kind: 'client', id: clientId };
        if (req.get('authorization') === 'Fixture other buyer') return { kind: 'client', id: otherId };
      }
    },
    booking: {
      now: () => now,
      worker: { pollMs: 15 },
      async approvedEmail(_principal, source, draft) {
        return source.type === 'follow_up' && draft.to === validEnquiry.email && draft.subject === 'Approved follow-up';
      },
      clientEmail: async () => validEnquiry.email,
      calendar: { async busy() { return []; }, async sync() { return { meet: 'ready', joinUrl: meet }; }, async cancel() {} },
      gateway: {
        async createCheckout(quote) { return { providerAttemptId: 'fixture-' + quote.attemptId, url: 'https://checkout.example.test/' + quote.attemptId }; },
        async verify(webhook) {
          if (webhook.headers['x-fixture-signature'] === 'test-signature') return JSON.parse(webhook.body.toString());
        },
        async inspect(quote) { return { ...quote, eventId: 'fixture-correction', status: 'successful', refundedMinor: 100 }; }
      },
      mail: {
        async send(draft) {
          mail.set(draft.id, draft);
          return { providerMessageId: 'fixture-' + draft.id };
        }
      },
      submissionNotice: notice => ({ subject: 'Staff submission', text: notice.ownerPath }),
      policy: {
        flow: 'pay_before_confirmation_without_hold', unpaidMinutes: 60, maxPaymentAttempts: 3, reminderBeforeMinutes: [60],
        change: () => true,
        notices: notice => [{
          recipientKey: 'visitor',
          draft: {
            to: notice.visitorEmail, subject: notice.kind,
            text: [notice.serviceName, notice.start, notice.zone, notice.joinUrl].filter(Boolean).join(' ')
          }
        }]
      }
    },
    aladin: {
      runFollowUps: true, now: () => now, pollMs: 15,
      bookingFollowUpEmail: {
        async principal(_workflow, trigger, actionId) {
          return {
            kind: 'delegated', actor: { kind: 'staff', id: 'assigned', role: 'instructor' }, workflowId: actionId,
            grants: [{ action: 'followup:write', clientId: trigger.clientId, sessionId: trigger.sessionId }]
          };
        },
        async render() { return { to: validEnquiry.email, subject: 'Approved follow-up', text: 'Your follow-up from RUHMAYA.' }; }
      },
      inferencePolicy: () => undefined,
      publicContent: {
        enquiryPath: '/contact', answers: [],
        offeringQuestions: [{ offeringId: 'clarity-online', questions: ['Clarity'] }],
        catalogue: async () => (await host.services.catalogue.list()).map(service => ({ ...service, offeringPath: '/offerings/' + service.id }))
      },
      sources: { async resolve() { return undefined; } },
      followUpDependencies: {
        rules: () => [{ ruleId: 'confirmed', ruleVersion: workflowVersion, event: 'booking.confirmed', delayMs: 30 * 60_000,
          action: { owner: 'email', templateId: 'confirmation-followup', generate: false } }],
        eligible: async () => true,
        draftContext: async () => { throw new Error('No approved fixture workflow'); },
        owners: { booking: disabledOwner, email: disabledOwner, 'user-context': disabledOwner }
      }
    }
  });
  const { call, signIn, services } = host;
  const owner = await signIn('owner');
  const instructor = await signIn('assigned');
  const outsider = await signIn('outsider');
  const buyer = { Authorization: 'Fixture buyer' };
  const booking = '/api/client/booking';
  const staff = '/api/owner/booking';
  const aladin = '/api/owner/aladin';
  await services.access.registerClient(clientId);
  await services.access.registerClient(otherId);
  assert.equal((await call('/api/owner/clients/' + clientId + '/assignment', 'PUT', { instructorId: 'assigned' }, owner)).status, 200);

  assert.equal((await call(staff + '/schedule', 'GET')).status, 401);
  assert.equal((await call(staff + '/schedule', 'PUT', {
    zone, stepMinutes: 15, noticeMinutes: 0, horizonDays: 30, hours: [{ weekday: 1, startMinute: 480, endMinute: 1080 }]
  }, owner)).status, 200);
  const availability = '/api/public/booking/availability/clarity?from=' + start + '&to=2027-01-04T05:30:00.000Z';
  assert((await (await call(availability)).json()).slots.some((slot: { start: string }) => slot.start === start));
  const visitor = await (await call('/api/public/aladin/visitor', 'POST', { question: 'Clarity' })).json();
  assert.equal(visitor.offering.amountMinor, 99_900);
  assert.equal((await call('/api/public/aladin/admin', 'POST', { kind: 'context' }, owner)).status, 404);

  const intake = await (await call('/api/public/intake', 'POST', validIntake, undefined, buyer)).json();
  async function purchase(date: string) {
    const response = await call(booking + '/purchases', 'POST', {
      requestKey: randomUUID(), serviceId: 'clarity', intakeId: intake.intakeId, starts: [date]
    }, undefined, buyer);
    assert.equal(response.status, 201);
    return response.json();
  }
  const first = await purchase(start);
  const second = await purchase('2027-01-04T04:45:00.000Z');
  assert.equal((await call(booking + '/purchases/' + first.purchaseId, 'GET', undefined, undefined, { Authorization: 'Fixture other buyer' })).status, 403);

  async function checkout(purchaseId: string, amountMinor = 99_900) {
    const response = await call(booking + '/purchases/' + purchaseId + '/checkout', 'POST', { amountMinor, currency: 'INR' }, undefined, buyer);
    assert.equal(response.status, 200);
    const { url: _url, status: _status, ...quote } = await response.json();
    return { ...quote, providerAttemptId: 'fixture-' + quote.attemptId };
  }
  async function callback(quote: object, status: string, eventId = randomUUID()) {
    return call('/api/callbacks/booking/payment', 'POST', { ...quote, status, eventId }, undefined, { 'X-Fixture-Signature': 'test-signature' });
  }
  async function result(purchaseId: string) {
    return (await call(booking + '/purchases/' + purchaseId, 'GET', undefined, undefined, buyer)).json();
  }
  async function waitFor<T>(read: () => Promise<T>, ready: (result: T) => boolean) {
    const until = Date.now() + 5000;
    for (;;) {
      const result = await read();
      if (ready(result)) return result;
      if (Date.now() >= until) assert.fail('Fixture did not reach the expected state: ' + JSON.stringify(result));
      await new Promise(resolve => setTimeout(resolve, 20));
    }
  }

  const unsuccessful = await checkout(first.purchaseId);
  assert.equal((await callback(unsuccessful, 'failed')).status, 204);
  assert.equal((await result(first.purchaseId)).payment.status, 'failed');
  const success = await checkout(first.purchaseId);
  const eventId = randomUUID();
  assert.equal((await callback(success, 'successful', eventId)).status, 204);
  assert.equal((await callback(success, 'successful', eventId)).status, 204);
  const confirmed = await waitFor(() => result(first.purchaseId), result => result.sessions[0].joinUrl === meet);
  const session = confirmed.sessions[0];
  const followUpPath = (id: string) => aladin + '/sessions/' + id + '/follow-ups';
  async function followUps(id: string) {
    const response = await call(followUpPath(id), 'GET', undefined, instructor);
    assert.equal(response.status, 200);
    return response.json();
  }
  const queued = await waitFor(() => followUps(session.sessionId), rows => rows.length === 1);
  assert.equal(queued[0].state, 'pending');
  assert.equal(queued[0].trigger.event, 'booking.confirmed');
  const outbox = services.db!.collection('ruhmaya_booking_confirmations');
  await waitFor(() => outbox.findOne({ sessionId: session.sessionId }), event => event?.published === true);
  // Reprocess the committed event as if the first worker lost its acknowledgement.
  workflowVersion = 'v2';
  await outbox.updateOne({ sessionId: session.sessionId }, { $set: { published: false } });
  await waitFor(() => outbox.findOne({ sessionId: session.sessionId }), event => event?.published === true);
  const replayed = await followUps(session.sessionId);
  assert.deepEqual(replayed.map((row: { _id: string }) => row._id), [queued[0]._id]);
  assert.equal(replayed[0].workflow.ruleVersion, 'v1');
  const override = await call(followUpPath(session.sessionId) + '/' + queued[0]._id, 'PATCH', {
    state: 'cancelled', expectedRevision: replayed[0].revision
  }, instructor);
  assert.equal((await override.json()).state, 'cancelled');
  assert.equal(session.status, 'confirmed');
  assert.equal(session.startsAt ?? session.start, start);
  assert.equal(session.zone, zone);
  assert.equal(confirmed.payment.amountMinor, 99_900);
  assert.equal(confirmed.payment.currency, 'INR');
  assert.equal(confirmed.payment.status, 'successful');
  assert.equal((await call(staff + '/purchases/' + first.purchaseId, 'GET', undefined, outsider)).status, 403);
  const operational = await (await call(staff + '/purchases/' + first.purchaseId, 'GET', undefined, instructor)).json();
  assert.equal(operational.sessions[0].calendar.joinUrl, meet);
  assert.equal(operational.sessions[0].links.intake._id, intake.intakeId);
  assert.equal(operational.payment.find((payment: { attemptId: string }) => payment.attemptId === success.attemptId).amountMinor, 99_900);
  assert.equal((await callback(await checkout(second.purchaseId), 'successful')).status, 204);
  const conflict = await waitFor(() => result(second.purchaseId), result => result.sessions[0].status === 'unavailable');
  assert.equal(conflict.payment.status, 'successful');
  assert.equal(conflict.sessions[0].joinUrl, undefined);
  assert(!(await (await call(availability)).json()).slots.some((slot: { start: string }) => slot.start === start));

  now = Date.parse(start) - 60 * 60 * 1000;
  const reminder = await waitFor(async () => [...mail.values()].find(draft => draft.subject === 'reminder'), Boolean);
  assert.equal(reminder?.to, validEnquiry.email);
  assert.equal(reminder?.text, ['Ruhmaya Clarity Session', start, zone, meet].join(' '));
  assert.deepEqual(
    [...mail.values()].filter(draft => draft.subject === 'confirmation').map(draft => draft.to).sort(),
    [ownerEmail, validEnquiry.email].sort()
  );
  assert.equal([...mail.values()].filter(draft => draft.subject === 'Approved follow-up').length, 0);
  assert.equal((await call('/api/owner/services/clarity-online', 'PATCH', { amountMinor: 109_900 }, owner)).status, 200);
  assert.equal((await result(first.purchaseId)).payment.amountMinor, 99_900);
  const newPurchase = await purchase('2027-01-04T08:00:00.000Z');
  assert.equal(newPurchase.payment.amountMinor, 109_900);
  const updatedOffering = await (await call('/api/public/aladin/visitor', 'POST', { question: 'Clarity' })).json();
  assert.equal(updatedOffering.offering.amountMinor, 109_900);
  assert.equal((await callback(await checkout(newPurchase.purchaseId, 109_900), 'successful')).status, 204);
  const secondConfirmed = await waitFor(() => result(newPurchase.purchaseId), result => result.sessions[0].status === 'confirmed');
  const secondSession = secondConfirmed.sessions[0].sessionId;
  const secondAction = await waitFor(() => followUps(secondSession), rows => rows.length === 1);
  assert.equal(secondAction[0].workflow.ruleVersion, 'v2');
  now = secondAction[0].dueAt;
  const sentAction = await waitFor(() => followUps(secondSession), rows => rows[0]?.state === 'completed');
  await waitFor(async () => [...mail.values()].filter(draft => draft.subject === 'Approved follow-up'), rows => rows.length === 1);
  assert.equal(sentAction[0].result.status, 'applied');
  assert.equal((await followUps(session.sessionId))[0].state, 'cancelled');

  const target = { kind: 'context', sessionId: session.sessionId };
  assert.equal((await call(aladin + '/admin', 'POST', target, outsider)).status, 403);
  assert.equal((await call(aladin + '/admin', 'POST', target, instructor)).status, 200);
  const summaries = services.db?.collection('aladin_summaries');
  assert(summaries);
  const version = randomUUID();
  await summaries.insertOne({
    _id: session.sessionId, clientId, sessionId: session.sessionId, revision: 1, status: 'completed', updatedAt: now,
    current: {
      version, source: { kind: 'approved-notes', id: 'notes-fixture', version: '1' }, inferenceId: randomUUID(), updatedAt: now,
      keyPoints: ['Original key point.'], nextSteps: ['Original next step.']
    }
  });
  const correctedStart = '2027-01-04T07:00:00.000Z';
  const move = await call(aladin + '/admin', 'POST', {
    kind: 'schedule', sessionId: session.sessionId, operationId: randomUUID(), change: { kind: 'reschedule', start: correctedStart }
  }, instructor);
  assert.equal(move.status, 200);
  assert.equal((await move.json()).outcome.status, 'applied');
  assert.equal((await call(aladin + '/sessions/' + session.sessionId + '/summary', 'PATCH', {
    expectedVersion: version, summary: { keyPoints: ['Corrected key point.'], nextSteps: [] }
  }, instructor)).status, 200);
  assert.equal((await call(staff + '/purchases/' + first.purchaseId + '/payments/' + success.attemptId + '/reconcile', 'POST', undefined, owner)).status, 204);
  const history = await (await call('/api/owner/clients/' + clientId + '/history', 'GET', undefined, instructor)).json();
  const corrected = history.sessions.find((row: { sessionId: string }) => row.sessionId === session.sessionId);
  assert.equal(corrected.startsAt, correctedStart);
  assert.deepEqual(corrected.summary.keyPoints, ['Corrected key point.']);
  assert.equal(history.payments.find((row: { paymentId: string }) => row.paymentId === success.attemptId).status, 'partially_refunded');
});

test('booked recorder tickets are bound to the signed-in instructor, session and original assignment', async t => {
  const { RecordingStorage, recordingConfig } = await import('../src/recordings/storage.js');
  const records = new Records();
  const storage = new RecordingStorage(recordingConfig({}), records);
  const store = new RecordingConsentStore(records);
  const [clientId, sessionId, secondSession] = [randomUUID(), randomUUID(), randomUUID()];
  const host = await fixture(t, { features: services => [createRecordingConsentFeature(services, {
    async session(_principal, id) {
      return { sessionId: id, clientId, purchaseId: 'p', revision: 1, start: '', end: '', zone: 'UTC',
        status: 'confirmed', eventStatus: 'ready', meetStatus: 'ready' };
    }
  }, store, async () => ({ bothConnected: true, hasUnexpectedParticipant: false, conferenceId: 'conferenceRecords/test',
    clientConnected: true, instructorConnected: true }), storage)] });
  const owner = await host.signIn('owner');
  const instructor = await host.signIn('assigned');
  const outsider = await host.signIn('outsider');
  await host.services.access.registerClient(clientId);
  const principal = { kind: 'staff', role: 'owner', id: 'owner' } as const;
  await host.services.access.assign(principal, clientId, 'assigned');
  const { record } = await host.services.access.require(principal, 'booking:read', { clientId });
  const scope = { sessionId, clientId, instructorId: 'assigned', assignmentId: record!.assignmentId! };
  await store.set(scope, 'client', true);
  await store.set(scope, 'instructor', true);
  const path = '/api/owner/recording-consent/sessions/' + sessionId + '/recorder';
  const { storage: { ticket } } = await (await host.call(path, 'GET', undefined, instructor, { 'X-Recording-Ticket': 'new' })).json();
  assert.match(ticket, /^[a-f0-9-]{36}$/);
  const seal = path + '/recordings/' + ticket + '/seal';
  for (const actor of [owner, outsider]) assert.equal((await host.call(seal, 'POST', undefined, actor)).status, 403);
  assert.equal((await host.call(seal.replace(sessionId, secondSession), 'POST', undefined, instructor)).status, 404);
  assert.equal((await host.call(seal, 'POST', undefined, instructor)).status, 204);
  await host.services.access.assign(principal, clientId, 'outsider');
  assert.equal((await host.call(seal, 'POST', undefined, instructor)).status, 403);
  assert.equal((await host.call(seal, 'POST', undefined, outsider)).status, 404);
});

test('PDF client intake form validates all 20 questions, limits, optional Q12, ratings, and coexists with legacy records', async t => {
  const clarityForm = createRuhmayaIntakeForm('clarity');
  const selfDiscoveryForm = createRuhmayaIntakeForm('self-discovery');
  const policy = JSON.stringify({
    enquiryInbox: 'staff@example.test',
    intakeInbox: 'staff@example.test',
    intakeRetention: { days: 10, ownerDeletion: true },
    enquiryRetention: { days: 10, ownerDeletion: true },
    intakeForms: [clarityForm, selfDiscoveryForm]
  });
  const { call, signIn, services } = await fixture(t, { env: { RUHMAYA_SUBMISSION_POLICY: policy } });
  const owner = await signIn('owner');

  const formRes = await call('/api/public/intake/clarity');
  assert.equal(formRes.status, 200);
  const fetched = await formRes.json();
  assert.equal(fetched.title, 'Client Onboarding Form');
  assert.equal(fetched.version, 'v3');
  assert.equal(fetched.subtitle, 'Your first step towards understanding yourself better.');
  assert.equal(fetched.welcome.heading, 'Welcome to RUHMAYA');
  assert.equal(fetched.sections.length, 4);
  assert.deepEqual(fetched.sections.map((s: { title: string }) => s.title), [
    'SECTION 1 – ABOUT YOU',
    'SECTION 2 – UNDERSTANDING YOU',
    'SECTION 3 – YOUR EXPECTATIONS',
    'SECTION 4 – PERSONAL SELF-ASSESSMENT'
  ]);
  assert.equal(fetched.disclaimer.heading, 'DISCLAIMER');
  assert.equal(fetched.closing[1], 'RUHMAYA – Come Back to Yourself.');
  assert.equal(fetched.questions.length, 20);
  assert.equal(fetched.questions[11].id, 'additional_notes');
  assert.equal(fetched.questions[11].required, false);
  for (const [index, question] of fetched.questions.entries()) {
    assert.equal(question.required, index !== 11);
  }
  assert.equal((await call('/api/public/intake/self-discovery')).status, 200);

  const validAnswers = {
    full_name: 'Asha Sharma',
    age: '25–35',
    occupation: 'Working Professional',
    contact: 'asha@example.test',
    brings_you: ['Stress or anxiety', 'Emotional overwhelm', 'Personal growth and self-discovery', 'Other'],
    concerns_duration: '6 months to 1 year',
    frequent_emotions: ['Anxiety or fear', 'Overthinking or confusion', 'Feeling overwhelmed'],
    areas_to_improve: ['Self-love and self-worth', 'Emotional well-being', 'Relationships and boundaries', 'Habits and discipline'],
    session_goals: ['Better emotional balance', 'Greater self-awareness', 'Clarity and direction in life'],
    barriers: ['Constant stress or overthinking', 'Fear of failure or judgement', 'Lack of time for myself'],
    desired_change: 'Feel calmer and more confident in daily decisions.',
    rating_emotional_wellbeing: 5,
    rating_self_confidence: 6,
    rating_self_worth: 5,
    rating_relationships: 7,
    rating_mental_clarity: 4,
    rating_physical_lifestyle: 6,
    rating_personal_growth: 7,
    rating_habits_discipline: 5
  };

  // Reject >3 selections on Q7, Q9, Q10 and out-of-range/non-int ratings
  const tooManyAndBadRating = await call('/api/public/intake', 'POST', {
    serviceId: 'clarity',
    formVersion: 'v3',
    consent: true,
    answers: {
      ...validAnswers,
      frequent_emotions: ['Anxiety or fear', 'Anger or frustration', 'Sadness or loneliness', 'Guilt or insecurity'],
      session_goals: ['Better emotional balance', 'Improved confidence', 'Greater self-awareness', 'Better relationships'],
      barriers: ['Constant stress or overthinking', 'Fear of failure or judgement', 'Lack of confidence or self belief', 'I am not sure yet'],
      rating_emotional_wellbeing: 11,
      rating_self_confidence: 0,
      rating_mental_clarity: 5.5
    }
  });
  assert.equal(tooManyAndBadRating.status, 400);
  assert.deepEqual((await tooManyAndBadRating.json()).error.issues.map((i: { path: string }) => i.path), [
    'answers.frequent_emotions',
    'answers.session_goals',
    'answers.barriers',
    'answers.rating_emotional_wellbeing',
    'answers.rating_self_confidence',
    'answers.rating_mental_clarity'
  ]);

  // Verify all 20 question labels match the PDF
  assert.deepEqual(fetched.questions.map((q: { label: string }) => q.label), [
    '1. Full Name',
    '2. Age',
    '3. Occupation',
    '4. Contact Number / Email',
    '5. What brings you to RUHMAYA?',
    '6. How long have you been experiencing these concerns?',
    '7. Which emotions do you experience most often?',
    '8. Which areas of your life would you like to improve?',
    '9. What would you most like to achieve through these sessions?',
    '10. What do you feel is stopping you from achieving this change in your life?',
    '11. In a few words, what is one change you would love to see in yourself?',
    '12. Is there anything else you would like me to know before our first session?',
    '13. Emotional Well-being',
    '14. Self-Confidence',
    '15. Self-Worth & Self-Love',
    '16. Relationships & Boundaries',
    '17. Mental Clarity',
    '18. Physical Well-being & Lifestyle',
    '19. Personal Growth & Life Purpose',
    '20. Habits & Self-Discipline'
  ]);

  // Accept valid submission without optional Q12
  const acceptedRes = await call('/api/public/intake', 'POST', {
    serviceId: 'self-discovery',
    formVersion: 'v3',
    consent: true,
    answers: validAnswers
  });
  assert.equal(acceptedRes.status, 201);
  const { intakeId } = await acceptedRes.json();

  const saved = await (await call('/api/owner/intakes/' + intakeId, 'GET', undefined, owner)).json();
  assert.equal(saved.formVersion, 'v3');
  assert.deepEqual(saved.answers.frequent_emotions, validAnswers.frequent_emotions);
  assert.equal(saved.answers.rating_emotional_wellbeing, 5);
  assert.equal(saved.answers.additional_notes, undefined);
  assert.equal(saved.consent.wording, clarityForm.consent);

  // Accept valid submission with optional Q12 supplied
  const withOptional = await call('/api/public/intake', 'POST', {
    serviceId: 'clarity',
    formVersion: 'v3',
    consent: true,
    answers: { ...validAnswers, additional_notes: 'Prefer evening sessions.' }
  });
  assert.equal(withOptional.status, 201);
});

test('submission policy defaults to version-controlled intake forms while preserving environment overrides', async t => {
  assert.deepEqual(loadSubmissionPolicy(undefined).intakeForms, []);
  assert.deepEqual(loadSubmissionPolicy(JSON.stringify({
    intakeRetention: { days: 30, ownerDeletion: true },
    intakeForms: []
  })).intakeForms, []);

  const custom = loadSubmissionPolicy(submissionPolicy);
  assert.equal(custom.intakeForms.length, 1);
  assert.equal(custom.intakeForms[0].version, 'fixture-v1');

  const envExample = await readFile(new URL('../../.env.example', import.meta.url), 'utf8');
  const match = envExample.match(/^RUHMAYA_SUBMISSION_POLICY='([^']+)'$/m);
  assert(match, '.env.example must configure RUHMAYA_SUBMISSION_POLICY');
  const examplePolicy = loadSubmissionPolicy(match[1]);
  assert.deepEqual(examplePolicy.intakeForms.map(form => form.serviceId), ['clarity', 'self-discovery', 'progress']);
  assert.equal(examplePolicy.intakeForms[0].questions.length, 20);

  const { call } = await fixture(t, { env: { RUHMAYA_SUBMISSION_POLICY: match[1] } });
  const clarity = await call('/api/public/intake/clarity');
  const selfDiscovery = await call('/api/public/intake/self-discovery');
  assert.equal(clarity.status, 200);
  assert.equal(selfDiscovery.status, 200);
  assert.equal((await clarity.json()).questions.length, 20);
  assert.equal((await selfDiscovery.json()).questions.length, 20);
});
