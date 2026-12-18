import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import express from 'express';
import { attemptCost } from '../src/brainer/accounting.js';
import { BrainerError } from '../src/brainer/contracts.js';
import { DemoProvider, demoModels, localConfiguration } from '../src/brainer/demo.js';
import { InferenceEngine, inferenceMethods } from '../src/brainer/inference.js';
import { Management } from '../src/brainer/management.js';
import { MemoryObjects } from '../src/brainer/object-store.js';
import { localKeys, payloadPrefix, PayloadVault } from '../src/brainer/payload.js';
import { OpenRouter } from '../src/brainer/provider.js';
import { MemoryRepository } from '../src/brainer/repository.js';
import { scopedKey } from '../src/brainer/security.js';
import { CaptureStorage } from '../src/brainer/storage.js';
import { aladinFeature, catalogueContent, createAladinServices, userContext } from '../src/aladin/index.js';
import { createRuhmayaApp } from '../src/ruhmaya/app.js';
import { hashStaffPassword } from '../src/ruhmaya/staff.js';
import type { FollowUp, FollowUpDependencies, Rule } from '../src/aladin/follow-ups.js';
import type { ActionResult, SummarySource } from '../src/aladin/contracts.js';
import type { SummaryRecord } from '../src/aladin/summaries.js';
import type { Versioned } from '../src/aladin/store.js';
import type { Capability, Input, Result } from '../src/brainer/contracts.js';
import type { ProviderCall } from '../src/brainer/provider.js';

class MemoryRecords<T extends Versioned> {
  rows = new Map<string, T>();
  async get(id: string) { return structuredClone(this.rows.get(id)); }
  async save(record: T, revision: number | undefined) {
    if (this.rows.get(record._id)?.revision !== revision) return false;
    this.rows.set(record._id, structuredClone(record));
    return true;
  }
}

class FixtureModel extends DemoProvider {
  inputs: Input<'decisions'>[] = [];
  decision: (input: Input<'decisions'>) => unknown = input => {
    const data = JSON.parse(input.messages.at(-1)!.content as string);
    if (input.schema.name === 'client_session_selection') {
      return { sessionIds: data.appointments.map((row: { sessionId: string }) => row.sessionId) };
    }
    if (input.schema.name === 'meeting_summary') return { keyPoints: ['Reviewed the plan'], nextSteps: ['Bring the approved notes'] };
    return { subject: 'Session follow-up', body: 'Here are the agreed scheduling details.' };
  };
  override async generate<C extends Capability>(call: ProviderCall<C>): Promise<Result<C>> {
    const input = call.input as Input<'decisions'>;
    this.inputs.push(input);
    const decision = this.decision(input);
    return {
      output: { text: JSON.stringify(decision), decision }, model: call.model.id, provider: 'fixture',
      providerRequestId: 'provider-request', usage: { inputTokens: 10, outputTokens: 5, cachedTokens: 2 }
    } as Result<C>;
  }
}

const target = { sessionId: 'session-1', clientId: 'c76146d0-711a-4794-93c2-4326166ce1ed' };
const staff = { kind: 'staff', role: 'instructor', id: 'assigned' } as const;

