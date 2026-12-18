import { MongoClient } from 'mongodb';
import type { Db, Filter, ClientSession } from 'mongodb';
import { BrainerError, configurationSchema, emptyConfiguration } from './contracts.js';
import type { AttemptCost, Capability, Configuration, ErrorCode, Model, OperationContext, Tier, Usage } from './contracts.js';

export const dayMs = 86_400_000;
export type Principal = { id: string; role: 'admin' | 'operator' | 'analyst' | 'payload-reader' };
export type RequestStatus = 'running' | 'success' | 'error' | 'cancelled' | 'rejected';
export type RequestError = { code: ErrorCode; providerStatus?: number };
export type Attempt = {
  number: number; id: string; requestedModel: string; actualModel?: string; provider?: string; generationId?: string;
  providerRequestId?: string; retry?: number; cost?: AttemptCost;
  startedAt: number; finishedAt?: number; latencyMs?: number; ttftMs?: number;
  status: 'running' | 'success' | 'error' | 'cancelled'; error?: RequestError; usage: Usage; reserveUnits: number;
  delivered?: boolean; reconciledAt?: number; nextReconcileAt?: number;
};
export type CapturePhase = 'request' | 'response';
export type PayloadRecord = {
  _id: string; requestKey: string; phase: CapturePhase; status: 'pending' | 'stored' | 'failed' | 'deleted';
  attemptNumber?: number; checkAfter: number; createdAt?: number;
};
export type RequestRecord = {
  _id: string; requestId: string; capability: Capability; tier: Tier; configVersion: string;
  status: RequestStatus; startedAt: number; finishedAt?: number; latencyMs?: number; ttftMs?: number;
  model?: string; provider?: string; reconcilesAt?: number; error?: RequestError; usage: Usage; retries: number; unknownCostAttempts?: number;
  leaseUntil: number; attempts: Attempt[]; operation?: OperationContext; admission?: { monthId: string; reserved: number };
};
export type Ledger = {
  _id: string; month: string; spent: number; reserved: number;
};
export type Aggregate = {
  _id: string; day: string; count: number; success: number; errors: number; rejected: number;
  inputTokens: number; outputTokens: number; reportedUnits: number; estimatedUnits: number; unknownCosts: number;
  inputTokenSamples: number; outputTokenSamples: number; reportedSamples: number; estimatedSamples: number; latencyMs: number;
};
export type Version = { _id: string; value: Configuration; createdAt: number; actor: string; restoredFrom?: string };
export type Prompt = { _id: string; name: string; version: number; createdAt: number; actor: string; variables: string[] };
export type Evaluation = {
  _id: string; name: string; createdAt: number; actor: string; cases: number;
  models: { model: string; passed: number; failed: number; errors: number; reportedUsd?: number; estimatedUsd?: number; unknownCosts: number; meanLatencyMs: number }[];
};
type Collections = {
  versions: Version; state: { _id: string; value: string }; models: Model & { _id: string };
  requests: RequestRecord; payloads: PayloadRecord;
  ledgers: Ledger; rates: { _id: string; count: number; deleteAt: Date }; usage: Aggregate;
  prompts: Prompt; evaluations: Evaluation;
};
type Name = keyof Collections;
type Condition = string | number | boolean | { $gte?: number | string; $lte?: number | string; $lt?: number; $gt?: number; $in?: string[]; $exists?: boolean };
export type Query = Record<string, Condition>;
type Options = { sort?: Record<string, 1 | -1>; limit?: number; skip?: number };

export interface DataSession {
  get<K extends Name>(name: K, id: string): Promise<Collections[K] | undefined>;
  find<K extends Name>(name: K, filter?: Query, options?: Options): Promise<Collections[K][]>;
  put<K extends Name>(name: K, document: Collections[K]): Promise<void>;
  insert<K extends Name>(name: K, document: Collections[K]): Promise<void>;
  remove<K extends Name>(name: K, id: string): Promise<void>;
  replaceModels(models: Model[]): Promise<void>;
}
export interface Repository extends DataSession {
  transaction<T>(run: (session: DataSession) => Promise<T>): Promise<T>;
  ping(): Promise<void>;
  close(): Promise<void>;
}

const duplicate = (error: unknown) => typeof error === 'object' && error !== null && 'code' in error && error.code === 11000;
export const collectionName = (name: Name) => 'brainer_' + name;

class MongoSession implements DataSession {
  constructor(private readonly db: Db, private readonly session?: ClientSession) {}

  protected col<K extends Name>(name: K) {
    return this.db.collection<Collections[K]>(collectionName(name));
  }

