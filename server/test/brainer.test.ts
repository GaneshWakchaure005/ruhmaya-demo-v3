import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { BrainerError, configurationSchema, routeSchema } from '../src/brainer/contracts.js';
import type { Capability, Result } from '../src/brainer/contracts.js';
import { MemoryObjects } from '../src/brainer/object-store.js';
import { DemoProvider, demoModels, localConfiguration } from '../src/brainer/demo.js';
import { createHttp } from '../src/brainer/http.js';
import { InferenceEngine, inferenceMethods } from '../src/brainer/inference.js';
import { Management } from '../src/brainer/management.js';
import { loadWrappingKeys, localKeys, PayloadVault, payloadPrefix, promptPrefix } from '../src/brainer/payload.js';
import { OpenRouter } from '../src/brainer/provider.js';
import type { InferenceProvider, ProviderCall } from '../src/brainer/provider.js';
import { activeVersion, collectionName, MemoryRepository } from '../src/brainer/repository.js';
import type { Repository } from '../src/brainer/repository.js';
import { buildRuntime } from '../src/brainer/runtime.js';
import { scopedKey } from '../src/brainer/security.js';
import { CaptureStorage } from '../src/brainer/storage.js';

const code = (expected: string) => (error: unknown) => error instanceof BrainerError && error.code === expected;
const sdkInput = (id = randomUUID(), text = 'hello') => ({
  requestId: id, input: { messages: [{ role: 'user' as const, content: text }] }
});

async function fixture(provider: InferenceProvider = new DemoProvider(), repository: Repository = new MemoryRepository(), objects = new MemoryObjects()) {
  const keys = localKeys();
  const vault = new PayloadVault(objects, keys.writer, keys.reader);
  const storage = new CaptureStorage(repository, vault);
  const inference = new InferenceEngine(repository, provider, storage);
  const admin = new Management(repository, provider, storage, inference);
  const sdk = inferenceMethods(async () => inference);
  const configuration = localConfiguration();
  configuration.capture.request = true;
  configuration.capture.response = true;
  await admin.seedLocal(configuration, demoModels);
  return { repository, objects, vault, storage, inference, admin, sdk, memory: true, providerConfigured: true };
}

test('deduplicates requests and stores only encrypted payloads', async () => {
  const { repository, objects, vault, storage, sdk } = await fixture();
  const raw = 'Hello with api_key=secret-value and https://example.com/file?access_token=another-secret';
  const request = sdkInput(randomUUID(), raw);
  const result = await sdk.text.low(request);
  assert.equal(result.output.text, raw);
  await assert.rejects(sdk.text.low(request), code('CONFLICT'));
  const id = scopedKey(request.requestId);
  const metadata = await repository.get('requests', id);
  assert.equal(metadata?.attempts.length, 1);
  assert.equal(metadata?.status, 'success');
  assert.equal(metadata?.model, 'local/compact');
  assert(!JSON.stringify(metadata).includes(raw));
  const key = payloadPrefix + id + '/request';
  const envelope = Buffer.from(await objects.read(key, 100_000)).toString();
  assert(!envelope.includes('hello') && !envelope.includes('secret-value'));
  assert.equal(JSON.parse(envelope).v, 1);
  await assert.rejects(vault.read(key, { requestKey: randomUUID(), phase: 'request' }));
  await assert.rejects(storage.read({ id: 'other', role: 'analyst' }, id, 'request'), code('FORBIDDEN'));
  const payload = JSON.stringify(await storage.read({ id: 'reader', role: 'payload-reader' }, id, 'request'));
  assert(payload.includes('Hello with') && payload.includes('[REDACTED]') && payload.includes('https://example.com/file'));
  assert(!payload.includes('secret-value') && !payload.includes('another-secret'));
});

