import assert from 'node:assert/strict';
import { once } from 'node:events';
import { Readable } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { harness, mib, providerError, response, scope } from './test-transport.js';

const object = { scope, key: 'attachments/large' };
const created = '<InitiateMultipartUploadResult><UploadId>test-upload</UploadId></InitiateMultipartUploadResult>';
const completed = '<CompleteMultipartUploadResult><ETag>"finished"</ETag></CompleteMultipartUploadResult>';
const hasCode = code => error => error.code === code;

test('enforces upload byte limits on buffered, declared, and unknown sizes', async () => {
  const { storage, requests } = harness(() => response(200), { overrides: { R2_EMAIL_MAX_OBJECT_BYTES: '8' } });
  await assert.rejects(storage.upload({ ...object, body: Buffer.alloc(9) }), hasCode('SIZE_LIMIT_EXCEEDED'));
  let read = false;
  const unread = new Readable({ read() { read = true; } });
  await assert.rejects(storage.upload({ ...object, body: unread, contentLength: 9 }), hasCode('SIZE_LIMIT_EXCEEDED'));
  assert.equal(read, false);
  unread.destroy();

  const stream = Readable.from([Buffer.alloc(7), Buffer.alloc(2)]);
  await assert.rejects(storage.upload({ ...object, body: stream }), hasCode('SIZE_LIMIT_EXCEEDED'));
  assert.equal(stream.destroyed, true);
  await assert.rejects(storage.upload({
    ...object, body: Readable.from([Buffer.alloc(2), Buffer.alloc(3)]), contentLength: 4,
  }), hasCode('INVALID_INPUT'));
  await assert.rejects(storage.upload({
    ...object, body: Readable.from([Buffer.alloc(2)]), contentLength: 4,
  }), hasCode('INVALID_INPUT'));
  await assert.rejects(storage.upload({ ...object, body: Readable.from([{}]) }), hasCode('INVALID_INPUT'));
  assert.equal(requests.length, 0);
  assert.equal((await storage.upload({ ...object, body: new Uint8Array(0) })).size, 0);
  assert.equal((await storage.upload({ ...object, body: Readable.from([]), contentLength: 0 })).size, 0);
  assert.equal((await storage.upload({ ...object, body: Readable.from(['abcd', 'efgh']) })).size, 8);
});

test('uploads a large stream incrementally with bounded part size and concurrency', { timeout: 10_000 }, async () => {
  const total = 31 * mib;
  let produced = 0;
  let producedAtFirstPart;
  let active = 0;
  let maxActive = 0;
  const partSizes = [];
  const chunk = Buffer.alloc(mib);
  const body = Readable.from((function* () {
    while (produced < total) {
      produced += chunk.length;
      yield chunk;
    }
  })());

  const { storage, events } = harness(async request => {
    if (Object.hasOwn(request.query, 'uploads')) return response(200, {}, created);
    if (request.query.partNumber) {
      producedAtFirstPart ??= produced;
      partSizes[Number(request.query.partNumber) - 1] = request.body.length;
      maxActive = Math.max(maxActive, ++active);
      await delay(5);
      active--;
      return response(200, { etag: '"part-' + request.query.partNumber + '"' });
    }
    assert.equal(request.method, 'POST');
    assert.equal(request.query.uploadId, 'test-upload');
    assert.match(request.body.toString(), /<PartNumber>7<\/PartNumber>/);
    return response(200, {}, completed);
  });

  const result = await storage.upload({ ...object, body });
  assert.equal(result.size, total);
  assert.equal(result.etag, '"finished"');
  assert.ok(producedAtFirstPart <= 12 * mib, 'source read ahead ' + producedAtFirstPart + ' bytes');
  assert.equal(maxActive, 2);
  assert.deepEqual(partSizes, [5, 5, 5, 5, 5, 5, 1].map(size => size * mib));
  assert.equal(events[0].bytes, total);
});

test('multipart part failure cancels a stalled source and waits for cleanup', { timeout: 5_000 }, async () => {
  let started = false;
  const source = new Readable({
    read() {
      if (started) return;
      started = true;
      this.push(Buffer.alloc(6 * mib));
    },
  });
  let cleaned = false;
  const { storage, events, requests } = harness(async request => {
    if (Object.hasOwn(request.query, 'uploads')) return response(200, {}, created);
    if (request.query.partNumber) return providerError(403, 'AccessDenied');
    assert.equal(request.method, 'DELETE');
    assert.equal(request.query.uploadId, 'test-upload');
    await delay(15);
    cleaned = true;
    return response(204);
  });

  await assert.rejects(storage.upload({ ...object, body: source }), hasCode('ACCESS_DENIED'));
  assert.equal(cleaned, true);
  assert.equal(source.destroyed, true);
  assert.equal(requests.length, 3);
  assert.deepEqual(events.map(event => [event.operation, event.outcome]), [
    ['abortMultipartUpload', 'success'], ['upload', 'ACCESS_DENIED'],
  ]);
});

test('stream limit or operation timeout aborts a started multipart upload', { timeout: 5_000 }, async () => {
  for (const failure of ['SIZE_LIMIT_EXCEEDED', 'TIMEOUT']) {
    const source = new Readable({ read() {} });
    let cleaned = false;
    const { storage, events } = harness(request => {
      if (Object.hasOwn(request.query, 'uploads')) return response(200, {}, created);
      if (request.query.partNumber) {
        if (failure === 'SIZE_LIMIT_EXCEEDED') source.push(Buffer.alloc(4 * mib));
        return response(200, { etag: '"part"' });
      }
      assert.equal(request.method, 'DELETE');
      cleaned = true;
      return response(204);
    }, { overrides: { R2_EMAIL_MAX_OBJECT_BYTES: String(8 * mib), R2_OPERATION_TIMEOUT_MS: '200' } });
    source.push(Buffer.alloc(6 * mib));
    await assert.rejects(storage.upload({ ...object, body: source }), hasCode(failure));
    assert.equal(cleaned, true);
    assert.equal(source.destroyed, true);
    assert.equal(events[0].outcome, 'success');
  }
});

test('destroying a download closes the upstream stream and records cancellation', async () => {
  const source = new Readable({ read() {} });
  const { storage, events } = harness(() => response(200, {}, source));
  const { body } = await storage.get(object);
  body.destroy();
  await once(body, 'close');
  assert.equal(source.destroyed, true);
  assert.equal(events[0].outcome, 'CANCELLED');
});