async function fixture(provider = new FixtureModel()) {
  const repository = new MemoryRepository();
  const objects = new MemoryObjects();
  const keys = localKeys();
  const storage = new CaptureStorage(repository, new PayloadVault(objects, keys.writer, keys.reader));
  const inference = new InferenceEngine(repository, provider, storage);
  const management = new Management(repository, provider, storage, inference);
  const config = localConfiguration();
  config.routes.decisions!.low!.retries = 1;
  config.routes.decisions!.low!.fallbacks = ['local/standard'];
  await management.seedLocal(config, demoModels);

  const summaryRows = new MemoryRecords<SummaryRecord>();
  const followUpRows = new MemoryRecords<FollowUp>();
  const clock = { now: 100, revision: 'r1' };
  const state = {
    source: undefined as SummarySource | undefined, amount: 99_900, booking: 'confirmed', crash: false,
    capture: 'metadata' as 'metadata' | 'private-r2', sends: 0, inbox: new Map<string, ActionResult>()
  };
  const rule: Rule = {
    ruleId: 'scheduled-followup', ruleVersion: 'v1', event: 'booking.confirmed', delayMs: 50,
    action: { owner: 'email', templateId: 'after-session', generate: true }
  };
  const owners: FollowUpDependencies['owners'] = {
    email: {
      async outcome(id) { return state.inbox.get(id); },
      async dispatch(input) {
        assert.equal(input.workflow.ruleVersion, 'v1');
        assert.equal(input.draft?.subject, 'Session follow-up');
        if (input.trigger.bookingRevision !== clock.revision) return { status: 'cancelled' };
        if (state.inbox.has(input.actionId)) return state.inbox.get(input.actionId)!;
        state.sends++;
        const result = { status: 'applied', referenceId: 'mail-1' } as const;
        state.inbox.set(input.actionId, result);
        if (state.crash) throw new Error('process lost the response');
        return result;
      }
    },
    booking: { async outcome() { return undefined; }, async dispatch() { throw new Error('Unexpected dispatch'); } },
    'user-context': { async outcome() { return undefined; }, async dispatch() { throw new Error('Unexpected dispatch'); } }
  };
  const appointments = [1, 2, 3, 4, 5].map(n => ({
    sessionId: 'session-' + n, clientId: n === 5 ? 'another-client' : target.clientId,
    startsAt: '2027-01-01T00:00:00Z', timeZone: 'Asia/Kolkata', status: 'confirmed',
    programmeId: 'programme-1', serviceName: n === 5 ? 'OTHER CLIENT SECRET' : 'Self Discovery',
    staffOnly: 'STAFF ONLY SECRET'
  }));
  const options: Parameters<typeof createAladinServices>[0] = {
    brainer: inferenceMethods(async () => inference),
    inferencePolicy: () => ({ tier: 'low', capture: state.capture }),
    resolveCaller: async req => {
      if (req.get('x-fixture') === 'client') return { kind: 'client', id: target.clientId };
      if (req.get('x-fixture') === 'assigned') return staff;
      if (req.get('x-fixture') === 'unrelated') return { ...staff, id: 'other' };
    },
    access: { async session(caller, sessionId) { if (caller.id === staff.id && sessionId === target.sessionId) return target; } },
    context: {
      async client() { return { clientId: target.clientId, appointments }; },
      async staff() { return { clientId: target.clientId, appointments: appointments.map(row => ({ ...row, status: state.booking })), intake: ['staff-only intake'] }; }
    },
    booking: {
      async change(caller, session, change) {
        assert.deepEqual(caller, staff);
        assert.deepEqual(session, target);
        if (change.kind === 'reschedule' && change.start === '2027-01-01T12:00:00Z') return { status: 'unavailable' };
        state.booking = change.kind === 'cancel' ? 'cancelled' : 'rescheduled';
        return { status: 'applied', referenceId: target.sessionId };
      }
    },
    publicContent: {
      enquiryPath: '/contact#enquiry',
      answers: [{ questions: ['How do I contact you'], answer: 'Use the contact form.' }],
      offeringQuestions: [{ questions: ['What does Clarity cost'], offeringId: 'clarity' }],
      async catalogue() {
        return [{ id: 'clarity', name: 'Clarity', description: '45-minute session', amountMinor: state.amount,
          currency: 'INR', offeringPath: '/offerings/clarity', bookingPath: '/book/clarity' }];
      }
    },
    sources: { async resolve() { return state.source; } },
    followUpDependencies: {
      rules: () => [rule], async eligible(_workflow, trigger) { return clock.revision === trigger.bookingRevision; },
      async draftContext() { return { serviceName: 'Clarity', appointmentTime: '12:00', timeZone: 'Asia/Kolkata' }; },
      owners
    }
  };
  const stores = {
    summaries: summaryRows,
    followUps: {
      get: (id: string) => followUpRows.get(id), save: (row: FollowUp, revision?: number) => followUpRows.save(row, revision),
      async due(now: number) {
        return structuredClone([...followUpRows.rows.values()].filter(row => row.readyAt !== undefined && row.readyAt <= now));
      },
      async forSession(clientId: string, sessionId: string) {
        return structuredClone([...followUpRows.rows.values()].filter(row =>
          row.trigger.clientId === clientId && row.trigger.sessionId === sessionId));
      }
    }
  };
  const start = () => createAladinServices(options, stores, () => clock.now);
  return { ...start(), start, options, stores, provider, repository, objects, state, clock, rule };
}