test('wraps payloads with a public key and opens them with a separate private key', async t => {
  const directory = await mkdtemp(join(process.cwd(), '.brainer-key-test-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const publicFile = join(directory, 'public.pem');
  const privateFile = join(directory, 'private.pem');
  const pair = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' }
  });
  await Promise.all([
    writeFile(publicFile, pair.publicKey),
    writeFile(privateFile, pair.privateKey, { mode: 0o600 })
  ]);
  const objects = new MemoryObjects();
  const { writer } = await loadWrappingKeys(publicFile);
  const { reader } = await loadWrappingKeys(undefined, privateFile);
  const inference = new PayloadVault(objects, writer);
  const management = new PayloadVault(objects, undefined, reader);
  assert.equal(inference.canRead, false);
  assert.equal(management.canWrite, false);
  const binding = { requestKey: randomUUID(), phase: 'request' as const };
  await inference.write('key', binding, { message: 'encrypted' });
  assert.deepEqual(await management.read('key', binding), { message: 'encrypted' });
  await assert.rejects(management.read('key', { ...binding, requestKey: randomUUID() }));
  assert((await loadWrappingKeys(publicFile, privateFile)).writer);
});

test('wraps and unwraps payloads using a 32-to-512 character password secret', async () => {
  const secret = 'p'.repeat(40);
  await assert.rejects(() => loadWrappingKeys(undefined, undefined, 'too-short-secret'), /32 to 512 characters/);
  await assert.rejects(() => loadWrappingKeys('public.pem', undefined, secret), /either BRAINER_PAYLOAD_SECRET/i);
  const { writer, reader } = await loadWrappingKeys(undefined, undefined, secret);
  const objects = new MemoryObjects();
  const vault = new PayloadVault(objects, writer, reader);
  const binding = { requestKey: randomUUID(), phase: 'request' as const };
  await vault.write('secret-key', binding, { message: 'secret-encrypted' });
  const reloaded = await loadWrappingKeys(undefined, undefined, secret);
  const managementVault = new PayloadVault(objects, reloaded.writer, reloaded.reader);
  assert.deepEqual(await managementVault.read('secret-key', binding), { message: 'secret-encrypted' });
  const wrong = await loadWrappingKeys(undefined, undefined, 'x'.repeat(40));
  const wrongVault = new PayloadVault(objects, wrong.writer, wrong.reader);
  await assert.rejects(wrongVault.read('secret-key', binding));
});

test('uses a configured model fallback and preserves unknown metrics', async () => {
  class FallbackProvider extends DemoProvider {
    override async generate<C extends Capability>(call: ProviderCall<C>): Promise<Result<C>> {
      if (call.model.id === 'local/compact') throw new BrainerError('PROVIDER', true, 503);
      const result = await super.generate(call);
      return { ...result, usage: {} };
    }
  }
  const { admin, repository, sdk } = await fixture(new FallbackProvider());
  const version = await activeVersion(repository);
  version.value.routes.text!.low!.fallbacks = ['local/standard'];
  await admin.changeConfig('admin', version._id, version.value);
  const request = sdkInput();
  const result = await sdk.text.low(request);
  assert.equal(result.model, 'local/standard');
  assert.equal(result.usage.reportedUsd, undefined);
  const metadata = await repository.get('requests', scopedKey(request.requestId));
  assert.equal(metadata?.status, 'success');
  assert.equal(metadata?.retries, 1);
  assert.deepEqual(metadata?.attempts.map(attempt => [attempt.requestedModel, attempt.status]), [['local/compact', 'error'], ['local/standard', 'success']]);
  const [aggregate] = await repository.find('usage');
  assert.equal(aggregate.inputTokenSamples, 0);
  assert.equal(aggregate.reportedSamples, 0);
  assert.equal(aggregate.unknownCosts, 2);
});

