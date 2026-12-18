import { createStorageModule, StorageError } from '#r2store';
import { payloadPrefix, promptPrefix } from './payload.js';

export interface ObjectStore {
  write(key: string, body: Uint8Array): Promise<void>;
  read(key: string, maxBytes: number): Promise<Uint8Array>;
  exists(key: string): Promise<boolean>;
  ping(): Promise<void>;
}

const domainFields = ['ACCOUNT_ID', 'ENDPOINT', 'BUCKET', 'ACCESS_KEY_ID', 'SECRET_ACCESS_KEY'] as const;
const legacyFields = ['CLOUDFLARE_ACCOUNT_ID', 'R2_BUCKET', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY'] as const;

function brainerBucket(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv | undefined {
  if (domainFields.some(field => env['R2_BRAINER_' + field] !== undefined)) {
    const settings = Object.fromEntries(domainFields.map(field => ['R2_BRAINER_' + field, env['R2_BRAINER_' + field]]));
    if (!Object.values(settings).some(Boolean)) return undefined;
    return { ...settings, R2_ACCOUNT_ID: env.R2_ACCOUNT_ID, R2_ENDPOINT: env.R2_ENDPOINT };
  }

  const namespaced = legacyFields.some(field => env['BRAINER_' + field] !== undefined);
  // An independent r2store consumer can use the standard single-bucket configuration.
  if (!namespaced && !env.CLOUDFLARE_ACCOUNT_ID && (env.R2_ACCOUNT_ID || env.R2_ENDPOINT)) return undefined;
  const values = legacyFields.map(field => env[(namespaced ? 'BRAINER_' : '') + field]);
  if (!values.some(Boolean)) return undefined;
  if (!values.every(Boolean)) throw new Error('Set all four R2 settings together');
  const [accountId, bucket, accessKeyId, secretAccessKey] = values;
  return {
    R2_BRAINER_ACCOUNT_ID: accountId?.toLowerCase(),
    R2_BRAINER_BUCKET: bucket,
    R2_BRAINER_ACCESS_KEY_ID: accessKeyId,
    R2_BRAINER_SECRET_ACCESS_KEY: secretAccessKey
  };
}

export function createBrainerObjectStore(env: NodeJS.ProcessEnv): ObjectStore | undefined {
  const bucket = brainerBucket(env);
  if (!bucket) return undefined;

  const { brainer: { brainer: storage } } = createStorageModule({
    env: { ...bucket, R2_ENABLED_DOMAINS: 'brainer', R2_OPERATION_TIMEOUT_MS: '4000', R2_MAX_ATTEMPTS: '1' },
    grants: { brainer: { brainer: {
      operations: ['upload', 'get', 'exists', 'list'],
      objectPrefixes: [payloadPrefix, promptPrefix]
    } } }
  });

  return {
    async write(key, body) {
      try {
        await storage.upload({ key, body, ifAbsent: true, contentType: 'application/octet-stream', cacheControl: 'no-store' });
      } catch (error) {
        // An earlier attempt may have committed the same immutable object.
        if (!(error instanceof StorageError) || error.context?.status !== 412 || !await storage.exists({ key })) throw error;
      }
    },
    async read(key, maxBytes) {
      const { body } = await storage.get({ key });
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of body) {
        size += chunk.length;
        if (size > maxBytes) throw new Error('Encrypted object size limit exceeded');
        chunks.push(chunk);
      }
      return Buffer.concat(chunks);
    },
    exists(key) { return storage.exists({ key }); },
    async ping() { await storage.list({ prefix: payloadPrefix, limit: 1 }); }
  };
}

export class MemoryObjects implements ObjectStore {
  private objects = new Map<string, Uint8Array>();
  async write(key: string, body: Uint8Array) {
    if (!this.objects.has(key)) this.objects.set(key, Uint8Array.from(body));
  }
  async read(key: string, maxBytes: number) {
    const bytes = this.objects.get(key);
    if (!bytes || bytes.length > maxBytes) throw new Error('Object unavailable');
    return Uint8Array.from(bytes);
  }
  async exists(key: string) { return this.objects.has(key); }
  async ping() {}
}