async function mount(t: TestContext, router: ReturnType<typeof express.Router>) {
  const app = express();
  app.use('/api/aladin', router);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  const address = server.address();
  assert(address && typeof address === 'object');
  return (path: string, body?: unknown, caller?: string, method = body === undefined ? 'GET' : 'POST') =>
    fetch('http://127.0.0.1:' + address.port + '/api/aladin' + path, {
      method, body: JSON.stringify(body), headers: { 'content-type': 'application/json', ...(caller && { 'x-fixture': caller }) }
    });
}

test('visitor answers use approved content and live prices, with enquiry fallback and no reflection inference', async t => {
  const { router, state, provider, repository } = await fixture();
  const call = await mount(t, router);
  assert.deepEqual(await (await call('/visitor', { question: 'How do I contact you?' })).json(),
    { status: 'answer', answer: 'Use the contact form.' });
  state.amount += 100;
  const priced = await (await call('/visitor', { question: 'What does Clarity cost?' })).json();
  assert.equal(priced.offering.amountMinor, 100_000);
  assert.equal(priced.destination, '/book/clarity');
  const fallback = await (await call('/visitor', { question: 'Can you diagnose me?' })).json();
  assert.deepEqual(fallback, { status: 'enquiry', destination: '/contact#enquiry' });
  assert.equal((await call('/visitor', { question: 'Help', reflectionRoom: 'private writing' })).status, 400);
  assert.equal((await call('/reflection', { entries: ['private writing'] })).status, 404);
  assert.equal(provider.inputs.length, 0);
  assert.deepEqual(await repository.find('payloads'), []);
});

test('client agent filters model input and returns four current appointments to their owner', async t => {
  const { router, provider, repository } = await fixture();
  const call = await mount(t, router);
  assert.equal((await call('/client', { topic: 'programme' })).status, 401);
  assert.equal((await call('/client', { topic: 'programme', clientId: 'another-client' }, 'client')).status, 400);
  assert.equal((await call('/client', { topic: 'another-client' }, 'client')).status, 400);
  const response = await call('/client', { topic: 'programme' }, 'client');
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.appointments.length, 4);
  assert.equal(provider.inputs.length, 1);
  const modelInput = JSON.stringify(provider.inputs[0]);
  for (const forbidden of ['OTHER CLIENT SECRET', 'STAFF ONLY SECRET', 'another-client']) {
    assert(!modelInput.includes(forbidden));
    assert(!JSON.stringify(body).includes(forbidden));
  }
  assert.equal((await repository.get('requests', scopedKey(body.inferenceId)))?.operation?.clientId, target.clientId);
  assert.deepEqual(await repository.find('payloads'), []);
});

test('appointments returns only the client’s appointments when Decisions Medium has no model route', async t => {
  const { options, stores, provider } = await fixture();
  const repository = new MemoryRepository();
  const inference = new InferenceEngine(repository, provider, new CaptureStorage(repository));
  const { router } = createAladinServices({
    ...options, brainer: inferenceMethods(async () => inference),
    inferencePolicy: () => ({ tier: 'medium', capture: 'metadata' })
  }, stores);
  const call = await mount(t, router);

  const response = await call('/client', { topic: 'appointments' }, 'client');
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.deepEqual(body.appointments.map((row: { sessionId: string }) => row.sessionId),
    ['session-1', 'session-2', 'session-3', 'session-4']);
  assert.equal(body.inferenceId, undefined);
  assert.deepEqual(await repository.find('requests'), []);
});