test('does not retry after a stream delivers output and settles cancelled or stalled streams', async () => {
  const streamed: string[] = [];
  class StreamingProvider extends DemoProvider {
    override async *stream(call: ProviderCall<'text' | 'vision'>) {
      streamed.push(call.model.id);
      call.observe({ model: call.model.id, provider: 'test', usage: {} });
      yield { text: 'first' };
      yield { text: 'second' };
      yield { text: 'third' };
      throw new BrainerError('PROVIDER', true, 503);
    }
  }
  const { admin, repository, sdk } = await fixture(new StreamingProvider());
  const version = await activeVersion(repository);
  const route = version.value.routes.text!.low!;
  Object.assign(route, { fallbacks: ['local/standard'], retries: 2, timeoutMs: 130, deadlineMs: 800 });
  await admin.changeConfig('admin', version._id, version.value);
  const complete = sdkInput();
  const chunks: string[] = [];
  await assert.rejects(async () => {
    for await (const chunk of sdk.text.low.stream(complete)) chunks.push(chunk.text!);
  }, code('PROVIDER'));
  assert.deepEqual(chunks, ['first', 'second', 'third']);
  assert.deepEqual(streamed, ['local/compact']);
  const cancelled = sdkInput();
  for await (const chunk of sdk.text.low.stream(cancelled)) {
    assert.equal(chunk.text, 'first');
    break;
  }
  const stopped = await repository.get('requests', scopedKey(cancelled.requestId));
  assert.equal(stopped?.status, 'cancelled');
  const stalled = sdkInput();
  const iterator = sdk.text.low.stream(stalled)[Symbol.asyncIterator]();
  assert.equal((await iterator.next()).value?.text, 'first');
  await delay(180);
  await assert.rejects(iterator.next(), code('TIMEOUT'));
  const blocked = await repository.get('requests', scopedKey(stalled.requestId));
  assert.equal(blocked?.status, 'error');
  assert.equal(blocked?.attempts.length, 1);
});

test('reports failed captures and applies global fail-open and fail-closed policies', async () => {
  class OfflineObjects extends MemoryObjects {
    override async write() { throw new Error('R2 unavailable'); }
  }
  const { admin, repository, sdk } = await fixture(undefined, undefined, new OfflineObjects());
  const open = sdkInput();
  assert.equal((await sdk.text.low(open)).output.text, 'hello');
  const openKey = scopedKey(open.requestId);
  assert.equal((await repository.get('payloads', payloadPrefix + openKey + '/request'))?.status, 'failed');
  const config = await activeVersion(repository);
  config.value.capture.failure = 'closed';
  await admin.changeConfig('admin', config._id, config.value);
  const closed = sdkInput();
  await assert.rejects(sdk.text.low(closed), code('CAPTURE'));
  const closedKey = scopedKey(closed.requestId);
  assert.equal((await repository.get('requests', closedKey))?.attempts.length, 0);
  assert.equal((await repository.get('payloads', payloadPrefix + closedKey + '/request'))?.status, 'failed');
});

test('reconciles delayed provider metadata and substitutes actual cost once', async () => {
  class DelayedProvider extends DemoProvider {
    override async generate<C extends Capability>(call: ProviderCall<C>): Promise<Result<C>> {
      const result = await super.generate(call);
      return { ...result, provider: undefined, usage: { inputTokens: 20, outputTokens: 10 } };
    }
    override async reconcile() {
      return { model: 'local/compact', provider: 'Verified provider', usage: { inputTokens: 21, outputTokens: 11, reportedUsd: .004 } };
    }
  }
  const { inference, repository, sdk } = await fixture(new DelayedProvider());
  const request = sdkInput();
  await sdk.text.low(request);
  const id = scopedKey(request.requestId);
  const recorded = (await repository.get('requests', id))!;
  assert(recorded.usage.estimatedUsd && recorded.reconcilesAt);
  recorded.reconcilesAt = Date.now() - 1;
  recorded.attempts[0].nextReconcileAt = recorded.reconcilesAt;
  await repository.put('requests', recorded);
  await Promise.all([inference.maintain(), inference.maintain()]);
  const fixed = await repository.get('requests', id);
  assert.equal(fixed?.usage.reportedUsd, .004);
  assert.equal(fixed?.usage.estimatedUsd, undefined);
  assert.equal(fixed?.provider, 'Verified provider');
  const [ledger] = await repository.find('ledgers');
  assert.equal(ledger.spent, 4_000_000);
  const [usage] = await repository.find('usage');
  assert.equal(usage.count, 1);
  assert.equal(usage.inputTokens, 21);
  assert.equal(usage.estimatedSamples, 0);
  assert.equal(usage.reportedUnits, 4_000_000);
});

