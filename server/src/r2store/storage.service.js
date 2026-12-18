import { Readable, Transform } from 'node:stream';
import {
  abortError, createDeadline, invalidInput, normalizeError, StorageError, StorageErrorCode,
} from './errors/storage.errors.js';
import {
  assertAllowed, byteRange, MAX_PAGE_SIZE, objectKey, scopePrefix, signedExpiry, uploadOptions,
} from './policies/storage.policy.js';

function trackDownload(source, context) {
  if (!(source instanceof Readable)) throw new StorageError(StorageErrorCode.STORAGE_ERROR);
  const { span, signal, clear } = context;
  const body = new Transform({
    transform(chunk, _encoding, done) {
      span.addBytes(chunk.byteLength);
      done(null, chunk);
    },
  });

  const abort = () => body.destroy(abortError(signal));
  source.once('error', error => body.destroy(normalizeError(error, signal)));
  source.once('close', () => {
    if (!source.readableEnded && !body.destroyed) {
      body.destroy(new StorageError(StorageErrorCode.UNAVAILABLE, { retryable: true }));
    }
  });
  body.once('end', () => span.finish('success'));
  body.once('error', error => span.finish(normalizeError(error, signal).code));
  body.once('close', () => {
    clear();
    signal.removeEventListener('abort', abort);
    source.destroy();
    span.finish('CANCELLED');
  });
  signal.addEventListener('abort', abort, { once: true });
  if (signal.aborted) abort();
  else source.pipe(body);
  return body;
}

export function createBoundStorage({ policy, grant, objectPrefixes, adapter, cursorCodec, operationTimeoutMs, startSpan }) {
  async function run(operation, params, invoke) {
    const span = startSpan(operation, policy.domain);
    let deadline;
    let streaming = false;
    try {
      assertAllowed(grant, operation);
      if (!params || typeof params !== 'object' || Array.isArray(params)) {
        throw invalidInput('Expected an object with storage operation parameters.');
      }
      const prefix = objectPrefixes ? '' : scopePrefix(policy.domain, params.scope);
      const keyFor = (value, isPrefix = false) => {
        const key = objectKey(prefix, value, isPrefix);
        if (objectPrefixes && !objectPrefixes.some(allowed => key.startsWith(allowed))) {
          throw new StorageError(StorageErrorCode.ACCESS_DENIED);
        }
        return key;
      };
      deadline = createDeadline(operationTimeoutMs, params.signal);
      if (deadline.signal.aborted) throw abortError(deadline.signal);

      const result = await invoke(keyFor, { ...deadline, span }, prefix.length);
      streaming = operation === 'get';
      if (!streaming) span.finish('success');
      return result;
    } catch (error) {
      const normalized = normalizeError(error, deadline?.signal);
      span.finish(normalized.code);
      throw normalized;
    } finally {
      if (!streaming) deadline?.clear();
    }
  }

  return Object.freeze({
    upload(params) {
      return run('upload', params, async (keyFor, context) => {
        const key = keyFor(params.key);
        const input = uploadOptions(params, policy.maxObjectBytes);
        const result = await adapter.upload(key, input, context);
        return { status: 'uploaded', key: params.key, contentType: input.contentType, ...result };
      });
    },
    get(params) {
      return run('get', params, async (keyFor, context) => {
        const key = keyFor(params.key);
        const object = await adapter.get(key, byteRange(params.range), context);
        return { ...object, status: 'found', key: params.key, body: trackDownload(object.body, context) };
      });
    },
    head(params) {
      return run('head', params, async (keyFor, context) => ({
        ...await adapter.head(keyFor(params.key), context),
        status: 'found',
        key: params.key,
      }));
    },
    exists(params) {
      return run('exists', params, (keyFor, context) => adapter.exists(keyFor(params.key), context));
    },
    delete(params) {
      return run('delete', params, async (keyFor, context) => {
        await adapter.delete(keyFor(params.key), context);
        return { status: 'deleted', key: params.key };
      });
    },
    list(params) {
      return run('list', params, async (keyFor, context, prefixLength) => {
        const physicalPrefix = keyFor(params.prefix === undefined ? '' : params.prefix, true);
        const limit = params.limit === undefined ? 100 : params.limit;
        if (!Number.isInteger(limit) || limit < 1 || limit > MAX_PAGE_SIZE) {
          throw invalidInput('list limit must be between 1 and 1000.');
        }
        const token = cursorCodec.decode(params.cursor, physicalPrefix);
        const { items, nextToken } = await adapter.list(physicalPrefix, token, limit, context);
        return {
          status: 'listed',
          objects: items.map(item => ({ ...item, key: item.key.slice(prefixLength) })),
          cursor: nextToken === undefined ? undefined : cursorCodec.encode(nextToken, physicalPrefix),
        };
      });
    },
    copy(params) {
      return run('copy', params, async (keyFor, context) => {
        const source = keyFor(params.sourceKey);
        const destination = keyFor(params.destinationKey);
        const result = await adapter.copy(source, destination, context);
        return { ...result, status: 'copied', key: params.destinationKey };
      });
    },
    getSignedDownloadUrl(params) {
      return run('getSignedDownloadUrl', params, async keyFor => {
        const key = keyFor(params.key);
        const expiresIn = signedExpiry(policy, params.expiresIn);
        const url = await adapter.signDownload(key, expiresIn);
        return { status: 'signed', key: params.key, url, expiresIn };
      });
    },
  });
}