test('staff context and drafts require assignment and scheduling returns the owning service outcome', async t => {
  const { router, provider, state } = await fixture();
  const call = await mount(t, router);
  assert.equal((await call('/admin', { kind: 'context', sessionId: target.sessionId }, 'unrelated')).status, 403);
  assert.equal((await call('/admin', { kind: 'context', sessionId: target.sessionId }, 'client')).status, 403);
  const draft = await call('/admin', { kind: 'draft', sessionId: target.sessionId }, 'assigned');
  assert.equal((await draft.json()).result.subject, 'Session follow-up');
  assert.equal(state.sends, 0);
  assert(!JSON.stringify(provider.inputs[0]).includes('staff-only intake'));
  const change = { kind: 'schedule', sessionId: target.sessionId, change: { kind: 'reschedule', start: '2027-01-01T12:00:00Z' } };
  const unavailable = await call('/admin', { ...change, operationId: randomUUID() }, 'assigned');
  assert.equal((await unavailable.json()).outcome.status, 'unavailable');
  const available = await call('/admin', { ...change, operationId: randomUUID(), change: { kind: 'reschedule', start: '2027-01-01T13:00:00Z' } }, 'assigned');
  assert.equal((await available.json()).outcome.status, 'applied');
  const context = await call('/admin', { kind: 'context', sessionId: target.sessionId }, 'assigned');
  assert.equal((await context.json()).context.appointments[0].status, 'rescheduled');
});

test('approved notes summaries retain source and inference and surface missing, incomplete, failed and corrected states', async () => {
  const { summaries, state, provider, repository } = await fixture();
  assert.equal((await summaries.generate(staff, target.sessionId)).status, 'missing_source');
  assert.equal(provider.inputs.length, 0);
  state.source = { target, reference: { kind: 'approved-notes', id: 'notes-1', version: 'v2' }, text: 'Reviewed the plan and agreed to bring the notes.' };
  const valid = provider.decision;
  provider.decision = () => ({ keyPoints: ['Missing next steps'] });
  assert.equal((await summaries.generate(staff, target.sessionId)).status, 'incomplete_output');
  provider.decision = () => { throw new BrainerError('PROVIDER'); };
  assert.equal((await summaries.generate(staff, target.sessionId)).status, 'generation_failed');
  provider.decision = valid;
  state.capture = 'private-r2';
  const completed = await summaries.generate(staff, target.sessionId);
  assert.equal(completed.status, 'completed');
  const key = scopedKey(completed.inferenceId!);
  const stored = await repository.get('requests', key);
  assert.equal(stored?.operation?.source?.id, 'notes-1');
  assert.equal((await repository.get('payloads', payloadPrefix + key + '/request'))?.status, 'stored');
  assert.equal((await repository.get('payloads', payloadPrefix + key + '/response'))?.status, 'stored');
  await assert.rejects(summaries.read({ ...staff, id: 'other' }, target.sessionId), { code: 'FORBIDDEN' });
  await summaries.correct(staff, target.sessionId, completed.current!.version, { keyPoints: ['Corrected'], nextSteps: [] });
  assert.deepEqual((await summaries.read(staff, target.sessionId))?.current?.keyPoints, ['Corrected']);
  assert.deepEqual((await summaries.forHistory(target.clientId, [target.sessionId]))[0].keyPoints, ['Corrected']);
  await assert.rejects(summaries.correct(staff, target.sessionId, completed.current!.version, completed.current!), { code: 'CONFLICT' });
});