test('keeps legacy captures readable and preserves objects during maintenance', async () => {
  const { sdk, repository, objects, storage } = await fixture();
  const request = sdkInput();
  await sdk.text.low(request);
  const id = scopedKey(request.requestId);
  const key = payloadPrefix + id + '/request';
  const record = (await repository.get('payloads', key))!;
  const metadata = (await repository.get('requests', id))!;
  assert.equal(Object.hasOwn(record, 'expiresAt'), false);
  assert.equal(Object.hasOwn(metadata, 'deleteAt'), false);
  const past = Date.now() - 1;
  const legacyPayload = { ...record, expiresAt: past, checkAfter: past };
  const legacyRequest = { ...metadata, deleteAt: new Date(past) };
  await repository.put('payloads', legacyPayload);
  await repository.put('requests', legacyRequest);
  const actor = { role: 'admin', id: 'admin' } as const;
  const original = await storage.read(actor, id, 'request');
  await storage.maintain();
  assert.equal(await objects.exists(key), true);
  assert.equal((await repository.get('payloads', key))?.status, 'stored');
  assert.equal((await repository.get('requests', id))?.status, 'success');
  assert.deepEqual(await storage.read(actor, id, 'request'), original);

  await repository.remove('requests', id);
  await repository.put('payloads', legacyPayload);
  await storage.maintain();
  assert.equal(await objects.exists(key), true);
  assert.equal((await repository.get('payloads', key))?.status, 'stored');
});

test('OpenRouter parses chunked SSE and audio responses without fabricating usage', async () => {
  const calls: string[] = [];
  const adapter = new OpenRouter('stub-key', async (url, request) => {
    calls.push(String(url));
    const body = JSON.parse(String(request?.body));
    assert.equal(body.model, 'local/compact');
    if (String(url).endsWith('/audio/speech')) return new Response(new Uint8Array([7, 11]), { headers: { 'Content-Type': 'audio/wav', 'X-Generation-ID': 'gen-speech' } });
    assert.equal(body.stream_options.include_usage, true);
    const text = 'data: {"model":"actual","provider":"provider","id":"gen-sse","choices":[{"delta":{"content":"é"}}]}\r\n\r\ndata: {"usage":{"prompt_tokens":3,"completion_tokens":4,"cost":0}}\n\ndata: [DONE]\n\n';
    const bytes = new TextEncoder().encode(text);
    const source = new ReadableStream({ start(controller) {
      for (let i = 0; i < bytes.length; i += 3) controller.enqueue(bytes.subarray(i, i + 3));
      controller.close();
    } });
    return new Response(source);
  });
  const route = routeSchema.parse({ primary: 'local/compact' });
  const base = { model: demoModels[0], route, signal: new AbortController().signal, observe: () => undefined };
  const chunks = [];
  for await (const chunk of adapter.stream({ ...base, capability: 'text', input: { messages: [{ role: 'user', content: 'hello' }] } })) chunks.push(chunk);
  assert.equal(chunks[0].text, 'é');
  assert.equal(chunks[1].usage?.reportedUsd, 0);
  assert.equal(chunks[1].usage?.inputTokens, 3);
  const speech = await adapter.generate({ ...base, capability: 'speech', input: { input: 'hello', voice: 'default' } });
  assert.deepEqual([...speech.output.audio], [7, 11]);
  assert.equal(speech.generationId, 'gen-speech');
  assert.equal(speech.usage.reportedUsd, undefined);
  assert.equal(calls.length, 2);
});