  async get<K extends Name>(name: K, id: string) {
    return (await this.col(name).findOne({ _id: id } as Filter<Collections[K]>, { session: this.session }) as Collections[K] | null) ?? undefined;
  }
  async find<K extends Name>(name: K, filter: Query = {}, options: Options = {}) {
    const cursor = this.col(name).find(filter as Filter<Collections[K]>, { session: this.session });
    if (options.sort) cursor.sort(options.sort);
    if (options.skip) cursor.skip(options.skip);
    if (options.limit) cursor.limit(options.limit);
    return await cursor.toArray() as Collections[K][];
  }
  async put<K extends Name>(name: K, document: Collections[K]) {
    await this.col(name).replaceOne({ _id: document._id } as Filter<Collections[K]>, document, { upsert: true, session: this.session });
  }
  async insert<K extends Name>(name: K, document: Collections[K]) {
    await this.db.collection<{ _id: string }>(collectionName(name)).insertOne(document, { session: this.session });
  }
  async remove<K extends Name>(name: K, id: string) {
    await this.col(name).deleteOne({ _id: id } as Filter<Collections[K]>, { session: this.session });
  }
  async replaceModels(models: Model[]) {
    const collection = this.col('models');
    const options = { session: this.session };
    if (models.length) await collection.bulkWrite(models.map(model => ({
      replaceOne: { filter: { _id: model.id }, replacement: { ...model, _id: model.id }, upsert: true }
    })), options);
    await collection.deleteMany({ _id: { $nin: models.map(model => model.id) } }, options);
  }
}

export class MongoRepository extends MongoSession implements Repository {
  private constructor(private readonly client: MongoClient, readonly database: Db) { super(database); }
  static async connect(uri: string, database?: string) {
    const client = new MongoClient(uri, { serverSelectionTimeoutMS: 5000, connectTimeoutMS: 5000, socketTimeoutMS: 10_000, waitQueueTimeoutMS: 5000,
      ignoreUndefined: true, writeConcern: { w: 'majority' } });
    try {
      await client.connect();
      const db = client.db(database);
      const hello = await db.command({ hello: 1 });
      if (!hello.setName && hello.msg !== 'isdbgrid') throw new Error('Brainer requires a MongoDB replica set or sharded cluster');
      const repository = new MongoRepository(client, db);
      await repository.indexes();
      return repository;
    } catch (error) {
      await client.close();
      throw error;
    }
  }
  private async indexes() {
    const names: Name[] = ['state', 'versions', 'requests', 'payloads', 'rates', 'ledgers', 'usage', 'models', 'prompts', 'evaluations'];
    const existing = new Set((await this.database.listCollections({}, { nameOnly: true }).toArray()).map(c => c.name));
    await Promise.all(names.map(collectionName).filter(name => !existing.has(name)).map(async name => {
      try { await this.database.createCollection(name); }
      catch (error) { if (!(error && typeof error === 'object' && 'code' in error && error.code === 48)) throw error; }
    }));
    // Databases initialized by earlier releases already have deletion indexes.
    await Promise.all((['requests', 'payloads'] as const).map(collectionName).filter(name => existing.has(name)).map(async name => {
      const collection = this.database.collection(name);
      const index = (await collection.listIndexes().toArray()).find(index => index.name === 'deleteAt_1');
      if (!index || index.expireAfterSeconds !== 0 || Object.keys(index.key).length !== 1 || index.key.deleteAt !== 1) return;
      try { await collection.dropIndex(index.name); }
      catch (error) {
        // Another server can finish the same migration concurrently.
        if (!(error && typeof error === 'object' && 'code' in error && error.code === 27)) throw error;
      }
    }));
    await Promise.all([
      this.col('rates').createIndex({ deleteAt: 1 }, { expireAfterSeconds: 0 }),
      this.col('requests').createIndex({ startedAt: -1, _id: 1 }),
      this.col('requests').createIndex({ requestId: 1, startedAt: -1 }),
      this.col('requests').createIndex({ 'operation.operationId': 1, startedAt: -1 }, { sparse: true }),
      this.col('requests').createIndex({ model: 1, startedAt: -1 }),
      this.col('requests').createIndex({ status: 1, startedAt: -1 }),
      this.col('requests').createIndex({ status: 1, leaseUntil: 1 }),
      this.col('requests').createIndex({ reconcilesAt: 1 }, { sparse: true }),
      this.col('payloads').createIndex({ status: 1, checkAfter: 1 }),
      this.col('payloads').createIndex({ requestKey: 1 }),
      this.col('payloads').createIndex({ createdAt: -1 }),
      this.col('usage').createIndex({ day: -1 }),
      this.col('ledgers').createIndex({ month: -1 }),
      this.col('versions').createIndex({ createdAt: -1 }),
      this.col('prompts').createIndex({ name: 1, version: -1 }, { unique: true }),
      this.col('evaluations').createIndex({ createdAt: -1 })
    ]);
  }
  async transaction<T>(run: (store: DataSession) => Promise<T>): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.client.withSession(session => session.withTransaction(
          () => run(new MongoSession(this.database, session))
        ));
      } catch (error) {
        if (!duplicate(error) || attempt >= 3) throw error;
      }
    }
  }
  async ping() { await this.database.command({ ping: 1 }); }
  async close() { await this.client.close(); }
}

