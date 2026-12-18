import { Problem } from '../ruhmaya/http.js';
import type { RecordBase, Records } from '../ruhmaya/records.js';

export type ConsentRole = 'client' | 'instructor';
export type ConsentScope = { sessionId: string; clientId: string; instructorId: string; assignmentId: string };

type Decision = {
  status: 'granted' | 'withdrawn';
  grantedAt: number | null;
  withdrawnAt: number | null;
};

interface ConsentRecord extends RecordBase, ConsentScope {
  version: number;
  client?: Decision;
  instructor?: Decision;
}

const key = ({ sessionId, assignmentId }: ConsentScope) => sessionId + ':' + assignmentId;

export class RecordingConsentStore {
  private readonly table;

  constructor(records: Records, private readonly now = Date.now) {
    this.table = records.table<ConsentRecord>('recording_consents');
  }

  read(scope: ConsentScope) {
    return this.table.get(key(scope));
  }

  async set(scope: ConsentScope, role: ConsentRole, consent: boolean, pendingOnly = false) {
    const _id = key(scope);
    const status = consent ? 'granted' : 'withdrawn';
    for (;;) {
      const record = await this.table.get(_id);
      const previous = record?.[role];
      if (previous?.status === status) return;
      if (pendingOnly && previous) throw new Problem(409, 'CONSENT_CHANGED', 'The participant’s decision changed.');
      const timestamp = this.now();
      const decision: Decision = {
        status,
        grantedAt: consent ? timestamp : previous?.grantedAt ?? null,
        withdrawnAt: consent ? previous?.withdrawnAt ?? null : timestamp
      };
      if (record) {
        if (await this.table.update(_id, { [role]: decision, version: record.version + 1 }, { version: record.version })) return;
      } else if (await this.table.insert({ ...scope, _id, createdAt: timestamp, version: 1, [role]: decision })) {
        return;
      }
    }
  }
}