test('streams speech bytes and image previews through the typed SDK', async () => {
  const adapter = new OpenRouter('stub-key', async (url, request) => {
    if (String(url).endsWith('/audio/speech')) {
      return new Response(new Uint8Array([1, 3, 5]), { headers: { 'content-type': 'audio/mpeg' } });
    }
    const body = JSON.parse(String(request?.body));
    assert.equal(body.stream, true);
    assert.equal(body.response_format, undefined);
    const events = [
      { type: 'image_generation.partial_image', partial_image_index: 0, b64_json: 'cHJldmlldw==' },
      { type: 'image_generation.completed', b64_json: 'ZmluYWw=', media_type: 'image/png', usage: { cost: .02 } }
    ];
    return new Response(events.map(event => 'data: ' + JSON.stringify(event) + '\n\n').join('') + 'data: [DONE]\n\n', {
      headers: { 'content-type': 'text/event-stream' }
    });
  });
  const { sdk, repository } = await fixture(adapter);
  const bytes: number[] = [];
  for await (const chunk of sdk.speech.low.stream({
    requestId: randomUUID(), input: { input: 'hello', voice: 'alloy' }
  })) {
    bytes.push(...chunk.audio);
    assert.equal(chunk.contentType, 'audio/mpeg');
  }
  assert.deepEqual(bytes, [1, 3, 5]);
  const requestId = randomUUID();
  const partials: boolean[] = [];
  for await (const chunk of sdk.image.low.stream({ requestId, input: { prompt: 'a tree' } })) {
    partials.push(chunk.partial);
    if (!chunk.partial) assert.equal(chunk.usage?.reportedUsd, .02);
  }
  assert.deepEqual(partials, [true, false]);
  const row = await repository.get('requests', scopedKey(requestId));
  assert.equal(row?.usage.reportedUsd, .02);
  assert.equal(row?.attempts[0].status, 'success');
});

test('sends structured video frame images and returns a completed job', async () => {
  const adapter = new OpenRouter('stub-key', async (url, request) => {
    assert(String(url).endsWith('/videos'));
    assert.deepEqual(JSON.parse(String(request?.body)).frame_images, [
      { type: 'image_url', frame_type: 'first_frame', image_url: { url: 'https://example.com/frame.png' } }
    ]);
    return Response.json({ status: 'completed', id: 'job-1', generation_id: 'gen-1', unsigned_urls: ['https://openrouter.ai/api/v1/videos/job-1/content'], usage: { cost: 1.25 } }, { status: 202 });
  });
  const { sdk } = await fixture(adapter);
  const result = await sdk.video.low({
    requestId: randomUUID(), input: {
      prompt: 'A tree moves in the wind', resolution: '4K',
      frame_images: [{ type: 'image_url', frame_type: 'first_frame', image_url: { url: 'https://example.com/frame.png' } }]
    }
  });
  assert.equal(result.output.jobId, 'job-1');
  assert.equal(result.output.requiresAuthorization, true);
  assert.equal(result.usage.reportedUsd, 1.25);
});

