import { z } from 'zod';
import { scopedKey } from '../brainer/security.js';
import { actorOf } from './access.js';
import type { Access, Principal } from './access.js';
import type { Chat } from './chat.js';
import type { OfferId } from './catalogue.js';
import { forbidden, id, missing, text } from './http.js';
import type { RecordBase, Records } from './records.js';
import type { Submissions } from './submissions.js';

type ClientSource = { clientId: string };
type SessionSource = ClientSource & { sessionId: string };
export type Appointment = SessionSource & {
  purchaseId: string; serviceId: OfferId; startsAt: string | null; timeZone: string | null; status: string;
};
export type Payment = ClientSource & {
  purchaseId: string; paymentId: string; amountMinor: number; currency: string; status: string;
};
export type Summary = SessionSource & {
  summaryId: string; status: string; keyPoints: string[]; nextSteps: string[]; updatedAt: number; clientVisible?: boolean;
  clientNextSteps?: string[];
};
export type Recording = SessionSource & { recordingId: string; status: string };
export type FollowUp = SessionSource & {
  followUpId: string; status: string; pending: boolean; nextStep: string; clientVisible?: boolean;
};

export interface HistorySources {
  bookings?: (clientId: string) => Promise<readonly Appointment[]>;
  payments?: (clientId: string) => Promise<readonly Payment[]>;
  summaries?: (clientId: string, sessionIds: readonly string[]) => Promise<readonly Summary[]>;
  recordings?: (clientId: string, sessionIds: readonly string[]) => Promise<readonly Recording[]>;
  followUps?: (clientId: string, sessionIds: readonly string[]) => Promise<readonly FollowUp[]>;
}

type Provenance =
  | { kind: 'explicit'; actorKind: 'staff' | 'client'; actorId: string; sourceRef?: string }
  | { kind: 'ai'; workflowId: string; inferenceId: string };
interface Preference extends RecordBase {
  clientId: string;
  key: string;
  value: string;
  source: Provenance;
  updatedAt: number;
}
const preference = z.strictObject({ key: id, value: text(2000), sourceRef: id.optional() });
const observation = preference.omit({ sourceRef: true }).extend({ inferenceId: id });

export class UserContext {
  private readonly preferences;

  constructor(
    records: Records,
    private readonly access: Access,
    private readonly submissions: Submissions,
    private readonly chat: Chat,
    private readonly sources: HistorySources = {}
  ) {
    this.preferences = records.table<Preference>('preferences', [{ key: { clientId: 1, createdAt: -1, _id: -1 } }]);
  }

  async read(principal: Principal, clientId: string) {
    const { actor, record } = await this.access.require(principal, 'history:read', { clientId });
    if (!record) throw missing();
    const mayReadBooking = await this.access.can(principal, 'booking:read', { clientId });
    const [bookings, payments, intake, thread, preferences] = await Promise.all([
      mayReadBooking ? this.sources.bookings?.(clientId) : undefined,
      mayReadBooking ? this.sources.payments?.(clientId) : undefined,
      this.submissions.intakeForHistory(principal, clientId), this.chat.reference(principal, clientId),
      this.preferences.list({ clientId })
    ]);
    const appointments = (bookings ?? []).filter(booking => booking.clientId === clientId);
    const sessionIds = appointments.map(booking => booking.sessionId);
    const mayReadSummary = await this.access.can(principal, 'summary:read', { clientId });
    const mayReadRecording = actor.kind === 'staff' && await this.access.can(principal, 'recording:read', { clientId });
    const mayReadFollowUps = await this.access.can(principal, 'followup:read', { clientId });
    const mayReadObservations = await this.access.can(principal, 'observation:read', { clientId });
    const [summaries, recordings, followUps] = await Promise.all([
      mayReadSummary ? this.sources.summaries?.(clientId, sessionIds) : undefined,
      mayReadRecording ? this.sources.recordings?.(clientId, sessionIds) : undefined,
      mayReadFollowUps ? this.sources.followUps?.(clientId, sessionIds) : undefined
    ]);
    const purchases = new Set(appointments.map(appointment => appointment.purchaseId));
    const staff = actor.kind === 'staff';
    const sessions = appointments.map(({ sessionId, purchaseId, serviceId, startsAt, timeZone, status }) => {
      const sameSession = (record: SessionSource) => record.clientId === clientId && record.sessionId === sessionId;
      const sourceSummary = summaries?.find(sameSession);
      const summary = staff || sourceSummary?.clientVisible === true ? sourceSummary : undefined;
      return {
        sessionId, purchaseId, serviceId, startsAt, timeZone, status,
        summary: summary ? {
          summaryId: summary.summaryId, status: summary.status, keyPoints: summary.keyPoints,
          nextSteps: summary.nextSteps, updatedAt: summary.updatedAt
        } : null,
        ...(!staff && sourceSummary?.clientNextSteps?.length && { sharedNextSteps: sourceSummary.clientNextSteps }),
        pendingNextSteps: (followUps ?? []).filter(followUp =>
          sameSession(followUp) && followUp.pending && (staff || followUp.clientVisible === true)
        ).map(({ followUpId, status, nextStep }) => ({ followUpId, status, nextStep })),
        recordings: (recordings ?? []).filter(sameSession).map(({ recordingId, status }) => ({ recordingId, status }))
      };
    }).sort((a, b) => (a.startsAt ?? '9999').localeCompare(b.startsAt ?? '9999') || a.sessionId.localeCompare(b.sessionId));
    return {
      clientId, intake, sessions, thread,
      ...(actor.kind === 'staff' && actor.role === 'owner' && { instructorId: record.instructorId }),
      payments: (payments ?? []).filter(payment => payment.clientId === clientId && purchases.has(payment.purchaseId))
        .map(({ purchaseId, paymentId, amountMinor, currency, status }) => ({ purchaseId, paymentId, amountMinor, currency, status })),
      preferences: preferences.flatMap(({ key, value, source, updatedAt }) => {
        if (source.kind === 'ai' && !mayReadObservations) return [];
        const provenance = !staff && source.kind === 'explicit' ? { kind: source.kind, actorKind: source.actorKind } : source;
        return [{ key, value, source: provenance, updatedAt }];
      })
    };
  }

  async setPreference(principal: Principal, clientId: string, body: unknown) {
    const { actor, record } = await this.access.require(principal, 'preference:write', { clientId });
    if (!record) throw missing();
    const { key, value, sourceRef } = preference.parse(body);
    return this.savePreference(clientId, key, value, { kind: 'explicit', actorKind: actor.kind, actorId: actor.id, sourceRef });
  }

  async setObservation(principal: Principal, clientId: string, body: unknown) {
    const { record } = await this.access.require(principal, 'observation:write', { clientId });
    if (!record) throw missing();
    if (principal.kind !== 'delegated' || actorOf(principal).kind !== 'staff') throw forbidden();
    const { key, value, inferenceId } = observation.parse(body);
    return this.savePreference(clientId, key, value, { kind: 'ai', workflowId: principal.workflowId, inferenceId });
  }

  private async savePreference(clientId: string, key: string, value: string, source: Provenance) {
    const updatedAt = Date.now();
    const _id = scopedKey(clientId, source.kind, key);
    const fields = { clientId, key, value, source, updatedAt };
    if (!await this.preferences.insert({ _id, createdAt: updatedAt, ...fields })) {
      await this.preferences.update(_id, { value, source, updatedAt });
    }
    return { key, value, source, updatedAt };
  }
}
