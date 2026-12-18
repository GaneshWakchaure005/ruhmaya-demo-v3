import { MongoServerError } from 'mongodb';
import type { Collection, Db, Document, Filter, IndexDescription, OptionalUnlessRequiredId } from 'mongodb';

export interface RecordBase {
  _id: string;
  createdAt: number;
  expiresAt?: Date;
}

export interface RecordTable<T extends RecordBase> {
  get(id: string): Promise<T | null>;
  insert(record: T): Promise<boolean>;
  update(id: string, changes: Partial<Omit<T, keyof RecordBase>>, expected?: Partial<T>): Promise<T | null>;
  remove(id: string): Promise<boolean>;
  list(where?: Partial<T>, before?: string, limit?: number): Promise<T[]>;
}

const matches = <T extends RecordBase>(record: T, where: Partial<T>) =>
  Object.entries(where).every(([key, value]) => record[key as keyof T] === value);
const live = (record: RecordBase) => !record.expiresAt || record.expiresAt.getTime() > Date.now();

export class Records {
  private readonly indexes: Promise<unknown>[] = [];

  constructor(readonly db?: Db) {}

  table<T extends RecordBase>(name: string, indexes: IndexDescription[] = []): RecordTable<T> {
    if (!this.db) return this.memoryTable<T>();
    const collection = this.db.collection<T>('ruhmaya_' + name);
    if (indexes.length) this.indexes.push(collection.createIndexes(indexes));
    return this.mongoTable(collection);
  }

  async ready() {
    await Promise.all(this.indexes);
  }

  private mongoTable<T extends RecordBase>(collection: Collection<T>): RecordTable<T> {
    const filter = (where: Document): Filter<T> => ({
      $and: [where, { $or: [{ expiresAt: { $exists: false } }, { expiresAt: { $gt: new Date() } }] }]
    }) as Filter<T>;
    const get = (id: string) => collection.findOne(filter({ _id: id })) as Promise<T | null>;
    return {
      get,
      async insert(record) {
        try {
          await collection.insertOne(record as OptionalUnlessRequiredId<T>);
          return true;
        } catch (error) {
          if (error instanceof MongoServerError && error.code === 11000) return false;
          throw error;
        }
      },
      update(id, changes, expected = {}) {
        return collection.findOneAndUpdate(filter({ ...expected, _id: id }), { $set: changes as Partial<T> }, { returnDocument: 'after' }) as Promise<T | null>;
      },
      async remove(id) {
        return (await collection.deleteOne(filter({ _id: id }))).deletedCount === 1;
      },
      async list(where = {}, before, limit = 100) {
        const query: Document = { ...where };
        if (before) {
          const cursor = await get(before);
          if (!cursor || !matches(cursor, where)) return [];
          query.$or = [{ createdAt: { $lt: cursor.createdAt } }, { createdAt: cursor.createdAt, _id: { $lt: cursor._id } }];
        }
        return collection.find(filter(query)).sort({ createdAt: -1, _id: -1 }).limit(limit).toArray() as Promise<T[]>;
      }
    };
  }

  private memoryTable<T extends RecordBase>(): RecordTable<T> {
    const rows = new Map<string, T>();
    const get = (id: string) => {
      const record = rows.get(id);
      if (record && live(record)) return record;
      rows.delete(id);
      return null;
    };
    return {
      async get(id) {
        return structuredClone(get(id));
      },
      async insert(record) {
        if (get(record._id)) return false;
        rows.set(record._id, structuredClone(record));
        return true;
      },
      async update(id, changes, expected = {}) {
        const record = get(id);
        if (!record || !matches(record, expected)) return null;
        const next = { ...record, ...structuredClone(changes) };
        rows.set(id, next);
        return structuredClone(next);
      },
      async remove(id) {
        return rows.delete(id);
      },
      async list(where = {}, before, limit = 100) {
        const cursor = before ? get(before) : null;
        if (before && (!cursor || !matches(cursor, where))) return [];
        const compare = (a: T, b: T) => b.createdAt - a.createdAt || (a._id === b._id ? 0 : a._id < b._id ? 1 : -1);
        return structuredClone([...rows.values()]
          .filter(record => live(record) && matches(record, where) && (!cursor || compare(record, cursor) > 0))
          .sort(compare).slice(0, limit));
      }
    };
  }
}

export const ttl = { key: { expiresAt: 1 }, expireAfterSeconds: 0 } satisfies IndexDescription;
export const recent = { key: { createdAt: -1, _id: -1 } } satisfies IndexDescription;
