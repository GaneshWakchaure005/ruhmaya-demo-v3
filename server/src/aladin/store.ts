import type { Collection, Filter, OptionalUnlessRequiredId, WithoutId } from 'mongodb';

export type Versioned = { _id: string; revision: number };
export interface Records<T extends Versioned> {
  get(id: string): Promise<T | undefined>;
  save(record: T, previousRevision: number | undefined): Promise<boolean>;
}

export class MongoRecords<T extends Versioned> implements Records<T> {
  constructor(private readonly collection: Collection<T>) {}

  async get(id: string) {
    return (await this.collection.findOne({ _id: id } as Filter<T>) as T | null) ?? undefined;
  }

  async save(record: T, previousRevision: number | undefined) {
    if (previousRevision === undefined) {
      try {
        await this.collection.insertOne(record as OptionalUnlessRequiredId<T>, { ignoreUndefined: true });
        return true;
      } catch (error) {
        if (typeof error === 'object' && error !== null && 'code' in error && error.code === 11000) return false;
        throw error;
      }
    }
    const { matchedCount } = await this.collection.replaceOne(
      { _id: record._id, revision: previousRevision } as Filter<T>, record as WithoutId<T>, { ignoreUndefined: true }
    );
    return matchedCount === 1;
  }
}