function compare(actual: unknown, condition: Condition) {
  if (typeof condition !== 'object') return actual === condition;
  if (condition.$exists !== undefined && (actual !== undefined) !== condition.$exists) return false;
  if (condition.$in && (typeof actual !== 'string' || !condition.$in.includes(actual))) return false;
  const bounds = condition.$gte !== undefined || condition.$lte !== undefined || condition.$lt !== undefined || condition.$gt !== undefined;
  if (!bounds) return true;
  return (typeof actual === 'number' || typeof actual === 'string')
    && (condition.$gte === undefined || actual >= condition.$gte)
    && (condition.$lte === undefined || actual <= condition.$lte)
    && (condition.$lt === undefined || (typeof actual === "number" && actual < condition.$lt))
    && (condition.$gt === undefined || (typeof actual === "number" && actual > condition.$gt));
}
type Rows = Map<Name, Map<string, object>>;
class MemorySession implements DataSession {
  constructor(protected rows: Rows = new Map()) {}
  private collection<K extends Name>(name: K) {
    if (!this.rows.has(name)) this.rows.set(name, new Map());
    return this.rows.get(name)! as Map<string, Collections[K]>;
  }
  async get<K extends Name>(name: K, id: string) {
    const record = this.collection(name).get(id);
    return record && structuredClone(record);
  }
  async find<K extends Name>(name: K, filter: Query = {}, options: Options = {}) {
    const property = (value: object, key: string) => key.split('.').reduce<unknown>(
      (current, part) => current && typeof current === 'object' ? (current as Record<string, unknown>)[part] : undefined, value
    ) as string | number | undefined;
    const matching = [...this.collection(name).values()].filter(row => Object.entries(filter).every(([key, condition]) => compare(property(row, key), condition)));
    if (options.sort) matching.sort((left, right) => {
      for (const [key, direction] of Object.entries(options.sort!)) {
        const a = property(left, key) ?? '', b = property(right, key) ?? '';
        if (a !== b) return (a < b ? -1 : 1) * direction;
      }
      return 0;
    });
    return structuredClone(matching.slice(options.skip ?? 0, (options.skip ?? 0) + (options.limit ?? matching.length)));
  }
  async put<K extends Name>(name: K, document: Collections[K]) { this.collection(name).set(document._id, structuredClone(document)); }
  async insert<K extends Name>(name: K, document: Collections[K]) {
    if (this.collection(name).has(document._id)) throw new BrainerError('CONFLICT');
    await this.put(name, document);
  }
  async remove<K extends Name>(name: K, id: string) { this.collection(name).delete(id); }
  async replaceModels(models: Model[]) {
    const rows = this.collection('models');
    rows.clear();
    for (const model of models) rows.set(model.id, structuredClone({ ...model, _id: model.id }));
  }
}
export class MemoryRepository extends MemorySession implements Repository {
  private queue: Promise<void> = Promise.resolve();
  async transaction<T>(run: (store: DataSession) => Promise<T>): Promise<T> {
    const work = this.queue.then(async () => {
      const draft = structuredClone(this.rows);
      const result = await run(new MemorySession(draft));
      this.rows = draft;
      return result;
    });
    this.queue = work.then(() => undefined, () => undefined);
    return work;
  }
  override put<K extends Name>(name: K, document: Collections[K]) { return this.transaction(store => store.put(name, document)); }
  override insert<K extends Name>(name: K, document: Collections[K]) { return this.transaction(store => store.insert(name, document)); }
  override remove<K extends Name>(name: K, id: string) { return this.transaction(store => store.remove(name, id)); }
  override replaceModels(models: Model[]) { return this.transaction(store => store.replaceModels(models)); }
  async ping() {}
  async close() {}
}

export async function activeVersion(store: DataSession): Promise<Version> {
  const state = await store.get('state', 'configuration');
  if (!state) return { _id: 'initial', value: emptyConfiguration(), actor: 'system', createdAt: 0 };
  const version = await store.get('versions', state.value);
  if (!version) throw new BrainerError('INTERNAL');
  const parsed = configurationSchema.safeParse(version.value);
  if (!parsed.success) throw new BrainerError('INTERNAL');
  return { ...version, value: parsed.data };
}