test('management routes open directly and keep payload reads uncached', async t => {
  const runtime = await fixture();
  const app = createHttp({ ...runtime, memory: false });
  const server = app.listen(0, '127.0.0.1');
  t.after(() => server.close());
  await new Promise<void>((resolve, reject) => server.once('listening', resolve).once('error', reject));
  const address = server.address();
  assert(address && typeof address === 'object');
  const root = 'http://127.0.0.1:' + address.port;
  const call = (path: string, init?: RequestInit) => fetch(root + path, init);
  const first = sdkInput();
  await runtime.sdk.text.low(first);
  const second = sdkInput();
  await runtime.sdk.text.low(second);
  const [streamed] = await runtime.repository.find('requests', { requestId: first.requestId });
  streamed.attempts[0].latencyMs = 600;
  streamed.attempts[0].ttftMs = 200;
  streamed.ttftMs = 200;
  await runtime.repository.put('requests', streamed);
  const [instant] = await runtime.repository.find('requests', { requestId: second.requestId });
  instant.attempts[0].latencyMs = 0;
  await runtime.repository.put('requests', instant);
  const requestList = await call('/api/requests');
  assert.equal(requestList.status, 200);
  const { rows } = await requestList.json();
  assert.equal(rows.length, 2);
  assert.equal(rows.find((item: { requestId: string }) => item.requestId === second.requestId).outputTokensPerSecond, undefined);
  const { rows: [row] } = await (await call('/api/requests?query=' + first.requestId)).json();
  assert.equal(row.requestId, first.requestId);
  assert.equal(row.usage.inputTokens, 12);
  assert.equal(row.usage.outputTokens, 8);
  assert.equal(row.ttftMs, 200);
  assert.equal(row.outputTokensPerSecond, 20);
  const payloadPath = '/api/requests/' + row._id + '/payload/request';
  const browserPayload = await call(payloadPath);
  assert.equal(browserPayload.status, 200);
  assert.match(browserPayload.headers.get('cache-control')!, /no-store/);
  const storage = await (await call('/api/storage')).json();
  assert(!Object.hasOwn(storage, 'retention'));
  assert(storage.recent.every((item: { createdAt?: number }) => typeof item.createdAt === 'number' && !Object.hasOwn(item, 'expiresAt')));
  assert.equal((await call('/api/configuration')).status, 200);
  const health = await (await call('/api/health')).json();
  assert.equal(health.mode, 'production');
  assert.equal(health.openRouter, undefined);
  assert.equal((await call('/api/models/refresh', { method: 'POST', headers: { 'Sec-Fetch-Site': 'cross-site' } })).status, 403);
  assert.equal((await call('/api/models/refresh', { method: 'POST' })).status, 200);
});

test('tests a configured text route without authentication and locks requests to the free model router', async t => {
  const runtime = await fixture();
  await runtime.repository.put('models', {
    ...demoModels[0], _id: 'openrouter/free', id: 'openrouter/free', name: 'Free Models Router',
    pricing: { prompt: 0, completion: 0 }
  });
  const app = createHttp({ ...runtime, memory: false });
  const server = app.listen(0, '127.0.0.1');
  t.after(() => server.close());
  await new Promise<void>((resolve, reject) => server.once('listening', resolve).once('error', reject));
  const address = server.address();
  assert(address && typeof address === 'object');
  const root = 'http://127.0.0.1:' + address.port;
  const call = (body: unknown) => fetch(root + '/api/test-chat', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
  });
  const base = { tier: 'low' };
  const routed = await call({ ...base, messages: [{ role: 'user', content: 'hello route' }] });
  assert.equal(routed.status, 200);
  const routedBody = await routed.json();
  assert.equal(routedBody.text, 'hello route');
  assert.equal(routedBody.model, 'openrouter/free');
  const [routedRecord] = await runtime.repository.find('requests', { requestId: routedBody.requestId });
  assert.equal(routedRecord?.model, 'openrouter/free');
  const explicitFree = await call({ ...base, model: 'openrouter/free', messages: [{ role: 'user', content: 'hello free' }] });
  assert.equal(explicitFree.status, 200);
  assert.equal((await explicitFree.json()).model, 'openrouter/free');
  assert.equal((await call({ ...base, model: 'local/standard', messages: [{ role: 'user', content: 'hello override' }] })).status, 400);
  assert.equal((await call({ ...base, model: 'missing/model', messages: [{ role: 'user', content: 'hello' }] })).status, 400);
});

