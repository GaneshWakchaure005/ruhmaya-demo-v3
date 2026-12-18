import { offerOf, programmeOf } from '../ruhmaya/catalogue.js';
import type { Catalogue, OfferId } from '../ruhmaya/catalogue.js';
import type { Principal } from '../ruhmaya/access.js';
import type { UserContext as History } from '../ruhmaya/history.js';
import { BookingError } from '../booking/contracts.js';
import type { BookingConfirmation, Draft } from '../booking/contracts.js';
import type { Email } from '../booking/email.js';
import type { Access, PublicContent, Session, SessionPermission, Staff, UserContext } from './contracts.js';
import type { FollowUpDependencies, FollowUps, Trigger, WorkflowIdentity } from './follow-ups.js';

type EmailOwner = FollowUpDependencies['owners']['email'];
type EmailDispatch = Parameters<EmailOwner['dispatch']>[0];
export interface BookingFollowUpEmail {
  principal(workflow: WorkflowIdentity, trigger: Trigger, actionId: string): Promise<Extract<Principal, { kind: 'delegated' }> | undefined>;
  render(request: EmailDispatch): Promise<Draft | undefined>;
}

export function bookingFollowUpEmail(email: Pick<Email<Principal | undefined>, 'followUpStatus' | 'submit'>, policy: BookingFollowUpEmail): EmailOwner {
  async function principal(workflow: WorkflowIdentity, trigger: Trigger, actionId: string) {
    const delegate = await policy.principal(workflow, trigger, actionId);
    if (delegate?.actor.kind === 'staff' && delegate.workflowId === actionId) return delegate;
  }
  return {
    async outcome(actionId, workflow, trigger) {
      const caller = await principal(workflow, trigger, actionId);
      if (!caller) return { status: 'rejected', code: 'workflow_permission_denied' };
      try {
        const receipt = await email.followUpStatus(caller, trigger.sessionId, actionId);
        if (receipt) return receipt.status === 'cancelled' ? { status: 'cancelled' } : { status: 'applied', referenceId: receipt.id };
      } catch (error) {
        if (error instanceof BookingError && error.status === 403) return { status: 'rejected', code: error.code };
        throw error;
      }
    },
    async dispatch(request) {
      const { actionId, workflow, trigger } = request;
      const caller = await principal(workflow, trigger, actionId);
      const draft = caller && await policy.render(request);
      if (!caller || !draft) return { status: 'rejected', code: 'workflow_email_not_approved' };
      try {
        const receipt = await email.submit(caller, { type: 'follow_up', id: trigger.sessionId }, actionId, draft, {
          sessionId: trigger.sessionId, revision: Number(trigger.bookingRevision)
        });
        return receipt.status === 'cancelled' ? { status: 'cancelled' } : { status: 'applied', referenceId: receipt.id };
      } catch (error) {
        if (!(error instanceof BookingError) || error.status >= 500) throw error;
        if (error.code === 'appointment_changed') return { status: 'cancelled' };
        return { status: 'rejected', code: error.code };
      }
    }
  };
}

export function bookingConfirmationSource(booking: {
  pendingConfirmations(): Promise<BookingConfirmation[]>;
  acknowledgeConfirmation(id: string): Promise<void>;
}) {
  return async (followUps: FollowUps) => {
    for (const { _id, sessionId, clientId, occurredAt, revision } of await booking.pendingConfirmations()) {
      await followUps.onBookingConfirmed({
        id: _id, event: 'booking.confirmed', sessionId, clientId, bookingRevision: String(revision), occurredAt
      });
      await booking.acknowledgeConfirmation(_id);
    }
  };
}

export function bookingSessionAccess(
  booking: { session(caller: Principal, sessionId: string): Promise<{ sessionId: string; clientId?: string } | undefined> },
  allowed: (caller: Staff, target: Session, permission: SessionPermission) => Promise<boolean>
): Access {
  return {
    async session(caller, sessionId, permission) {
      let session;
      try {
        session = await booking.session(caller, sessionId);
      } catch (error) {
        if (error instanceof BookingError && [403, 404].includes(error.status)) return;
        throw error;
      }
      if (!session?.clientId || session.sessionId !== sessionId) return;
      const target = { sessionId, clientId: session.clientId };
      if (await allowed(caller, target, permission)) return target;
    }
  };
}

export function catalogueContent(
  catalogue: Pick<Catalogue, 'list'>,
  content: Omit<PublicContent, 'catalogue'>,
  paths: (id: OfferId, schedulingEligible: boolean) => { offeringPath: string; bookingPath?: string }
): PublicContent {
  // Content written before offers names the legacy service id; it means the online offer.
  const offer = (id: string) => offerOf(id) ?? id;
  return {
    ...content,
    answers: content.answers.map(entry => entry.offeringId ? { ...entry, offeringId: offer(entry.offeringId) } : entry),
    offeringQuestions: content.offeringQuestions.map(entry => ({ ...entry, offeringId: offer(entry.offeringId) })),
    async catalogue() {
      const services = await catalogue.list();
      return services.map(({ id, name, description, amountMinor, currency, schedulingEligible }) => ({
        id, name, description, amountMinor, currency, ...paths(id, schedulingEligible)
      }));
    }
  };
}

export function userContext(history: Pick<History, 'read'>, catalogue: Pick<Catalogue, 'list'>): UserContext {
  async function read(caller: Principal, clientId: string) {
    const [context, services] = await Promise.all([history.read(caller, clientId), catalogue.list()]);
    const names = new Map(services.map(service => [service.id, service.name]));
    const appointments = context.sessions.map(session => ({
      clientId: context.clientId,
      sessionId: session.sessionId, serviceName: names.get(session.serviceId) ?? session.serviceId,
      startsAt: session.startsAt, timeZone: session.timeZone, status: session.status,
      programmeId: programmeOf(session.serviceId) === 'self-discovery' ? session.purchaseId : undefined,
      nextSteps: [...new Set([
        ...(session.summary?.nextSteps ?? []), ...(session.sharedNextSteps ?? []), ...session.pendingNextSteps.map(step => step.nextStep)
      ])].slice(0, 20)
    }));
    return { context, appointments };
  }

  return {
    async client(caller) {
      const { context, appointments } = await read(caller, caller.id);
      return { clientId: context.clientId, appointments };
    },
    async staff(caller, target) {
      const { context, appointments } = await read(caller, target.clientId);
      return {
        clientId: context.clientId, appointments,
        intake: context.intake.slice(0, 20).map(entry => JSON.stringify(entry).slice(0, 2000)),
        summaries: context.sessions.flatMap(session => session.summary?.keyPoints.length ? [{
          sessionId: session.sessionId, clientId: context.clientId, keyPoints: session.summary.keyPoints, nextSteps: session.summary.nextSteps
        }] : [])
      };
    }
  };
}
