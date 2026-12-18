import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { buffer } from 'node:stream/consumers';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { createStorageModule, StorageError } from '../../src/r2store/index.js';
import { createClientFactory } from '../../src/r2store/clients/r2-client.factory.js';
import { loadRegistry } from '../../src/r2store/config/storage.registry.js';
import { normalizeError } from '../../src/r2store/errors/storage.errors.js';
import { accountId, env, harness, mib, physicalScope, providerError, response, scope } from './test-transport.js';

const options = { scope, key: 'attachments/file' };
const hasCode = code => error => error instanceof StorageError && error.code === code;

test('preserves existing bucket keys and makes conditional uploads atomic', async () => {
  const key = 'payload/v1/request/response';
  let stored = false;
  const { storage, requests } = harness(request => {
    if (request.method === 'PUT') {
      assert.equal(request.path, '/private-email-test/' + key);
      assert.equal(request.headers['if-none-match'], '*');
      assert.equal(request.headers['cache-control'], 'no-store');
      if (stored) return providerError(412, 'PreconditionFailed');
      stored = true;
      return response(200, { etag: '"object"' });
    }
    assert.equal(request.query.prefix, 'payload/v1/');
    return response(200, { 'content-type': 'application/xml' },
      '<ListBucketResult><IsTruncated>false</IsTruncated><Contents><Key>' + key
      + '</Key><LastModified>2026-01-01T00:00:00Z</LastModified></Contents></ListBucketResult>');
  }, {
    grants: { mail: { email: { operations: ['upload', 'list'], objectPrefixes: ['payload/v1/', 'prompt/v1/'] } } },
  });

  const input = { key, body: Buffer.from('encrypted'), ifAbsent: true, cacheControl: 'no-store' };
  assert.equal((await storage.upload(input)).status, 'uploaded');
  await assert.rejects(storage.upload(input), error => hasCode('CONFLICT')(error) && error.context.status === 412);
  assert.equal((await storage.list({ prefix: 'payload/v1/' })).objects[0].key, key);
  await assert.rejects(storage.list({}), hasCode('ACCESS_DENIED'));
  await assert.rejects(storage.upload({ ...input, key: 'unrelated/file' }), hasCode('ACCESS_DENIED'));
  await assert.rejects(storage.upload({ ...input, body: Readable.from(['encrypted']) }), hasCode('INVALID_INPUT'));
  assert.equal(requests.length, 3);
});

test('validates enabled domains locally and supports registry-only additions', () => {
  assert.deepEqual(createStorageModule({ env: {} }), {});
  const { domains } = loadRegistry({ ...env, R2_ENABLED_DOMAINS: undefined });
  assert.equal(domains.get('email').endpoint, 'https://' + accountId + '.r2.cloudflarestorage.com');
  for (const override of [
    { R2_EMAIL_BUCKET: 'Invalid/bucket' },
    { R2_EMAIL_SECRET_ACCESS_KEY: '' },
    { R2_ENDPOINT: 'http://' + accountId + '.r2.cloudflarestorage.com' },
    { R2_ENDPOINT: 'https://' + accountId + '.r2.cloudflarestorage.com/?foo=bar' },
    { R2_ENDPOINT: 'https://example.com' },
    { R2_ACCOUNT_ID: 'invalid' },
    { R2_ENABLED_DOMAINS: 'email,email' },
    { R2_EMAIL_PART_SIZE_BYTES: '100' },
    { R2_EMAIL_MULTIPART_CONCURRENCY: '20' },
    { R2_EMAIL_ALLOWED_OPERATIONS: 'read' },
    { R2_EMAIL_SIGNED_DOWNLOADS: 'true' },
    { R2_EMAIL_SIGNED_MAX_EXPIRY_SECONDS: '901' },
    { R2_MAX_ATTEMPTS: '4' },
  ]) {
    assert.throws(() => createStorageModule({ env: { ...env, ...override } }), hasCode('INVALID_INPUT'));
  }
  const custom = createStorageModule({
    env: {
      ...env,
      R2_ENABLED_DOMAINS: 'reports',
      R2_REPORTS_ENDPOINT: 'https://' + 'b'.repeat(32) + '.eu.r2.cloudflarestorage.com',
      R2_REPORTS_BUCKET: 'private-reports',
      R2_REPORTS_ACCESS_KEY_ID: 'reports-id',
      R2_REPORTS_SECRET_ACCESS_KEY: 'reports-secret',
      R2_REPORTS_ALLOWED_OPERATIONS: 'list',
    },
    grants: { analytics: { reports: ['list'] } },
  });
  assert.equal(typeof custom.analytics.reports.list, 'function');
  assert.equal(custom.analytics.email, undefined);
});