test('Brainer links retries and fallback attempts and retains provider metadata and pending versus estimated costs', async () => {
  class Retrying extends FixtureModel {
    calls = 0;
    override async generate<C extends Capability>(call: ProviderCall<C>): Promise<Result<C>> {
      if (++this.calls <= 2) {
        call.observe({ provider: 'fixture', providerRequestId: 'failed-' + this.calls, usage: {} });
        throw new BrainerError('PROVIDER', true, 503);
      }
      return super.generate(call);
    }
  }
  const { assistants, repository } = await fixture(new Retrying());
  const reply = await assistants.client({ kind: 'client', id: target.clientId }, 'programme');
  const request = await repository.get('requests', scopedKey(reply.inferenceId!));
  assert.equal(request?.status, 'success');
  assert.equal(request?.operation?.feature, 'client-agent');
  assert.equal(request?.operation?.promptVersion, 'client-selection-v1');
  assert(request?.operation);
  const operationRequests = await repository.find('requests', { 'operation.operationId': request.operation.operationId });
  assert.deepEqual(operationRequests.map(record => record.requestId), [reply.inferenceId]);
  assert.deepEqual(request?.attempts.map(a => [a.requestedModel, a.retry, a.status, a.providerRequestId, a.cost?.source]), [
    ['local/compact', 0, 'error', 'failed-1', 'pending'],
    ['local/compact', 1, 'error', 'failed-2', 'pending'],
    ['local/standard', 0, 'success', 'provider-request', 'estimated']
  ]);
  assert(request);
  for (const attempt of request.attempts) {
    assert.match(attempt.id, /:\d+$/);
    assert.equal(attempt.provider, 'fixture');
    assert.equal(attempt.latencyMs, attempt.finishedAt! - attempt.startedAt);
    assert.equal(attempt.cost?.currency, 'USD');
  }
  assert.equal(request.attempts[0].error?.code, 'PROVIDER');
  assert.equal(request.attempts[2].actualModel, 'local/standard');
  assert.equal(request.attempts[2].usage.cachedTokens, 2);
  assert.equal(request.usage.inputTokens, 10);
  assert.equal(request.usage.outputTokens, 5);
});

test('OpenRouter usage keeps duration, cached tokens and a reported zero cost', async () => {
  const fetcher: typeof fetch = async () => new Response(JSON.stringify({
    text: 'Synthetic transcript', usage: { seconds: 9.2, input_tokens: 5, output_tokens: 3, input_tokens_details: { cached_tokens: 2 }, cost: 0 }
  }), { headers: { 'x-generation-id': 'generation-1', 'x-request-id': 'request-1' } });
  const provider = new OpenRouter('fixture', fetcher);
  const result = await provider.generate({ capability: 'transcript', model: demoModels[0], route: localConfiguration().routes.transcript!.low!,
    input: { input_audio: { data: 'YQ==', format: 'wav' } }, signal: new AbortController().signal, observe() {} });
  assert.equal(result.providerRequestId, 'request-1');
  assert.equal(result.generationId, 'generation-1');
  assert.equal(result.usage.cachedTokens, 2);
  assert.equal(result.usage.audioSeconds, 9.2);
  assert.deepEqual(attemptCost(result.usage), { source: 'provider-reported', currency: 'USD', amount: 0 });
});

