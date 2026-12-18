import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { BrainerError, identifier } from '../brainer/contracts.js';
import type { FollowUp as HistoryFollowUp } from '../ruhmaya/history.js';
import { staffSession } from './assistants.js';
import { actionResult, AladinError, bookingChange, draftOutput } from './contracts.js';
import type { Access, ActionResult, Session, Staff } from './contracts.js';
import type { AladinModel } from './model.js';
import type { Records, Versioned } from './store.js';

const action = z.discriminatedUnion('owner', [
  z.object({ owner: z.literal('booking'), change: bookingChange }).strict(),
  z.object({ owner: z.literal('email'), templateId: identifier, generate: z.boolean() }).strict(),
  z.object({ owner: z.literal('user-context'), nextStep: z.string().trim().min(1).max(2000), clientVisible: z.boolean().optional() }).strict()
]);
type Action = z.infer<typeof action>;
const triggerSchema = z.object({
  id: identifier, event: identifier, clientId: identifier, sessionId: identifier,
  bookingRevision: identifier, occurredAt: z.number().int().nonnegative()
}).strict();
export type Trigger = z.infer<typeof triggerSchema>;
export type WorkflowIdentity = { ruleId: string; ruleVersion: string };
export type Rule = WorkflowIdentity & {
  event: string; delayMs: number; action: Action;
};
type Dispatch<A> = {
  actionId: string; workflow: WorkflowIdentity; trigger: Trigger; action: A;
  draft?: z.infer<typeof draftOutput>;
};
type ActionFor<K> = Extract<Action, { owner: K }>;
type Owners = {
  [K in Action['owner']]: {
    outcome(actionId: string, workflow: WorkflowIdentity, trigger: Trigger): Promise<ActionResult | undefined>;
    // The owner must deduplicate by actionId and guard the effect with the live booking revision,
    // cancellation state and workflow permissions. A replay must return the same recorded outcome.
    dispatch(input: Dispatch<ActionFor<K>>): Promise<ActionResult>;
  };
};
export type FollowUpDependencies = {
  rules(): readonly Rule[];
  // Confirm the live booking target, revision, state and delegated permission.
  eligible(workflow: WorkflowIdentity, trigger: Trigger, action: Action): Promise<boolean>;
  draftContext(workflow: WorkflowIdentity, trigger: Trigger): Promise<{ serviceName: string; appointmentTime: string; timeZone: string }>;
  owners: Owners;
};
export type FollowUp = Versioned & {
  trigger: Trigger; workflow: WorkflowIdentity; action: Action;
  state: 'pending' | 'preparing' | 'dispatching' | 'paused' | 'cancelled' | 'completed' | 'failed';
  dueAt: number; readyAt?: number; updatedAt: number; draft?: z.infer<typeof draftOutput>;
  inferenceIds: string[]; result?: ActionResult;
  override?: { state: 'paused' | 'cancelled' | 'pending'; staffId: string; at: number };
};
export interface FollowUpRecords extends Records<FollowUp> {
  due(now: number): Promise<FollowUp[]>;
  forSession(clientId: string, sessionId: string): Promise<FollowUp[]>;
}

const leaseMs = 1_020_000;
const completeStates = new Set<FollowUp['state']>(['cancelled', 'completed', 'failed']);
const staffView = ({ draft: _draft, ...row }: FollowUp) => row;

export class FollowUps {
  constructor(private readonly model: AladinModel, private readonly access: Access,
    private readonly records: FollowUpRecords, private readonly dependencies: FollowUpDependencies, private readonly now = Date.now) {}

  async enqueue(input: Trigger, ruleId: string, ruleVersion: string) {
    return this.queue(input, ruleId, ruleVersion, [ruleId, ruleVersion]);
  }