test('generic R2 settings configure the files domain with defaults', () => {
  const generic = {
    R2_ACCOUNT_ID: accountId,
    R2_BUCKET: 'generic-files',
    R2_ACCESS_KEY_ID: 'generic-access-key',
    R2_SECRET_ACCESS_KEY: 'generic-secret-key',
  };
  const { domains } = loadRegistry(generic);
  assert.deepEqual([...domains.keys()], ['files']);
  assert.equal(domains.get('files').bucket, generic.R2_BUCKET);
  assert.equal(domains.get('files').maxObjectBytes, 100 * mib);
  assert.equal(domains.get('files').signedDownloads, false);
  const handles = createStorageModule({
    env: generic,
    grants: { uploadFeature: { files: ['upload'] } },
  });
  assert.equal(typeof handles.uploadFeature.files.upload, 'function');
  assert.deepEqual([...loadRegistry({
    ...generic, ...env, R2_ENABLED_DOMAINS: 'files,email',
  }).domains.keys()], ['files', 'email']);
  assert.throws(() => loadRegistry({ ...generic, R2_SECRET_ACCESS_KEY: '' }), hasCode('INVALID_INPUT'));
  assert.throws(() => loadRegistry({ ...generic, R2_FILES_BUCKET: 'different-files' }), hasCode('INVALID_INPUT'));
});

test('starts one client per endpoint and credential set', () => {
  const { domains, runtime } = loadRegistry(env);
  const configurations = [];
  const from = createClientFactory(runtime, options => {
    configurations.push(options);
    return {};
  });
  const policy = domains.get('email');
  const first = from(policy);
  assert.equal(first, from({ ...policy, bucket: 'different-bucket' }));
  assert.notEqual(first, from({ ...policy, credentials: { ...policy.credentials, secretAccessKey: 'new-key' } }));
  assert.notEqual(first, from({ ...policy, endpoint: 'https://' + 'b'.repeat(32) + '.r2.cloudflarestorage.com' }));
  assert.equal(configurations.length, 3);
  assert.equal(configurations[0].region, 'auto');
  assert.equal(configurations[0].maxAttempts, 3);
  assert.equal(configurations[0].retryMode, 'standard');
  assert.equal(configurations[0].requestHandler.throwOnRequestTimeout, true);
});

test('enforces domain grants, validates keys, and scopes guessed keys', async () => {
  assert.throws(() => createStorageModule({ env, grants: { mail: { reader: ['get'] } } }), hasCode('INVALID_INPUT'));
  assert.throws(() => createStorageModule({ env, grants: { mail: { email: ['copy'] } } }), hasCode('INVALID_INPUT'));
  const { storage, requests } = harness(request => response(
    request.path.endsWith('/objects/private') ? 404 : 200,
  ), { operations: ['head'] });
  await assert.rejects(storage.get(options), hasCode('ACCESS_DENIED'));
  await assert.rejects(storage.getSignedDownloadUrl(options), hasCode('ACCESS_DENIED'));
  for (const key of ['../secret', './file', 'a/../file', '/absolute', 'a//b', 'a/', 'a\\b', 'a/%2e%2e', 'a\nb', 'a\u0085b', 'a\ud800b', '中'.repeat(342)]) {
    await assert.rejects(storage.head({ ...options, key }), hasCode('INVALID_INPUT'));
  }
  for (const invalid of [{ tenantId: '../outside' }, { tenantId: 'tenant/a' }, { tenantId: '' },
    { userId: 'user-a' }, { tenantId: 'tenant-a', projectId: '~' }, { tenantId: 'tenant-a', workspaceId: 'x' }]) {
    await assert.rejects(storage.head({ ...options, scope: invalid }), hasCode('INVALID_INPUT'));
  }
  assert.equal(requests.length, 0);

  const guessed = 'd/email/t/tenant-b/u/~/p/project-a/objects/private';
  await assert.rejects(storage.head({ ...options, key: guessed }), hasCode('NOT_FOUND'));
  assert.equal(requests[0].path, '/private-email-test/' + physicalScope + guessed);
  await storage.head({ ...options, scope: { tenantId: 'tenant-a' } });
  assert.equal(requests[1].path, '/private-email-test/d/email/t/tenant-a/u/~/p/~/objects/attachments/file');
});

