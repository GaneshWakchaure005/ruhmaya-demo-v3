import { createBrainerObjectStore, MemoryObjects } from './object-store.js';
import { DemoProvider, demoModels, localConfiguration } from './demo.js';
import { InferenceEngine } from './inference.js';
import { Management } from './management.js';
import { logger } from './observe.js';
import { loadWrappingKeys, localKeys, PayloadVault } from './payload.js';
import { OpenRouter } from './provider.js';
import { MemoryRepository, MongoRepository } from './repository.js';
import { CaptureStorage } from './storage.js';

export async function buildRuntime(env: NodeJS.ProcessEnv, management = false) {
  const memory = env.BRAINER_MODE === 'memory';
  if (env.BRAINER_MODE && !['memory', 'production'].includes(env.BRAINER_MODE)) throw new Error('Invalid BRAINER_MODE');
  if (memory && env.NODE_ENV === 'production') throw new Error('Memory mode is for local development');
  const objects = memory ? new MemoryObjects() : createBrainerObjectStore(env);
  const usesApplicationMongo = Boolean(env.MONGODB_URI || env.MONGODB_DATABASE);
  const mongoUri = usesApplicationMongo ? env.MONGODB_URI : env.BRAINER_MONGODB_URI;
  const database = usesApplicationMongo ? env.MONGODB_DATABASE || undefined : env.BRAINER_MONGODB_DATABASE || 'brainer';
  const openRouterKey = env.BRAINER_OPENROUTER_API_KEY ?? env.OPENROUTER_API_KEY ?? '';
  if (!memory && !mongoUri) throw new Error('Set MONGODB_URI for the application database or select BRAINER_MODE=memory for local development');
  const repository = memory ? new MemoryRepository() : await MongoRepository.connect(mongoUri!, database);
  try {
    const provider = memory ? new DemoProvider() : new OpenRouter(openRouterKey);
    const keys = memory ? localKeys() : objects ? await loadWrappingKeys(
      env.BRAINER_PAYLOAD_PUBLIC_KEY_FILE, management ? env.BRAINER_PAYLOAD_PRIVATE_KEY_FILE : undefined,
      env.BRAINER_PAYLOAD_SECRET
    ) : undefined;
    const vault = objects ? new PayloadVault(objects, keys?.writer, management ? keys?.reader : undefined) : undefined;
    const storage = new CaptureStorage(repository, vault);
    const inference = new InferenceEngine(repository, provider, storage);
    const admin = new Management(repository, provider, storage, inference);
    if (memory) await admin.seedLocal(localConfiguration(), demoModels);
    return { memory, repository, storage, inference, admin, providerConfigured: memory || !!openRouterKey };
  } catch (error) {
    await repository.close();
    throw error;
  }
}
export type Runtime = Awaited<ReturnType<typeof buildRuntime>>;

export function scheduleMaintenance(runtime: Runtime) {
  let active: Promise<unknown> | undefined;
  const tick = () => {
    if (active) return;
    active = Promise.allSettled([runtime.storage.maintain(), runtime.inference.maintain()]).then(results => {
      if (results.some(result => result.status === 'rejected')) logger.warn({ event: 'maintenance_failed' });
    }).finally(() => { active = undefined; });
  };
  const worker = setInterval(tick, 60_000);
  worker.unref();
  tick();
  return async () => {
    clearInterval(worker);
    await active;
  };
}