test('follow-up workers deduplicate triggers and recover a recorded dispatch after restart', async () => {
  const { followUps, start, rule, state, clock, provider, repository } = await fixture();
  const trigger = { ...target, id: 'trigger-1', event: rule.event, bookingRevision: clock.revision, occurredAt: clock.now };
  const [first, replay] = await Promise.all([followUps.enqueue(trigger, rule.ruleId, rule.ruleVersion), followUps.enqueue(trigger, rule.ruleId, rule.ruleVersion)]);
  assert.equal(first._id, replay._id);
  await followUps.runDue();
  assert.equal(state.sends, 0);
  clock.now = first.dueAt;
  state.crash = true;
  await Promise.all([followUps.runDue(), start().followUps.runDue()]);
  assert.equal(state.sends, 1);
  assert.equal(provider.inputs.length, 1);
  const pending = await followUps.read(staff, target.sessionId, first._id);
  assert.equal(pending.state, 'dispatching');
  const inference = await repository.get('requests', scopedKey(pending.inferenceIds[0]));
  assert.equal(inference?.operation?.operationId, first._id);
  clock.revision = 'cancelled-after-send';
  clock.now += 1_020_000;
  await start().followUps.runDue();
  const completed = await followUps.read(staff, target.sessionId, first._id);
  assert.equal(completed.state, 'completed');
  assert.deepEqual(completed.result, { status: 'applied', referenceId: 'mail-1' });
  assert.equal(state.sends, 1);
});

test('staff override and live cancellation prevent pending follow-up dispatch', async t => {
  const { router, followUps, rule, clock, state, provider } = await fixture();
  const call = await mount(t, router);
  const trigger = { ...target, id: 'trigger-2', event: rule.event, bookingRevision: clock.revision, occurredAt: clock.now };
  const paused = await followUps.enqueue(trigger, rule.ruleId, rule.ruleVersion);
  const url = '/sessions/' + target.sessionId + '/follow-ups/' + paused._id;
  assert.equal((await call(url, { state: 'paused', expectedRevision: paused.revision }, 'unrelated', 'PATCH')).status, 403);
  const response = await call(url, { state: 'paused', expectedRevision: paused.revision }, 'assigned', 'PATCH');
  assert.equal((await response.json()).state, 'paused');
  clock.now = paused.dueAt;
  await followUps.runDue();
  assert.equal(state.sends, 0);
  const current = await followUps.read(staff, target.sessionId, paused._id);
  const cancelled = await call(url, { state: 'cancelled', expectedRevision: current.revision }, 'assigned', 'PATCH');
  assert.equal((await cancelled.json()).state, 'cancelled');
  const next = await followUps.enqueue({ ...trigger, id: 'trigger-3' }, rule.ruleId, rule.ruleVersion);
  clock.revision = 'cancelled';
  await followUps.runDue();
  assert.equal((await followUps.read(staff, target.sessionId, next._id)).state, 'cancelled');
  assert.equal(provider.inputs.length, 0);
  assert.equal(state.sends, 0);
  await assert.rejects(followUps.enqueue({ ...trigger, event: 'booking.reminder' }, rule.ruleId, rule.ruleVersion), { code: 'FORBIDDEN' });
});

