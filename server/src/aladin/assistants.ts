import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { BrainerError, identifier } from '../brainer/contracts.js';
import { actionResult, AladinError, clientContext, draftOutput, staffContext } from './contracts.js';
import type { Access, Booking, Caller, PublicContent, SessionPermission, Staff, UserContext } from './contracts.js';
import type { bookingChange } from './contracts.js';
import type { AladinModel } from './model.js';

export function staffCaller(caller?: Caller): Staff {
  if (!caller) throw new BrainerError('UNAUTHENTICATED');
  if (caller.kind !== 'staff') throw new BrainerError('FORBIDDEN');
  return caller;
}

export async function staffSession(access: Access, caller: Staff, sessionId: string, permission: SessionPermission) {
  const target = await access.session(caller, sessionId, permission);
  if (!target || target.sessionId !== sessionId) throw new BrainerError('FORBIDDEN');
  return target;
}

const normalise = (question: string) => question.trim().toLowerCase().replace(/\s+/g, ' ').replace(/[?.!]+$/, '').trim();
const matches = (questions: readonly string[], question: string) => questions.some(text => normalise(text) === question);
const selection = z.object({ sessionIds: z.array(identifier).max(100) }).strict();
export const clientTopics = ['appointments', 'programme', 'next_steps'] as const;
const clientPageSize = 20;

export class Assistants {
  constructor(
    private readonly model: AladinModel, private readonly access: Access, private readonly context: UserContext,
    private readonly booking: Booking, private readonly content: PublicContent
  ) {}

  async visitor(question: string) {
    const key = normalise(question);
    const faq = this.content.answers.find(entry => matches(entry.questions, key));
    const offeringId = this.content.offeringQuestions.find(entry => matches(entry.questions, key))?.offeringId ?? faq?.offeringId;
    if (offeringId) {
      const offering = (await this.content.catalogue()).find(entry => entry.id === offeringId);
      if (offering) {
        const { id, name, description, amountMinor, currency, offeringPath, bookingPath } = offering;
        return { status: 'answer', answer: faq?.answer ?? description ?? name, offering: { id, name, description, amountMinor, currency },
          destination: bookingPath ?? offeringPath };
      }
    } else if (faq) {
      return { status: 'answer', answer: faq.answer };
    }
    return { status: 'enquiry', destination: this.content.enquiryPath };
  }

  async client(caller: Caller | undefined, topic: typeof clientTopics[number], page?: { sessionId?: string; after?: string }) {
    if (!caller) throw new BrainerError('UNAUTHENTICATED');
    if (caller.kind !== 'client') throw new BrainerError('FORBIDDEN');
    const context = await this.context.client(caller);
    if (context.clientId !== caller.id) throw new BrainerError('FORBIDDEN');
    const own = context.appointments.filter(appointment => appointment.clientId === caller.id);
    const requested = page?.sessionId ? own.find(appointment => appointment.sessionId === page.sessionId) : undefined;
    if (page?.sessionId && !requested) throw new BrainerError('NOT_FOUND');
    const matching = own.filter(appointment => {
      if (topic === 'programme') return !!appointment.programmeId && (!requested || requested.programmeId === appointment.programmeId);
      return (!requested || requested.sessionId === appointment.sessionId) &&
        (topic !== 'next_steps' || !!appointment.nextSteps?.length);
    });
    const after = page?.after ? matching.findIndex(appointment => appointment.sessionId === page.after) : -1;
    if (page?.after && after === -1) throw new BrainerError('NOT_FOUND');
    const batch = matching.slice(after + 1, after + 1 + clientPageSize);
    const nextCursor = matching.length > after + 1 + clientPageSize ? batch.at(-1)?.sessionId : undefined;
    const appointments = clientContext.parse({ clientId: context.clientId, appointments: batch }).appointments
      .map(({ clientId: _clientId, ...appointment }) => appointment);
    if (!appointments.length) return { appointments };
    if (topic === 'appointments') return { appointments, nextCursor };
    const { result, inferenceId } = await this.model.decide({
      feature: 'client-agent', operationId: randomUUID(), clientId: caller.id, promptVersion: 'client-selection-v1',
      outputFormat: 'client_session_selection', schema: selection,
      instructions: 'Use the supplied appointment records to answer the topic. Return every supplied session ID. The server selects the permitted facts to display.',
      data: { topic, appointments: appointments.map(({ sessionId, status, startsAt, programmeId, nextSteps }) => ({
        sessionId, status, startsAt, programmeId,
        ...(topic === 'next_steps' && { nextSteps: nextSteps?.map(step => step.slice(0, 200)) })
      })) }
    });
    const allowed = new Set(appointments.map(appointment => appointment.sessionId));
    if (result.sessionIds.length !== allowed.size || new Set(result.sessionIds).size !== allowed.size ||
        result.sessionIds.some(id => !allowed.has(id))) throw new AladinError('invalid_output', inferenceId);
    return { inferenceId, appointments, nextCursor };
  }

  private async permittedContext(caller: Staff, sessionId: string, permission: 'context:read' | 'follow-up:draft') {
    const target = await staffSession(this.access, caller, sessionId, permission);
    const context = await this.context.staff(caller, target);
    if (context.clientId !== target.clientId) throw new BrainerError('FORBIDDEN');
    const appointments = context.appointments.filter(appointment => appointment.clientId === target.clientId);
    const session = appointments.find(appointment => appointment.sessionId === sessionId);
    const rank = (appointment: typeof appointments[number]) => appointment.sessionId === sessionId ? 0 :
      session?.programmeId && appointment.programmeId === session.programmeId ? 1 : 2;
    const selected = appointments.sort((a, b) => rank(a) - rank(b)).slice(0, 100);
    const summariesById = new Map(context.summaries?.filter(summary => summary.clientId === target.clientId)
      .map(summary => [summary.sessionId, summary]));
    const summaries = selected.flatMap(appointment => summariesById.get(appointment.sessionId) ?? []).slice(0, 20);
    return { target, context: staffContext.parse({ ...context, appointments: selected, summaries }) };
  }

  async adminContext(caller: Staff, sessionId: string) {
    const { target, context } = await this.permittedContext(caller, sessionId, 'context:read');
    return { target, context };
  }

  async draft(caller: Staff, sessionId: string) {
    const { target, context } = await this.permittedContext(caller, sessionId, 'follow-up:draft');
    const draft = await this.model.decide({
      ...target, feature: 'admin-draft', operationId: randomUUID(), promptVersion: 'staff-draft-v1',
      outputFormat: 'follow_up_draft', schema: draftOutput,
      instructions: 'Draft a logistical follow-up using the supplied scheduling facts and agreed next steps only. Omit sensitive notes, diagnosis, counselling and new commitments.',
      data: { sessionId, appointments: context.appointments.slice(0, 4) }
    });
    const current = await staffSession(this.access, caller, sessionId, 'follow-up:draft');
    if (current.clientId !== target.clientId) throw new BrainerError('FORBIDDEN');
    return draft;
  }

  async schedule(caller: Staff, sessionId: string, change: z.infer<typeof bookingChange>, operationId: string) {
    const target = await staffSession(this.access, caller, sessionId, 'booking:change');
    return { operationId, outcome: actionResult.parse(await this.booking.change(caller, target, change, operationId)) };
  }
}