test('domains sharing a physical bucket still use separate namespaces', async () => {
  const { handles, requests } = harness(() => response(200), {
    overrides: {
      R2_ENABLED_DOMAINS: 'email,reader',
      R2_READER_BUCKET: env.R2_EMAIL_BUCKET,
      R2_READER_ACCESS_KEY_ID: env.R2_EMAIL_ACCESS_KEY_ID,
      R2_READER_SECRET_ACCESS_KEY: env.R2_EMAIL_SECRET_ACCESS_KEY,
    },
    grants: { mail: { email: ['head'] }, importer: { reader: ['head'] } },
  });
  await handles.mail.email.head(options);
  await handles.importer.reader.head(options);
  assert.equal(requests[0].path, '/private-email-test/' + physicalScope + options.key);
  assert.equal(requests[1].path, '/private-email-test/' + physicalScope.replace('/email/', '/reader/') + options.key);
});

test('streams ranged reads and returns normalized upload, head, copy, and delete results', async () => {
  const allowed = 'upload,get,head,exists,delete,list,copy';
  const { storage, events } = harness(request => {
    if (request.headers['x-amz-copy-source']) {
      assert.equal(request.headers['x-amz-copy-source'],
        'private-email-test/' + physicalScope + 'attachments/an%20image%3F');
      return response(200, {}, '<CopyObjectResult><ETag>"copied"</ETag></CopyObjectResult>');
    }
    if (request.method === 'PUT') {
      assert.deepEqual(request.body, Buffer.from('private contents'));
      assert.equal(request.headers['x-amz-meta-description'], 'sensitive metadata');
      return response(200, { etag: '"upload"' });
    }
    if (request.method === 'HEAD') {
      return response(200, { 'content-length': '16', 'content-type': 'text/plain', etag: '"upload"' });
    }
    if (request.method === 'GET') {
      assert.equal(request.headers.range, 'bytes=2-4');
      return response(206, { 'content-length': '3', 'content-range': 'bytes 2-4/16', etag: '"upload"' }, 'iva');
    }
    return response(204);
  }, { operations: [...allowed.split(',')], overrides: { R2_EMAIL_ALLOWED_OPERATIONS: allowed } });

  assert.deepEqual(await storage.upload({
    ...options, body: Readable.from(['private contents']), contentType: 'text/plain',
    contentLength: 16, metadata: { description: 'sensitive metadata' },
  }), { status: 'uploaded', key: options.key, contentType: 'text/plain', size: 16, etag: '"upload"' });
  assert.equal((await storage.head(options)).size, 16);
  const object = await storage.get({ ...options, range: { start: 2, end: 4 } });
  assert.equal(object.status, 'found');
  assert.equal(object.contentRange, 'bytes 2-4/16');
  assert.equal((await buffer(object.body)).toString(), 'iva');
  assert.equal((await storage.copy({
    scope, sourceKey: 'attachments/an image?', destinationKey: 'copy',
  })).etag, '"copied"');
  assert.equal(await storage.exists(options), true);
  assert.deepEqual(await storage.delete(options), { status: 'deleted', key: options.key });
  const logged = JSON.stringify(events);
  for (const item of ['private contents', 'sensitive metadata', 'attachments/file', 'tenant-a',
    env.R2_EMAIL_ACCESS_KEY_ID, env.R2_EMAIL_SECRET_ACCESS_KEY, env.R2_EMAIL_BUCKET]) {
    assert.equal(logged.includes(item), false);
  }
  assert.deepEqual(events.map(({ operation, bytes, correlationId }) => [operation, bytes, correlationId]), [
    ['upload', 16, 'req-1'], ['head', 0, 'req-1'], ['get', 3, 'req-1'],
    ['copy', 0, 'req-1'], ['exists', 0, 'req-1'], ['delete', 0, 'req-1'],
  ]);
});