async function exerciseTransactions(repository: Repository) {
  const { admin, sdk } = await fixture(undefined, repository);
  const initial = await activeVersion(repository);
  const updated = configurationSchema.parse(initial.value);
  updated.monthlyBudgetUsd = .1;
  updated.routes.text!.low!.reserveUsd = .1;
  const saved = await admin.changeConfig('admin', initial._id, updated);
  const legacy = { ...saved, value: { ...saved.value, retention: { metadataDays: 30, payloadDays: 30, errorDays: 90 } } };
  await repository.put('versions', legacy);
  assert.deepEqual((await activeVersion(repository)).value, saved.value);
  const requests = await Promise.allSettled([sdk.text.low(sdkInput()), sdk.text.low(sdkInput())]);
  assert.equal(requests.filter(item => item.status === 'fulfilled').length, 1);
  assert.equal(requests.filter(item => item.status === 'rejected' && code('BUDGET')(item.reason)).length, 1);
  const [ledger] = await repository.find('ledgers');
  assert.equal(ledger.reserved, 0);
  assert.equal(ledger.spent, 28_000);
  const attempts = await Promise.allSettled([
    admin.changeConfig('admin', saved._id, updated),
    admin.changeConfig('admin', saved._id, updated)
  ]);
  assert.equal(attempts.filter(item => item.status === 'fulfilled').length, 1);
  assert.equal(attempts.filter(item => item.status === 'rejected' && code('CONFLICT')(item.reason)).length, 1);
  const current = await activeVersion(repository);
  const restored = await admin.changeConfig('admin', current._id, undefined, 'initial');
  assert.equal(restored.restoredFrom, 'initial');
  assert.equal(restored.value.monthlyBudgetUsd, null);
  assert.equal(restored.value.requestsPerMinute, 60);
  assert.deepEqual(restored.value.routes, {});
  const restoredLegacy = await admin.changeConfig('admin', restored._id, undefined, saved._id);
  assert.deepEqual(restoredLegacy.value, saved.value);
  assert((await repository.find('versions')).length >= 4);
}

test('prefixes all MongoDB collections with brainer_ and R2 folders with r2store_', () => {
  assert.equal(collectionName('models'), 'brainer_models');
  assert.equal(collectionName('requests'), 'brainer_requests');
  assert.equal(payloadPrefix, 'r2store_payload/v1/');
  assert.equal(promptPrefix, 'r2store_prompt/v1/');
});

test('reserves budgets and versions atomically in the in-memory adapter', async () => exerciseTransactions(new MemoryRepository()));
test('uses the application database and reserves budgets and versions atomically in a MongoDB replica set', { skip: !process.env.BRAINER_TEST_MONGODB_URI }, async () => {
  const { MongoClient } = await import('mongodb');
  const uri = process.env.BRAINER_TEST_MONGODB_URI!;
  const name = 'brainer_test_' + randomUUID().replace(/-/g, '');
  const client = await new MongoClient(uri).connect();
  try {
    const db = client.db(name);
    const collections = (['requests', 'payloads'] as const).map(collectionName);
    await Promise.all(['requests', ...collections].map(collection => db.collection(collection).createIndex({ deleteAt: 1 }, { expireAfterSeconds: 0 })));
    const { repository } = await buildRuntime({
      MONGODB_URI: uri,
      MONGODB_DATABASE: name,
      BRAINER_MONGODB_URI: 'mongodb://legacy-brainer.invalid',
      BRAINER_MONGODB_DATABASE: 'legacy_brainer'
    });
    try {
      for (const collection of collections) {
        const indexes = await db.collection(collection).listIndexes().toArray();
        assert(indexes.every(index => index.name !== 'deleteAt_1'));
      }
      const application = await db.collection('requests').listIndexes().toArray();
      assert(application.some(index => index.name === 'deleteAt_1' && index.expireAfterSeconds === 0));
      const rates = await db.collection(collectionName('rates')).listIndexes().toArray();
      assert(rates.some(index => index.name === 'deleteAt_1' && index.expireAfterSeconds === 0));
      await exerciseTransactions(repository);
    } finally {
      await repository.close();
    }
  } finally {
    try { await client.db(name).dropDatabase(); }
    finally { await client.close(); }
  }
});
