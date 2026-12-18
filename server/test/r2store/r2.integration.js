import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import { text } from 'node:stream/consumers';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { AbortMultipartUploadCommand, ListMultipartUploadsCommand } from '@aws-sdk/client-s3';
import { createStorageModule } from '../../src/r2store/index.js';
import { createClientFactory } from '../../src/r2store/clients/r2-client.factory.js';
import { loadRegistry } from '../../src/r2store/config/storage.registry.js';
import { scopePrefix } from '../../src/r2store/policies/storage.policy.js';

const ops = ['upload', 'get', 'head', 'exists', 'delete', 'list', 'getSignedDownloadUrl'];
const mib = 1024 ** 2;
const enabled = process.env.R2_RUN_INTEGRATION === '1';

test('dedicated non-production Cloudflare R2 bucket', {
  skip: enabled ? false : 'set R2_RUN_INTEGRATION=1 with dedicated R2_TEST_* credentials',
  timeout: 120_000,
}, async t => {
  const env = {
    R2_ENABLED_DOMAINS: 'integration',
    R2_ACCOUNT_ID: process.env.R2_TEST_ACCOUNT_ID,
    R2_ENDPOINT: process.env.R2_TEST_ENDPOINT,
    R2_INTEGRATION_BUCKET: process.env.R2_TEST_BUCKET,
    R2_INTEGRATION_ACCESS_KEY_ID: process.env.R2_TEST_ACCESS_KEY_ID,
    R2_INTEGRATION_SECRET_ACCESS_KEY: process.env.R2_TEST_SECRET_ACCESS_KEY,
    R2_INTEGRATION_ALLOWED_OPERATIONS: ops.join(','),
    R2_INTEGRATION_SIGNED_DOWNLOADS: 'true',
    R2_INTEGRATION_MULTIPART_CONCURRENCY: '1',
    R2_OPERATION_TIMEOUT_MS: '45000',
  };
  const events = [];
  const storage = createStorageModule({
    env,
    grants: { test: { integration: ops } },
    telemetry: { record: event => events.push(event) },
  }).test.integration;
  const scope = { tenantId: 'r2-test-' + randomUUID() };

  await t.test('CRUD, signed URL expiry, pagination and missing objects', async sub => {
    const key = 'objects/file';
    const second = 'objects/second';
    sub.after(async () => {
      await Promise.all([storage.delete({ scope, key }), storage.delete({ scope, key: second })]);
    });
    const contents = 'read from dedicated R2';
    assert.equal(await storage.exists({ scope, key }), false);
    await assert.rejects(storage.get({ scope, key }), { code: 'NOT_FOUND' });
    await assert.rejects(storage.head({ scope, key }), { code: 'NOT_FOUND' });
    const result = await storage.upload({
      scope, key, body: Readable.from([contents]), contentType: 'text/plain', metadata: { origin: 'integration' },
    });
    assert.ok(result.etag);
    assert.equal(result.size, Buffer.byteLength(contents));
    await storage.upload({ scope, key: second, body: new Uint8Array(0) });
    assert.equal(await storage.exists({ scope, key }), true);
    const head = await storage.head({ scope, key });
    assert.equal(head.contentType, 'text/plain');
    assert.equal(head.metadata.origin, 'integration');
    assert.equal(head.etag, result.etag);
    assert.equal(await text((await storage.get({ scope, key })).body), contents);
    assert.equal(await text((await storage.get({ scope, key, range: { start: 0, end: 3 } })).body), 'read');
    const page = { scope, prefix: 'objects/', limit: 1 };
    const first = await storage.list(page);
    assert.deepEqual(first.objects.map(object => object.key), [key]);
    assert.ok(first.cursor);
    const next = await storage.list({ ...page, cursor: first.cursor });
    assert.deepEqual(next.objects.map(object => object.key), [second]);
    assert.equal(next.cursor, undefined);

    const signed = await storage.getSignedDownloadUrl({ scope, key, expiresIn: 5 });
    const request = () => fetch(signed.url, { cache: 'no-store', signal: AbortSignal.timeout(10_000) });
    const valid = await request();
    assert.equal(valid.status, 200);
    assert.equal(await valid.text(), contents);
    await delay((signed.expiresIn + 1) * 1_000);
    const expired = await request();
    assert.equal(expired.status, 403);
    await expired.body?.cancel();
    await storage.delete({ scope, key });
    await storage.delete({ scope, key });
    assert.equal(await storage.exists({ scope, key }), false);
  });

  await t.test('aborts a confirmed multipart upload after a source failure', async sub => {
    const key = 'objects/failed-multipart';
    const physicalKey = scopePrefix('integration', scope) + key;
    const { domains, runtime } = loadRegistry(env);
    const policy = domains.get('integration');
    const bucket = policy.bucket;
    const inspect = createClientFactory(runtime)(policy);
    const inProgress = async () => {
      const result = await inspect.send(new ListMultipartUploadsCommand({
        Bucket: bucket, Prefix: physicalKey,
      }), { abortSignal: AbortSignal.timeout(5_000) });
      return (result.Uploads ?? []).filter(upload => upload.Key === physicalKey);
    };
    sub.after(async () => {
      try {
        for (const upload of await inProgress()) {
          await inspect.send(new AbortMultipartUploadCommand({
            Bucket: bucket, Key: physicalKey, UploadId: upload.UploadId,
          }), { abortSignal: AbortSignal.timeout(5_000) });
        }
        await storage.delete({ scope, key });
      } finally {
        inspect.destroy();
      }
    });

    let started = false;
    const body = Readable.from((async function* () {
      yield Buffer.alloc(6 * mib);
      for (let i = 0; i < 10; i++) {
        if ((await inProgress()).length > 0) {
          started = true;
          break;
        }
        await delay(250);
      }
      throw new Error('Injected multipart source failure.');
    })(), { objectMode: false });
    await assert.rejects(storage.upload({ scope, key, body }), { code: 'STORAGE_ERROR' });
    assert.equal(started, true);
    assert.ok(events.some(event => event.operation === 'abortMultipartUpload' && event.outcome === 'success'));
    assert.equal((await inProgress()).length, 0);
    assert.equal(await storage.exists({ scope, key }), false);
  });
});