test('exists returns false only for a confirmed missing object', async () => {
  const missing = harness(request => request.method === 'HEAD' ? response(404) : providerError(404, 'NoSuchKey'));
  assert.equal(await missing.storage.exists(options), false);
  assert.deepEqual(missing.requests.map(request => request.method), ['HEAD', 'GET']);
  await assert.rejects(missing.storage.head(options), hasCode('NOT_FOUND'));
  assert.equal((await missing.storage.delete(options)).status, 'deleted');

  const bucket = harness(request => request.method === 'HEAD' ? response(404) : providerError(404, 'NoSuchBucket'));
  await assert.rejects(bucket.storage.exists(options), error => hasCode('UNAVAILABLE')(error) && !error.retryable);
  const ambiguous = harness(request => request.method === 'HEAD' ? response(404) : providerError(404, 'OtherError'));
  await assert.rejects(ambiguous.storage.exists(options), hasCode('NOT_FOUND'));
  const forbidden = harness(() => response(403));
  await assert.rejects(forbidden.storage.exists(options), hasCode('ACCESS_DENIED'));
  assert.equal(forbidden.requests.length, 1);
});

test('list bounds the page, filters out-of-scope results, and binds cursors to scope and consumer', async () => {
  const xmlObject = key => '<Contents><Key>' + key + '</Key><Size>4</Size><ETag>"tag"</ETag></Contents>';
  const { storage, handles, requests } = harness(request => {
    assert.equal(request.query.prefix, physicalScope + 'attachments/');
    assert.equal(request.query['max-keys'], '1');
    if (request.query['continuation-token'] === 'opaque+/=') {
      return response(200, {}, '<ListBucketResult><IsTruncated>false</IsTruncated>'
        + xmlObject(physicalScope + 'attachments/b') + '</ListBucketResult>');
    }
    return response(200, {}, '<ListBucketResult><IsTruncated>true</IsTruncated>'
      + '<NextContinuationToken>opaque+/=</NextContinuationToken>'
      + xmlObject('t/other-tenant/u/~/p/~/objects/attachments/secret')
      + xmlObject(physicalScope + 'elsewhere/secret')
      + xmlObject(physicalScope + 'attachments/a')
      + xmlObject(physicalScope + 'attachments/c') + '</ListBucketResult>');
  }, { grants: { mail: { email: ['list'] }, jobs: { email: ['list'] } } });

  const params = { scope, prefix: 'attachments/', limit: 1 };
  const page = await storage.list(params);
  assert.equal(page.status, 'listed');
  assert.deepEqual(page.objects.map(item => item.key), ['attachments/a']);
  assert.ok(page.cursor);
  const next = await storage.list({ ...params, cursor: page.cursor });
  assert.deepEqual(next.objects.map(item => item.key), ['attachments/b']);
  assert.equal(next.cursor, undefined);
  await assert.rejects(storage.list({ ...params, cursor: page.cursor + 'i' }), hasCode('INVALID_INPUT'));
  await assert.rejects(storage.list({ ...params, prefix: 'other/', cursor: page.cursor }), hasCode('INVALID_INPUT'));
  await assert.rejects(storage.list({
    ...params, scope: { ...scope, tenantId: 'tenant-b' }, cursor: page.cursor,
  }), hasCode('INVALID_INPUT'));
  await assert.rejects(handles.jobs.email.list({ ...params, cursor: page.cursor }), hasCode('INVALID_INPUT'));
  await assert.rejects(storage.list({ ...params, limit: 1001 }), hasCode('INVALID_INPUT'));
  assert.equal(requests.length, 2);
});