test('RUHMAYA mounts protected Aladin routes and User Context reads a corrected summary', async t => {
  const { options, stores, state, provider } = await fixture();
  state.source = { target, reference: { kind: 'approved-notes', id: 'notes-1', version: 'v1' }, text: 'Reviewed the plan.' };
  const password = 'example only for staff testing';
  const application = await createRuhmayaApp({
    env: {
      BRAINER_MODE: 'memory',
      RUHMAYA_STAFF_ACCOUNTS: JSON.stringify([{
        id: 'assigned', username: 'assigned', role: 'instructor', passwordHash: await hashStaffPassword(password)
      }])
    },
    clients: {
      actions: ['history:read', 'booking:read', 'summary:read'],
      async authenticate(req) {
        if (req.get('authorization') === 'Fixture client') return { kind: 'client', id: target.clientId };
      }
    },
    history: {
      async bookings(clientId) {
        assert.equal(clientId, target.clientId);
        return [{ ...target, purchaseId: 'purchase-1', serviceId: 'clarity', startsAt: '2027-01-01T00:00:00Z',
          timeZone: 'Asia/Kolkata', status: 'confirmed' }];
      }
    },
    async features(services) {
      await services.access.registerClient(target.clientId);
      await services.access.assign({ kind: 'staff', id: 'owner', role: 'owner' }, target.clientId, staff.id);
      const resolveCaller: typeof options.resolveCaller = req => {
        const current = services.principal(req);
        return current.kind === 'delegated' ? undefined : current;
      };
      const context = userContext(services.context, services.catalogue);
      const publicContent = catalogueContent(services.catalogue, options.publicContent, id => ({ offeringPath: '/offerings/' + id }));
      const aladin = createAladinServices({ ...options, resolveCaller, context, publicContent }, stores);
      return [aladinFeature({ aladin, resolveCaller })];
    }
  });
  const server = application.app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    await new Promise<void>(resolve => server.close(() => resolve()));
    await application.close();
  });
  const address = server.address();
  assert(address && typeof address === 'object');
  const request = (path: string, method = 'GET', body?: unknown, cookie?: string, authorization?: string) =>
    fetch('http://127.0.0.1:' + address.port + path, { method, body: JSON.stringify(body), headers: {
      'content-type': 'application/json', ...(cookie && { cookie }), ...(authorization && { authorization })
    } });

  const publicAnswer = await request('/api/public/aladin/visitor', 'POST', { question: 'What does Clarity cost?' });
  assert.equal((await publicAnswer.json()).offering.amountMinor, 99_900);
  assert.equal((await request('/api/public/aladin/admin', 'POST', { kind: 'context' })).status, 404);
  assert.equal((await request('/api/client/aladin/client', 'POST', { topic: 'appointments' })).status, 401);
  const summaryPath = '/api/owner/aladin/sessions/' + target.sessionId + '/summary';
  assert.equal((await request(summaryPath)).status, 401);

  const signIn = await request('/api/staff/session', 'POST', { username: 'assigned', password });
  assert.equal(signIn.status, 200);
  const cookie = signIn.headers.get('set-cookie')!.split(';', 1)[0];
  const generation = await request(summaryPath, 'POST', undefined, cookie);
  assert.equal(generation.status, 200);
  const completed = await generation.json();
  const correction = await request(summaryPath, 'PATCH', {
    expectedVersion: completed.current.version, summary: {
      keyPoints: ['Staff corrected the summary'], nextSteps: ['Bring the worksheet', 'Private staff next step']
    }
  }, cookie);
  assert.equal(correction.status, 200);
  const history = await request('/api/owner/clients/' + target.clientId + '/history', 'GET', undefined, cookie);
  assert.equal(history.status, 200);
  const item = (await history.json()).sessions[0];
  assert.deepEqual(item.summary.keyPoints, ['Staff corrected the summary']);
  const version = (await correction.json()).current.version;
  assert.equal(item.summary.summaryId, version);

  const nextSteps = () => request('/api/client/aladin/client', 'POST', { topic: 'next_steps' }, undefined, 'Fixture client');
  assert.deepEqual((await (await nextSteps()).json()).appointments, []);
  const published = await request(summaryPath + '/shared-next-steps', 'PUT', { expectedVersion: version, indices: [0] }, cookie);
  assert.equal(published.status, 200);
  const clientReply = await (await nextSteps()).json();
  assert.deepEqual(clientReply.appointments[0].nextSteps, ['Bring the worksheet']);
  const clientInput = JSON.stringify(provider.inputs.at(-1));
  assert(clientInput.includes('Bring the worksheet'));
  assert(!clientInput.includes('Private staff next step') && !clientInput.includes('Staff corrected the summary'));
  const rawHistory = await request('/api/client/clients/' + target.clientId + '/history', 'GET', undefined, undefined, 'Fixture client');
  const clientSession = (await rawHistory.json()).sessions[0];
  assert.equal(clientSession.summary, null);
  assert.deepEqual(clientSession.sharedNextSteps, ['Bring the worksheet']);
  const approved = await published.json();
  assert.equal((await request(summaryPath, 'PATCH', {
    expectedVersion: approved.current.version, summary: { keyPoints: ['New private point'], nextSteps: ['New private step'] }
  }, cookie)).status, 200);
  assert.deepEqual((await (await nextSteps()).json()).appointments, []);
});

