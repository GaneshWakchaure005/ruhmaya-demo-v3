import { z } from 'zod';
import { identifier } from '../brainer/contracts.js';

import type { Client, DirectPrincipal, Staff } from '../ruhmaya/access.js';

export type { Staff } from '../ruhmaya/access.js';
export type Caller = DirectPrincipal;
export type Session = { sessionId: string; clientId: string };
export type SessionPermission = 'context:read' | 'follow-up:draft' | 'booking:change' |
  'summary:read' | 'summary:generate' | 'summary:correct' | 'follow-up:read' | 'follow-up:override';
export type Access = {
  // Resolve the live assignment and permission. Return undefined for denied or unknown sessions.
  session(caller: Staff, sessionId: string, permission: SessionPermission): Promise<Session | undefined>;
};

const boundedText = z.string().trim().min(1).max(2000);
export const summaryOutput = z.object({
  keyPoints: z.array(boundedText).min(1).max(20),
  nextSteps: z.array(boundedText).max(20)
}).strict();
const appointment = z.object({
  sessionId: identifier, clientId: identifier, serviceName: z.string().max(200), startsAt: z.iso.datetime().nullable(),
  timeZone: z.string().max(128).nullable(), status: z.string().max(100),
  programmeId: identifier.optional(), nextSteps: z.array(boundedText).max(20).optional()
}).strip();
export const clientContext = z.object({
  clientId: identifier, appointments: z.array(appointment).max(100)
}).strip();
export const staffContext = clientContext.extend({
  intake: z.array(boundedText).max(20).optional(),
  summaries: z.array(summaryOutput.extend({ sessionId: identifier, clientId: identifier }).strip()).max(20).optional()
});
export type UserContext = {
  client(caller: Client): Promise<z.input<typeof clientContext>>;
  staff(caller: Staff, session: Session): Promise<z.input<typeof staffContext>>;
};

export const sourceReference = z.object({
  kind: z.enum(['approved-notes', 'approved-transcript']), id: identifier, version: identifier
}).strict();
export type SummarySource = {
  reference: z.infer<typeof sourceReference>; target: Session; text: string;
};
export type SummarySources = {
  // Resolve eligibility and permission to use this particular source for inference.
  resolve(caller: Staff, session: Session): Promise<SummarySource | undefined>;
};

export type Offering = {
  id: string; name: string; description: string | null; amountMinor: number; currency: string;
  offeringPath: string; bookingPath?: string;
};
export type PublicContent = {
  enquiryPath: string;
  answers: readonly { questions: readonly string[]; answer: string; offeringId?: string }[];
  offeringQuestions: readonly { questions: readonly string[]; offeringId: string }[];
  catalogue(): Promise<readonly Offering[]>;
};

export const bookingChange = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('reschedule'), start: z.iso.datetime({ offset: true }) }).strict(),
  z.object({ kind: z.literal('cancel') }).strict()
]);
export const actionResult = z.discriminatedUnion('status', [
  z.object({ status: z.literal('applied'), referenceId: identifier }).strict(),
  z.object({ status: z.literal('unavailable') }).strict(),
  z.object({ status: z.literal('cancelled') }).strict(),
  z.object({ status: z.literal('rejected'), code: identifier }).strict()
]);
export type ActionResult = z.infer<typeof actionResult>;
export type Booking = {
  // Apply the same access, idempotency and availability checks used by the staff Booking API.
  change(caller: Staff, target: Session, change: z.infer<typeof bookingChange>, operationId: string): Promise<ActionResult>;
};

export const draftOutput = z.object({
  subject: z.string().trim().min(1).max(200).regex(/^[^\r\n]+$/), body: z.string().trim().min(1).max(6000)
}).strict();

export class AladinError extends Error {
  constructor(readonly code: 'invalid_output' | 'inference_failed' | 'inference_disabled', readonly inferenceId?: string) {
    super(code);
  }
}