test('signing is scoped, policy controlled, and does not log the URL', async () => {
  const operation = 'getSignedDownloadUrl';
  const { storage, events, requests } = harness(() => assert.fail('signing made a network call'), {
    overrides: { R2_EMAIL_SIGNED_DOWNLOADS: 'true', R2_EMAIL_ALLOWED_OPERATIONS: operation },
    operations: [operation],
  });
  const signed = await storage.getSignedDownloadUrl(options);
  const url = new URL(signed.url);
  assert.equal(signed.expiresIn, 300);
  assert.equal(url.pathname, '/private-email-test/' + physicalScope + options.key);
  assert.equal(url.searchParams.get('X-Amz-Expires'), '300');
  assert.equal((await storage.getSignedDownloadUrl({ ...options, expiresIn: 900 })).expiresIn, 900);
  await assert.rejects(storage.getSignedDownloadUrl({ ...options, expiresIn: 901 }), hasCode('INVALID_INPUT'));
  assert.equal(requests.length, 0);
  assert.equal(JSON.stringify(events).includes('X-Amz-'), false);
});

test('normalizes provider errors without exposing their messages', () => {
  for (const [name, httpStatusCode, expected, retryable] of [
    ['InvalidRange', 416, 'INVALID_INPUT', false], ['AccessDenied', 403, 'ACCESS_DENIED', false],
    ['NoSuchKey', 404, 'NOT_FOUND', false], ['EntityTooLarge', 400, 'SIZE_LIMIT_EXCEEDED', false],
    ['TimeoutError', undefined, 'TIMEOUT', true], ['AbortError', undefined, 'TIMEOUT', false],
    ['SlowDown', 503, 'RATE_LIMITED', true], ['ServiceUnavailable', 503, 'UNAVAILABLE', true],
    ['PreconditionFailed', 412, 'CONFLICT', false], ['Error', undefined, 'STORAGE_ERROR', false],
  ]) {
    const result = normalizeError({
      name, $metadata: { httpStatusCode, requestId: 'safe-id' }, message: 'secret', cause: 'more secrets',
    });
    assert.equal(result.code, expected);
    assert.equal(result.retryable, retryable);
    assert.equal(result.context.requestId, 'safe-id');
    assert.equal(String(result).includes('secret') || JSON.stringify(result).includes('secret'), false);
  }
});

test('SDK retries are bounded and permanent errors are not retried', { timeout: 10_000 }, async () => {
  const transient = harness(() => response(503));
  await assert.rejects(transient.storage.head(options), error => hasCode('UNAVAILABLE')(error) && error.retryable);
  assert.equal(transient.requests.length, 3);
  assert.equal(transient.events[0].retryCount, 2);
  const forbidden = harness(() => response(403));
  await assert.rejects(forbidden.storage.head(options), hasCode('ACCESS_DENIED'));
  assert.equal(forbidden.requests.length, 1);
  assert.equal(forbidden.events[0].retryCount, 0);
});

test('deadline aborts a stalled request and caller cancellation destroys a download', { timeout: 5_000 }, async () => {
  const stalled = harness((request, signal) => new Promise((_, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  }), { overrides: { R2_OPERATION_TIMEOUT_MS: '80' } });
  await assert.rejects(stalled.storage.head(options), error => hasCode('TIMEOUT')(error) && error.retryable);
  assert.equal(stalled.requests.length, 1);

  const source = new Readable({ read() {} });
  const controller = new AbortController();
  const { storage, events } = harness(() => response(200, {}, source));
  const object = await storage.get({ ...options, signal: controller.signal });
  controller.abort(new Error('sensitive reason'));
  await assert.rejects(buffer(object.body), error => hasCode('TIMEOUT')(error) && !error.retryable);
  await delay(0);
  assert.equal(source.destroyed, true);
  assert.equal(events[0].outcome, 'TIMEOUT');
});