  private async queue(input: Trigger, ruleId: string, ruleVersion: string, ruleIdentity: string[]) {
    const trigger = triggerSchema.parse(input);
    const workflow = { ruleId: identifier.parse(ruleId), ruleVersion: identifier.parse(ruleVersion) };
    // Booking reminders are scheduled and delivered by Email.
    if (trigger.event === 'booking.reminder') throw new BrainerError('FORBIDDEN');
    const id = createHash('sha256').update(JSON.stringify([trigger.id, ...ruleIdentity])).digest('hex');
    const existing = await this.records.get(id);
    if (existing) return this.replay(existing, trigger);
    const rule = this.rule(workflow, trigger.event);
    if (!rule) throw new BrainerError('FORBIDDEN');
    const delay = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER - trigger.occurredAt).parse(rule.delayMs);
    const dueAt = trigger.occurredAt + delay;
    const row: FollowUp = {
      _id: id, revision: 1, trigger, workflow, action: action.parse(rule.action), state: 'pending',
      dueAt, readyAt: dueAt, updatedAt: this.now(), inferenceIds: []
    };
    if (await this.records.save(row, undefined)) return staffView(row);
    const raced = await this.records.get(id);
    if (!raced) throw new BrainerError('CONFLICT');
    return this.replay(raced, trigger);
  }

  private replay(row: FollowUp, trigger: Trigger) {
    if (JSON.stringify(triggerSchema.parse(row.trigger)) !== JSON.stringify(trigger)) throw new BrainerError('CONFLICT');
    return staffView(row);
  }

  async onBookingConfirmed(trigger: Trigger) {
    const rules = this.dependencies.rules().filter(rule => rule.event === trigger.event);
    // Keep the originating event and rule identity stable when a retry crosses a rule rollout.
    for (const rule of rules) await this.queue(trigger, rule.ruleId, rule.ruleVersion, [rule.ruleId]);
  }

  private rule(workflow: WorkflowIdentity, event: string) {
    return this.dependencies.rules().find(rule => rule.ruleId === workflow.ruleId &&
      rule.ruleVersion === workflow.ruleVersion && rule.event === event);
  }

  private async staffRecord(caller: Staff, sessionId: string, id: string, permission: 'follow-up:read' | 'follow-up:override') {
    const target: Session = await staffSession(this.access, caller, sessionId, permission);
    const row = await this.records.get(id);
    if (row?.trigger.sessionId !== target.sessionId || row.trigger.clientId !== target.clientId) throw new BrainerError('NOT_FOUND');
    return row;
  }

  async read(caller: Staff, sessionId: string, id: string) {
    return staffView(await this.staffRecord(caller, sessionId, id, 'follow-up:read'));
  }

  async list(caller: Staff, sessionId: string) {
    const target = await staffSession(this.access, caller, sessionId, 'follow-up:read');
    return (await this.records.forSession(target.clientId, target.sessionId)).map(staffView);
  }

  async forHistory(clientId: string, sessionIds: readonly string[]): Promise<HistoryFollowUp[]> {
    const rows = await Promise.all(sessionIds.map(sessionId => this.records.forSession(clientId, sessionId)));
    return rows.flat().flatMap(row => row.action.owner === 'user-context' ? [{
      clientId, sessionId: row.trigger.sessionId, followUpId: row._id, status: row.state,
      pending: !completeStates.has(row.state), nextStep: row.action.nextStep, clientVisible: row.action.clientVisible
    }] : []);
  }

  async override(caller: Staff, sessionId: string, id: string, state: 'paused' | 'cancelled' | 'pending', expectedRevision: number) {
    const row = await this.staffRecord(caller, sessionId, id, 'follow-up:override');
    if (row.revision !== expectedRevision || completeStates.has(row.state) || row.state === 'dispatching' ||
        (state === 'pending' && row.state !== 'paused')) throw new BrainerError('CONFLICT');
    const updated = await this.update(row, {
      state, readyAt: state === 'pending' ? Math.max(row.dueAt, this.now()) : undefined,
      override: { state, staffId: caller.id, at: this.now() },
      ...(state === 'cancelled' && { result: { status: 'cancelled' } })
    });
    if (!updated) throw new BrainerError('CONFLICT');
    return staffView(updated);
  }

  private async update(row: FollowUp, patch: Partial<FollowUp>) {
    const updated = { ...row, ...patch, revision: row.revision + 1, updatedAt: this.now() };
    return await this.records.save(updated, row.revision) ? updated : undefined;
  }

  private async finish(row: FollowUp, result: ActionResult) {
    await this.update(row, {
      state: result.status === 'applied' ? 'completed' : result.status === 'cancelled' ? 'cancelled' : 'failed',
      readyAt: undefined, draft: undefined, result
    });
  }

  private async permitted(row: FollowUp) {
    const rule = this.rule(row.workflow, row.trigger.event);
    return !!rule && JSON.stringify(action.parse(rule.action)) === JSON.stringify(action.parse(row.action)) &&
      await this.dependencies.eligible(row.workflow, row.trigger, row.action);
  }

  private async dispatch(row: FollowUp) {
    const { workflow, trigger, action, draft } = row;
    const owner = this.dependencies.owners[action.owner];
    const previous = await owner.outcome(row._id, workflow, trigger);
    if (previous) return this.finish(row, actionResult.parse(previous));
    if (!await this.permitted(row)) return this.finish(row, { status: 'cancelled' });
    const input = { actionId: row._id, workflow, trigger };
    const result = action.owner === 'email'
      ? await this.dependencies.owners.email.dispatch({ ...input, action, draft })
      : action.owner === 'booking'
        ? await this.dependencies.owners.booking.dispatch({ ...input, action })
        : await this.dependencies.owners['user-context'].dispatch({ ...input, action });
    await this.finish(row, actionResult.parse(result));
  }

  private async execute(candidate: FollowUp) {
    let row = await this.update(candidate, {
      state: candidate.state === 'dispatching' ? 'dispatching' : 'preparing', readyAt: this.now() + leaseMs
    });
    if (!row) return;
    if (row.state === 'dispatching') return this.dispatch(row);
    if (!await this.permitted(row)) return this.finish(row, { status: 'cancelled' });

    let draft: FollowUp['draft'];
    if (row.action.owner === 'email' && row.action.generate) {
      const { serviceName, appointmentTime, timeZone } = await this.dependencies.draftContext(row.workflow, row.trigger);
      const inferenceId = randomUUID();
      row = await this.update(row, { inferenceIds: [...row.inferenceIds, inferenceId], readyAt: this.now() + leaseMs });
      if (!row) return;
      try {
        ({ result: draft } = await this.model.decide({
          feature: 'follow-up', operationId: row._id, promptVersion: 'follow-up-v1', outputFormat: 'follow_up_draft',
          schema: draftOutput, inferenceId, clientId: row.trigger.clientId, sessionId: row.trigger.sessionId,
          instructions: 'Draft a logistical follow-up using only the supplied facts. Omit advice, diagnoses, links and new commitments.',
          data: { serviceName, appointmentTime, timeZone }
        }));
      } catch (error) {
        if (!(error instanceof AladinError)) throw error;
        if (error.code === 'inference_disabled') {
          row = await this.update(row, { inferenceIds: row.inferenceIds.slice(0, -1) });
          if (!row) return;
        }
        return this.finish(row, { status: 'rejected', code: error.code });
      }
    }
    if (!await this.permitted(row)) return this.finish(row, { status: 'cancelled' });
    const dispatching = await this.update(row, { state: 'dispatching', draft, readyAt: this.now() + leaseMs });
    if (dispatching) await this.dispatch(dispatching);
  }

  async runDue() {
    const candidates = await this.records.due(this.now());
    return Promise.allSettled(candidates.map(candidate => this.execute(candidate)));
  }
}
