import { createHmac, timingSafeEqual } from 'node:crypto';
import { Readable } from 'node:stream';
import { invalidInput, StorageError, StorageErrorCode } from '../errors/storage.errors.js';

const idPattern = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/;
const scopeFields = ['tenantId', 'userId', 'projectId'];
const maxCursorLength = 12_000;
export const MAX_PAGE_SIZE = 1_000;

export function assertAllowed(grant, operation) {
  if (!grant.has(operation)) throw new StorageError(StorageErrorCode.ACCESS_DENIED);
}

export function scopePrefix(domain, scope) {
  if (!scope || typeof scope !== 'object' || Array.isArray(scope)
      || Object.keys(scope).some(field => !scopeFields.includes(field))) {
    throw invalidInput('scope must contain a tenantId and optional userId and projectId.');
  }
  const [tenant, user, project] = scopeFields.map(field => {
    const value = Object.hasOwn(scope, field) ? scope[field] : undefined;
    if (field !== 'tenantId' && value === undefined) return '~';
    if (typeof value !== 'string' || !idPattern.test(value)) throw invalidInput('Invalid scope identifier.');
    return value;
  });
  return 'd/' + domain + '/t/' + tenant + '/u/' + user + '/p/' + project + '/objects/';
}

export function objectKey(scope, value, isPrefix = false) {
  if (isPrefix && value === '') return scope;
  if (typeof value !== 'string' || !value.isWellFormed() || /[\\%\x00-\x1f\x7f-\x9f]/u.test(value)) {
    throw invalidInput('Expected a relative storage key or prefix.');
  }
  const relativePath = isPrefix && value.endsWith('/') ? value.slice(0, -1) : value;
  if (relativePath.split('/').some(segment => !segment || segment === '.' || segment === '..')) {
    throw invalidInput('Storage keys cannot contain empty or traversal segments.');
  }
  const key = scope + value;
  if (Buffer.byteLength(key) > 1024) throw invalidInput('Storage key is too long.');
  return key;
}

export function checkUploadSize(size, maxSize, contentLength) {
  if (size > maxSize) throw new StorageError(StorageErrorCode.SIZE_LIMIT_EXCEEDED);
  if (contentLength !== undefined && size !== contentLength) {
    throw invalidInput('Upload body does not match contentLength.');
  }
}

export function uploadOptions({ body, contentType, contentLength, metadata, ifAbsent = false, cacheControl }, maxSize) {
  if (contentLength !== undefined) {
    if (!Number.isSafeInteger(contentLength) || contentLength < 0) {
      throw invalidInput('contentLength must be a non-negative integer.');
    }
    checkUploadSize(contentLength, maxSize);
  }
  if (contentType !== undefined && (typeof contentType !== 'string'
      || !/^[\x20-\x7e]{1,256}$/.test(contentType) || !contentType.trim())) {
    throw invalidInput('Invalid contentType.');
  }
  if (cacheControl !== undefined && (typeof cacheControl !== 'string'
      || !/^[\x20-\x7e]{1,256}$/.test(cacheControl) || !cacheControl.trim())) {
    throw invalidInput('Invalid cacheControl.');
  }
  if (typeof ifAbsent !== 'boolean') throw invalidInput('ifAbsent must be a boolean.');
  const entries = metadata === undefined ? [] : metadataEntries(metadata);
  if (typeof body === 'string' || body instanceof Uint8Array) {
    const size = typeof body === 'string' ? Buffer.byteLength(body) : body.byteLength;
    checkUploadSize(size, maxSize, contentLength);
    return {
      body: typeof body === 'string' ? Buffer.from(body) : body,
      contentType,
      cacheControl,
      ifAbsent,
      metadata: Object.fromEntries(entries),
      size,
    };
  }
  if (ifAbsent) throw invalidInput('Conditional uploads require a buffered body.');
  if (!(body instanceof Readable) || body.destroyed || body.readableEnded) {
    throw invalidInput('body must be a readable Node.js stream, Uint8Array, or string.');
  }
  return { body, contentType, contentLength, cacheControl, metadata: Object.fromEntries(entries) };
}

function metadataEntries(metadata) {
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) {
    throw invalidInput('metadata must be an object of string values.');
  }
  const entries = Object.entries(metadata);
  let size = 0;
  for (const [key, value] of entries) {
    if (!/^[a-z0-9][a-z0-9-]{0,127}$/.test(key) || typeof value !== 'string' || !/^[\x20-\x7e]*$/.test(value)) {
      throw invalidInput('Invalid metadata key or value.');
    }
    size += key.length + value.length;
  }
  if (size > 2048) throw invalidInput('Metadata exceeds 2 KiB.');
  return entries;
}

export function byteRange(range) {
  if (range === undefined) return undefined;
  if (!range || typeof range !== 'object' || Array.isArray(range)) throw invalidInput('Invalid byte range.');
  const { start, end, suffix } = range;
  if (Object.keys(range).some(key => !['start', 'end', 'suffix'].includes(key))) {
    throw invalidInput('Invalid byte range.');
  }
  if (Number.isSafeInteger(suffix) && suffix > 0 && start === undefined && end === undefined) {
    return 'bytes=-' + suffix;
  }
  if (suffix === undefined && Number.isSafeInteger(start) && start >= 0
      && (end === undefined || (Number.isSafeInteger(end) && end >= start))) {
    return 'bytes=' + start + '-' + (end ?? '');
  }
  throw invalidInput('Invalid byte range.');
}

export function signedExpiry(policy, expiresIn) {
  if (!policy.signedDownloads) throw new StorageError(StorageErrorCode.ACCESS_DENIED);
  const seconds = expiresIn === undefined ? policy.defaultSignedExpiry : expiresIn;
  if (!Number.isInteger(seconds) || seconds < 1 || seconds > policy.maxSignedExpiry) {
    throw invalidInput('Signed download expiry exceeds the allowed range.');
  }
  return seconds;
}

export function createCursorCodec(secret, consumer, domain, bucket, endpoint) {
  const key = createHmac('sha256', secret).update('r2store:list-cursor:v1').digest();
  const signature = (prefix, value) => createHmac('sha256', key)
    .update(JSON.stringify([consumer, domain, bucket, endpoint, prefix, value])).digest();

  return {
    encode(token, prefix) {
      const data = Buffer.from(token).toString('base64url');
      return data + '.' + signature(prefix, data).toString('base64url');
    },
    decode(cursor, prefix) {
      if (cursor === undefined) return undefined;
      if (typeof cursor !== 'string' || cursor.length > maxCursorLength
          || !/^[a-zA-Z0-9_-]+\.[a-zA-Z0-9_-]{43}$/.test(cursor)) {
        throw invalidInput('Invalid storage cursor.');
      }
      const [data, mac] = cursor.split('.');
      const expected = signature(prefix, data);
      if (!timingSafeEqual(Buffer.from(mac, 'base64url'), expected) || mac !== expected.toString('base64url')) {
        throw invalidInput('Invalid storage cursor.');
      }
      return Buffer.from(data, 'base64url').toString();
    },
  };
}