test('cancelling while a follow-up prepares prevents its worker from entering dispatch', async () => {
  const { options, stores, rule, clock, state } = await fixture();
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  options.followUpDependencies.draftContext = async () => {
    entered.resolve();
    await release.promise;
    return { serviceName: 'Clarity', appointmentTime: '12:00', timeZone: 'Asia/Kolkata' };
  };
  const { followUps } = createAladinServices(options, stores, () => clock.now);
  const queued = await followUps.enqueue({
    ...target, id: 'preparing', event: rule.event, occurredAt: clock.now, bookingRevision: clock.revision
  }, rule.ruleId, rule.ruleVersion);
  clock.now = queued.dueAt;
  const running = followUps.runDue();
  await entered.promise;
  try {
    const row = await followUps.read(staff, target.sessionId, queued._id);
    assert.equal(row.state, 'preparing');
    await followUps.override(staff, target.sessionId, queued._id, 'cancelled', row.revision);
  } finally {
    release.resolve();
    await running;
  }
  const result = await followUps.read(staff, target.sessionId, queued._id);
  assert.equal(result.state, 'cancelled');
  assert.equal(result.inferenceIds.length, 0);
  assert.equal(state.sends, 0);
});

test('long histories paginate and preserve a requested session and its programme', async t => {
  const { options, stores, provider } = await fixture();
  const programme = Array.from({ length: 4 }, (_, n) => ({
    ...target, sessionId: 'programme-session-' + n, startsAt: null, timeZone: null,
    serviceName: 'Self Discovery', programmeId: 'programme-1', status: 'confirmed'
  }));
  const appointments = [
    ...Array.from({ length: 101 }, (_, n) => ({
      ...target, sessionId: 'old-session-' + n, startsAt: null, timeZone: null,
      serviceName: 'Clarity', status: 'completed'
    })), ...programme
  ];
  options.context = {
    client: async () => ({ clientId: target.clientId, appointments }),
    staff: async () => ({ clientId: target.clientId, appointments,
      summaries: appointments.map(appointment => ({ ...appointment, keyPoints: ['Approved notes'], nextSteps: [] })) })
  };
  const sessionId = programme[3].sessionId;
  options.access = { async session(caller, id) { if (caller.id === staff.id && id === sessionId) return { ...target, sessionId }; } };
  const { router } = createAladinServices(options, stores);
  const call = await mount(t, router);
  const programmeResponse = await call('/client', { topic: 'programme', sessionId }, 'client');
  assert.equal(programmeResponse.status, 200);
  assert.deepEqual((await programmeResponse.json()).appointments.map((row: { sessionId: string }) => row.sessionId),
    programme.map(appointment => appointment.sessionId));
  assert.equal((await call('/client', { topic: 'programme', sessionId: 'other-session' }, 'client')).status, 404);
  const first = await (await call('/client', { topic: 'appointments' }, 'client')).json();
  assert.equal(first.appointments.length, 20);
  const second = await (await call('/client', { topic: 'appointments', after: first.nextCursor }, 'client')).json();
  assert.equal(second.appointments[0].sessionId, 'old-session-20');
  const staffResponse = await call('/admin', { kind: 'context', sessionId }, 'assigned');
  assert.equal(staffResponse.status, 200);
  const { context } = await staffResponse.json();
  assert.equal(context.appointments.length, 100);
  assert.equal(context.appointments[0].sessionId, sessionId);
  assert.equal(context.summaries[0].sessionId, sessionId);
  assert(context.appointments.slice(0, 4).every((row: { programmeId?: string }) => row.programmeId === 'programme-1'));
  const draft = await call('/admin', { kind: 'draft', sessionId }, 'assigned');
  assert.equal(draft.status, 200);
  assert(JSON.stringify(provider.inputs.at(-1)).includes(sessionId));
});
