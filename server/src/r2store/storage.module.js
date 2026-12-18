import { CloudflareR2Adapter } from './adapters/cloudflare-r2.adapter.js';
import { createClientFactory } from './clients/r2-client.factory.js';
import { loadRegistry } from './config/storage.registry.js';
import { invalidInput } from './errors/storage.errors.js';
import { createTelemetry } from './observability/storage.telemetry.js';
import { createCursorCodec, objectKey } from './policies/storage.policy.js';
import { createBoundStorage } from './storage.service.js';

function mapConfiguration(value, map) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw invalidInput('Storage grants must be objects.');
  }
  return Object.freeze(Object.fromEntries(Object.entries(value).map(map)));
}

export function composeStorage({ env = process.env, grants = {}, telemetry } = {}, makeFactory = createClientFactory) {
  const { domains, runtime } = loadRegistry(env);
  const startSpan = createTelemetry(telemetry);
  const clientFor = makeFactory(runtime);
  const adapters = new Map();

  return mapConfiguration(grants, ([consumer, domainGrants]) => {
    const handles = mapConfiguration(domainGrants, ([domain, grant]) => {
      const policy = domains.get(domain);
      const requested = Array.isArray(grant) ? grant : grant?.operations;
      const objectPrefixes = Array.isArray(grant) ? undefined : grant?.objectPrefixes;
      if (!policy || !Array.isArray(requested) || !requested.length
          || [...requested].some(operation => !policy.allowedOperations.has(operation))) {
        throw invalidInput('Invalid domain or operation in storage grants.');
      }
      if (!Array.isArray(grant) && (!Array.isArray(objectPrefixes) || !objectPrefixes.length
          || [...objectPrefixes].some(prefix => typeof prefix !== 'string' || !prefix.endsWith('/')))) {
        throw invalidInput('Bucket-relative storage grants require nonempty directory prefixes.');
      }
      const prefixes = objectPrefixes?.map(prefix => objectKey('', prefix, true));
      if (!adapters.has(domain)) {
        adapters.set(domain, new CloudflareR2Adapter(clientFor(policy), policy, runtime.cleanupTimeoutMs, startSpan));
      }
      const cursorCodec = createCursorCodec(policy.credentials.secretAccessKey, consumer, domain, policy.bucket, policy.endpoint);
      return [domain, createBoundStorage({
        policy,
        grant: new Set(requested),
        objectPrefixes: prefixes,
        adapter: adapters.get(domain),
        cursorCodec,
        operationTimeoutMs: runtime.operationTimeoutMs,
        startSpan,
      })];
    });
    return [consumer, handles];
  });
}

export function createStorageModule(options) {
  return composeStorage(options);
}
