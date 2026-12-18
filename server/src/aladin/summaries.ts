import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { BrainerError } from '../brainer/contracts.js';
import type { Summary } from '../ruhmaya/history.js';
import { staffSession } from './assistants.js';
import { AladinError, sourceReference, summaryOutput } from './contracts.js';
import type { Access, Session, Staff, SummarySources } from './contracts.js';
import type { AladinModel } from './model.js';
import type { Records, Versioned } from './store.js';

type SummaryVersion = z.infer<typeof summaryOutput> & {
  version: string; source: z.infer<typeof sourceReference>; inferenceId: string; updatedAt: number; correctedBy?: string;
  sharedSteps?: { indices: number[]; staffId: string; approvedAt: number };
};
export type SummaryRecord = Versioned & Session & {
  status: 'generating' | 'missing_source' | 'incomplete_output' | 'generation_failed' | 'completed';
  updatedAt: number; inferenceId?: string; source?: z.infer<typeof sourceReference>; current?: SummaryVersion;
  reason?: 'unavailable_or_ineligible' | 'invalid_output' | 'inference_failed' | 'inference_disabled' | 'source_failed';
};

export class Summaries {
  constructor(private readonly model: AladinModel, private readonly access: Access, private readonly sources: SummarySources,
    private readonly records: Records<SummaryRecord>, private readonly now = Date.now) {}

  private async record(target: Session) {
    const row = await this.records.get(target.sessionId);
    if (row && row.clientId !== target.clientId) throw new BrainerError('FORBIDDEN');
    return row;
  }

  private async save(record: Omit<SummaryRecord, 'revision'>, previous?: SummaryRecord) {
    const updated = { ...record, revision: (previous?.revision ?? 0) + 1 };
    if (!await this.records.save(updated, previous?.revision)) throw new BrainerError('CONFLICT');
    return updated;
  }

  private async generationView(caller: Staff, record: SummaryRecord) {
    const target = await staffSession(this.access, caller, record.sessionId, 'summary:read');
    if (target.clientId !== record.clientId) throw new BrainerError('FORBIDDEN');
    return record;
  }

  async read(caller: Staff, sessionId: string) {
    const target = await staffSession(this.access, caller, sessionId, 'summary:read');
    return await this.record(target);
  }

  // User Context calls this source after its own permission check and applies visibility rules.
  async forHistory(clientId: string, sessionIds: readonly string[]): Promise<Summary[]> {
    const rows = await Promise.all(sessionIds.map(sessionId => this.record({ clientId, sessionId })));
    return rows.flatMap(row => row ? [{
      clientId, sessionId: row.sessionId, summaryId: row.current?.version ?? row.sessionId,
      status: row.status, updatedAt: row.current?.updatedAt ?? row.updatedAt,
      keyPoints: row.current?.keyPoints ?? [], nextSteps: row.current?.nextSteps ?? [],
      clientNextSteps: row.current?.sharedSteps?.indices.map(index => row.current!.nextSteps[index])
    }] : []);
  }

  async generate(caller: Staff, sessionId: string) {
    const target = await staffSession(this.access, caller, sessionId, 'summary:generate');
    const previous = await this.record(target);
    // A request can be recovered after Brainer's maximum route deadline and finalization window.
    if (previous?.status === 'generating' && previous.updatedAt + 1_020_000 > this.now()) throw new BrainerError('CONFLICT');
    const attempt = { ...target, _id: sessionId, current: previous?.current, updatedAt: this.now() };
    const source = await this.sources.resolve(caller, target).catch(() => null);
    if (source === null) {
      return this.generationView(caller, await this.save({ ...attempt, status: 'generation_failed', reason: 'source_failed' }, previous));
    }
    if (!source?.text.trim() || source.target.clientId !== target.clientId || source.target.sessionId !== sessionId) {
      return this.generationView(caller, await this.save({ ...attempt, status: 'missing_source', reason: 'unavailable_or_ineligible' }, previous));
    }
    const reference = sourceReference.parse(source.reference);
    const inferenceId = randomUUID();
    const running = await this.save({ ...attempt, source: reference, inferenceId, status: 'generating' }, previous);
    let result: z.infer<typeof summaryOutput>;
    try {
      ({ result } = await this.model.decide({
        ...target, feature: 'meeting-summary', operationId: sessionId, inferenceId, source: reference,
        promptVersion: 'meeting-summary-v1', outputFormat: 'meeting_summary', schema: summaryOutput,
        instructions: 'Summarize only these approved session notes or transcript. Include key points and agreed next steps. Use an empty nextSteps list when none were agreed.',
        data: { text: source.text }
      }));
    } catch (error) {
      const reason = error instanceof AladinError ? error.code : 'inference_failed';
      const failed = await this.save({ ...running, inferenceId: reason === 'inference_disabled' ? undefined : inferenceId,
        status: reason === 'invalid_output' ? 'incomplete_output' : 'generation_failed', reason, updatedAt: this.now() }, running);
      return this.generationView(caller, failed);
    }
    const updatedAt = this.now();
    const completed = await this.save({ ...running, status: 'completed', updatedAt,
      current: { ...result, inferenceId, source: reference, updatedAt, version: randomUUID() } }, running);
    return this.generationView(caller, completed);
  }

  async correct(caller: Staff, sessionId: string, expectedVersion: string, value: z.infer<typeof summaryOutput>) {
    const target = await staffSession(this.access, caller, sessionId, 'summary:correct');
    const row = await this.record(target);
    if (!row?.current || row.current.version !== expectedVersion || row.status === 'generating') throw new BrainerError('CONFLICT');
    const corrected = { ...row.current, ...summaryOutput.parse(value), correctedBy: caller.id, sharedSteps: undefined,
      version: randomUUID(), updatedAt: this.now() };
    return this.save({ ...row, status: 'completed', updatedAt: corrected.updatedAt, reason: undefined,
      inferenceId: corrected.inferenceId, source: corrected.source, current: corrected }, row);
  }

  async publishNextSteps(caller: Staff, sessionId: string, expectedVersion: string, indices: number[]) {
    const target = await staffSession(this.access, caller, sessionId, 'summary:correct');
    const row = await this.record(target);
    if (!row?.current || row.current.version !== expectedVersion || row.status === 'generating') throw new BrainerError('CONFLICT');
    if (new Set(indices).size !== indices.length ||
        indices.some(index => !Number.isInteger(index) || index < 0 || index >= row.current!.nextSteps.length)) {
      throw new BrainerError('VALIDATION');
    }
    const updatedAt = this.now();
    return this.save({ ...row, updatedAt, current: {
      ...row.current, version: randomUUID(), updatedAt,
      sharedSteps: { indices, staffId: caller.id, approvedAt: updatedAt }
    } }, row);
  }
}
