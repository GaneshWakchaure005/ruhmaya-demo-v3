import { invalidInput } from '../errors/storage.errors.js';

const MIB = 1024 ** 2;
export const OPERATIONS = Object.freeze([
  'upload', 'get', 'head', 'exists', 'delete', 'list', 'copy', 'getSignedDownloadUrl',
]);

const inferredDomains = ['files', 'reader', 'content', 'brainer', 'email'];
const bucketFields = ['BUCKET', 'ACCESS_KEY_ID', 'SECRET_ACCESS_KEY'];
const defaultOperations = OPERATIONS.slice(0, 6);
const accountPattern = /^[a-f0-9]{32}$/;
const endpointHostPattern = /^([a-f0-9]{32})(?:\.(?:eu|fedramp))?\.r2\.cloudflarestorage\.com$/;

function configurationError(name) {
  return invalidInput('Invalid storage configuration for ' + name + '.');
}

function integer(env, name, fallback, min, max) {
  const raw = env[name] ?? String(fallback);
  const value = Number(raw);
  if (!/^\d+$/.test(raw) || !Number.isSafeInteger(value) || value < min || value > max) {
    throw configurationError(name);
  }
  return value;
}

function boolean(env, name) {
  const raw = env[name] ?? 'false';
  if (raw !== 'true' && raw !== 'false') throw configurationError(name);
  return raw === 'true';
}

function csv(env, name) {
  const value = env[name];
  if (typeof value !== 'string') throw configurationError(name);
  return value === '' ? [] : value.split(',').map(item => item.trim());
}

function required(env, name, pattern) {
  const value = env[name];
  if (typeof value !== 'string' || !pattern.test(value)) throw configurationError(name);
  return value;
}

function endpointFor(env, domainBase) {
  const base = env[domainBase + '_ACCOUNT_ID'] || env[domainBase + '_ENDPOINT'] ? domainBase : 'R2';
  const accountName = base + '_ACCOUNT_ID';
  const endpointName = base + '_ENDPOINT';
  const account = env[accountName] || undefined;
  if (account && !accountPattern.test(account)) throw configurationError(accountName);

  const raw = env[endpointName] || (account && 'https://' + account + '.r2.cloudflarestorage.com');
  if (typeof raw !== 'string' || !/^https:\/\/[a-z0-9.-]+\/?$/.test(raw)) {
    throw configurationError(endpointName);
  }
  const hostname = raw.slice('https://'.length).replace(/\/$/, '');
  const match = endpointHostPattern.exec(hostname);
  if (!match || (account && match[1] !== account)) {
    throw configurationError(endpointName);
  }
  return 'https://' + hostname;
}

function domainBase(domain) {
  return 'R2_' + domain.toUpperCase();
}

function hasBucketConfiguration(env, base) {
  return bucketFields.some(field => env[base + '_' + field]);
}

function loadDomain(env, domain, base) {
  const name = option => base + '_' + option;
  const partSize = integer(env, name('PART_SIZE_BYTES'), 5 * MIB, 5 * MIB, 64 * MIB);
  const signedDownloads = boolean(env, name('SIGNED_DOWNLOADS'));
  const allowedOperations = new Set(env[name('ALLOWED_OPERATIONS')] === undefined
    ? defaultOperations
    : csv(env, name('ALLOWED_OPERATIONS')));
  if (!allowedOperations.size || [...allowedOperations].some(operation => !OPERATIONS.includes(operation))
      || allowedOperations.has('getSignedDownloadUrl') !== signedDownloads) {
    throw configurationError(name('ALLOWED_OPERATIONS'));
  }
  const maxSignedExpiry = integer(env, name('SIGNED_MAX_EXPIRY_SECONDS'), 900, 1, 900);
  return {
    domain,
    bucket: required(env, name('BUCKET'), /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/),
    endpoint: endpointFor(env, base),
    credentials: {
      accessKeyId: required(env, name('ACCESS_KEY_ID'), /^[\x21-\x7e]+$/),
      secretAccessKey: required(env, name('SECRET_ACCESS_KEY'), /^[\x21-\x7e]+$/),
    },
    allowedOperations,
    maxObjectBytes: integer(env, name('MAX_OBJECT_BYTES'), 100 * MIB, 1, partSize * 10_000),
    partSize,
    queueSize: integer(env, name('MULTIPART_CONCURRENCY'), 2, 1, 4),
    signedDownloads,
    maxSignedExpiry,
    defaultSignedExpiry: integer(env, name('SIGNED_DEFAULT_EXPIRY_SECONDS'), Math.min(300, maxSignedExpiry), 1, maxSignedExpiry),
  };
}

export function loadRegistry(env) {
  const genericBucket = hasBucketConfiguration(env, 'R2');
  const names = env.R2_ENABLED_DOMAINS === undefined
    ? inferredDomains.filter(domain => (domain === 'files' && genericBucket) || hasBucketConfiguration(env, domainBase(domain)))
    : csv(env, 'R2_ENABLED_DOMAINS');

  if (new Set(names).size !== names.length || names.some(name => !/^[a-z][a-z0-9_]{0,31}$/.test(name))) {
    throw configurationError('R2_ENABLED_DOMAINS');
  }

  const runtime = {
    connectionTimeoutMs: integer(env, 'R2_CONNECTION_TIMEOUT_MS', 3_000, 1, 2_147_483_647),
    requestTimeoutMs: integer(env, 'R2_REQUEST_TIMEOUT_MS', 30_000, 1, 2_147_483_647),
    operationTimeoutMs: integer(env, 'R2_OPERATION_TIMEOUT_MS', 120_000, 1, 2_147_483_647),
    cleanupTimeoutMs: integer(env, 'R2_MULTIPART_CLEANUP_TIMEOUT_MS', 10_000, 1, 2_147_483_647),
    maxAttempts: integer(env, 'R2_MAX_ATTEMPTS', 3, 1, 3),
  };
  const domains = new Map(names.map(name => {
    const base = domainBase(name);
    if (name !== 'files' || !genericBucket) return [name, loadDomain(env, name, base)];
    if (hasBucketConfiguration(env, base)) {
      throw invalidInput('Configure the files domain with either R2_* or R2_FILES_* bucket credentials.');
    }
    return [name, loadDomain(env, name, 'R2')];
  }));
  return { domains, runtime };
}
