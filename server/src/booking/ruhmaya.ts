import type { Booking as AladinBooking } from '../aladin/contracts.js';
import { actorOf } from '../ruhmaya/access.js';
import type { Action as HostAction, Client, Principal } from '../ruhmaya/access.js';
import type { FeatureServices, RuhmayaFeature } from '../ruhmaya/app.js';
import { offerOf, programmeOf } from '../ruhmaya/catalogue.js';
import type { HistorySources } from '../ruhmaya/history.js';
import { Problem } from '../ruhmaya/http.js';
import type { DeliveryState, SubmissionEmail } from '../ruhmaya/submissions.js';
import { BookingError } from './contracts.js';
import type { Access, BookingDependencies, Calendar, Draft } from './contracts.js';
import { createBooking, createBookingRouters, createMongoBookingStore, startBookingWorkers } from './index.js';
import { ruhmayaNotices } from './ruhmaya-notices.js';
import type { BookingStore } from './store.js';

type Caller = Principal | undefined;
type Operations = ReturnType<typeof createBooking<Caller>>;
type SubmissionNotice = Parameters<SubmissionEmail['submit']>[0];

export type RuhmayaBookingOptions = Omit<BookingDependencies<Caller>, 'access' | 'catalogue' | 'calendar'> & {
  calendar?: Calendar;
  /** Resolve the approved, verified client email from the host identity system. */
  clientEmail?(client: Client): Promise<string | undefined>;
  isInstructor?(instructorId: string): boolean;
  approvedEmail?: Access<Caller>['approvedEmail'];
  staffLinks?: Access<Caller>['staffLinks'];
  /** Render approved intake/enquiry copy. Submissions owns and verifies the recipient. */
  submissionNotice?(notice: SubmissionNotice): Pick<Draft, 'subject' | 'text'>;
  store?: BookingStore;
  worker?: false | Parameters<typeof startBookingWorkers<Caller>>[1];
};

function accessAdapter(host: FeatureServices, options: RuhmayaBookingOptions): Access<Caller> {
  return {
    async buyer(principal) {
      if (principal?.kind !== 'client') return;
      const email = await options.clientEmail?.(principal);
      if (!email) return;
      const clientId = await host.access.registerClient(principal.id);
      return { ownerId: 'client:' + clientId, clientId, email };
    },
    async allows(principal, action, target) {
      if (action === 'availability') return true;
      if (!principal) return false;
      const actor = actorOf(principal);
      const scope = { clientId: target.clientId, sessionId: target.sessionId };
      const allowed = (permission: HostAction) => host.access.can(principal, permission, scope);
      switch (action) {
        case 'purchase:create': case 'checkout':
          return principal.kind === 'client' && target.ownerId === 'client:' + principal.id &&
            await allowed('booking:read') && await allowed('booking:change');
        case 'purchase:read': case 'client:bookings': case 'session:read': case 'meet:read':
          return allowed('booking:read');
        case 'session:reschedule': case 'session:cancel':
          return allowed('booking:change');
        case 'staff:list':
          return principal.kind === 'staff';
        case 'staff:read':
          return actor.kind === 'staff' && await allowed('booking:read');
        case 'instructor:schedule':
          return principal.kind === 'staff' &&
            (principal.role === 'owner' || (principal.role === 'instructor' && target.instructorId === principal.id));
        case 'staff:schedule': case 'staff:resolve': case 'staff:payment': case 'staff:calendar':
          return principal.kind === 'staff' && principal.role === 'owner';
        case 'email:submit':
          return target.source?.type === 'follow_up' && actor.kind === 'staff' && await allowed('followup:write');
        case 'email:read':
          if (actor.kind !== 'staff') return false;
          if (target.source?.type === 'booking') return allowed('booking:read');
          if (target.source?.type === 'payment') return principal.kind === 'staff' && principal.role === 'owner';
          if (target.source?.type === 'follow_up') return !!target.sessionId && await allowed('followup:write');
          return host.access.can(principal, 'submission:read');
      }
    },
    async acceptedIntake({ reference, buyer, serviceId, programme, receiptToken }) {
      if (!buyer.clientId) return false;
      const intake = { intakeId: reference, clientId: buyer.clientId };
      return receiptToken
        ? host.submissions.claimAcceptedForClient({
          ...intake, programme: programme ?? programmeOf(serviceId) ?? '', receiptToken,
        })
        : host.submissions.acceptedForClient(intake);
    },
    hasAcceptedIntake: clientId => host.submissions.hasAcceptedIntake(clientId),
    instructor: clientId => host.access.assignedInstructor(clientId),
    isInstructor: options.isInstructor,
    approvedEmail: options.approvedEmail,
    async staffLinks(principal, target) {
      const extra = await options.staffLinks?.(principal, target);
      let intake;
      if (principal && target.intakeId && target.clientId &&
        await host.access.can(principal, 'intake:read', { clientId: target.clientId, sessionId: target.sessionId })) {
        try {
          intake = await host.submissions.readLinkedIntake(principal, { intakeId: target.intakeId, clientId: target.clientId, sessionId: target.sessionId });
        } catch (error) {
          if (!(error instanceof Problem) || error.status !== 404) throw error;
        }
      }
      return { intake, extra };
    },
  };
}

function historySources(store: BookingStore): HistorySources {
  return {
    async bookings(clientId) {
      const sessions = await store.find('sessions', { clientId });
      const purchases = await store.find('purchases', { 'buyer.clientId': clientId });
      const services = new Map(purchases.map(purchase => [purchase._id, offerOf(purchase.service.id)]));
      return sessions.flatMap(session => {
        const service = services.get(session.purchaseId);
        if (!service) return [];
        return [{
          clientId, sessionId: session._id, purchaseId: session.purchaseId, serviceId: service,
          startsAt: new Date(session.start).toISOString(), timeZone: session.zone, status: session.status,
        }];
      });
    },
    async payments(clientId) {
      const purchases = await store.find('purchases', { 'buyer.clientId': clientId });
      const ids = purchases.flatMap(purchase => purchase.attemptIds);
      if (!ids.length) return [];
      const attempts = await store.find('payments', { _id: { $in: ids } });
      return attempts.map(attempt => ({
        clientId, purchaseId: attempt.purchaseId, paymentId: attempt._id, amountMinor: attempt.amountMinor,
        currency: attempt.currency,
        status: attempt.refundedMinor === attempt.amountMinor ? 'refunded' :
          attempt.refundedMinor > 0 ? 'partially_refunded' : attempt.status,
      }));
    },
  };
}

function submissionEmail(email: Operations['email'], render: NonNullable<RuhmayaBookingOptions['submissionNotice']>): SubmissionEmail {
  function delivery(record: Awaited<ReturnType<typeof email.approvedStatus>>) {
    if (!record) return;
    const state: DeliveryState = record.status === 'cancelled' ? 'failed' :
      record.status === 'queued' || record.status === 'sending' ? 'pending' : record.status;
    return { state, code: record.failure };
  }
  return {
    async submit(notice) {
      const record = await email.enqueueApproved({ type: notice.kind, id: notice.submissionId }, notice.notificationId, {
        ...render(notice), to: notice.recipient,
      });
      return delivery(record)!;
    },
    async status(key) {
      const [kind, id, extra] = key.split(':');
      if (extra !== undefined || (kind !== 'intake' && kind !== 'enquiry') || !id) return;
      return delivery(await email.approvedStatus({ type: kind, id }, key));
    },
  };
}

export async function createRuhmayaBookingFeature(host: FeatureServices, options: RuhmayaBookingOptions, origin = 'https://ruhmaya.life') {
  if (!options.calendar) {
    throw new Error('Booking requires a Calendar adapter or configured Google Calendar credentials.');
  }
  const store = options.store ?? (host.db && await createMongoBookingStore(host.db));
  if (!store) throw new Error('Booking requires the shared MongoDB database');
  let nudge = () => {};
  const paymentSettings = host.businessSettings ?? options.paymentSettings;
  const defaults = ruhmayaNotices({
    origin, ownerEmail: options.policy.ownerEmail ?? '',
    address: async () => (await paymentSettings?.())?.inPersonAddress,
  });
  const operations = createBooking<Caller>(store, {
    ...options,
    paymentSettings,
    staffActorId: principal => principal ? actorOf(principal).id : undefined,
    policy: {
      ...options.policy,
      reminderBeforeMinutes: options.policy.reminderBeforeMinutes ?? [1440, 120, 60],
      notices: options.policy.notices ?? defaults.notices,
      paymentNotice: options.policy.paymentNotice ?? defaults.paymentNotice,
    },
    calendar: options.calendar,
    onWorkQueued: () => {
      options.onWorkQueued?.();
      nudge();
    },
    access: accessAdapter(host, options),
    // Legacy ids (`clarity`) quote their online offer but keep the requested id, so purchases stored under them still check out.
    async catalogue(id) {
      if (!offerOf(id)) return;
      const service = await host.catalogue.get(id);
      if (!service.schedulingEligible || !service.durationMinutes || service.intakeRequired === null ||
        (service.sessionCount !== 1 && service.sessionCount !== 4)) return;
      return {
        id, name: service.name, amountMinor: service.amountMinor, currency: service.currency,
        durationMinutes: service.durationMinutes, sessionCount: service.sessionCount,
        requiresIntake: service.intakeRequired, online: service.format === 'online', programme: service.programme,
      };
    },
  });
  const routers = createBookingRouters(operations, host.principal);
  const publicRoutes = createBookingRouters(operations, () => undefined);
  const worker = options.worker;
  const feature: RuhmayaFeature = {
    public: { path: '/booking', router: publicRoutes.public },
    client: { path: '/booking', router: routers.visitor },
    owner: { path: '/booking', router: routers.staff },
    callbacks: { path: '/booking', router: routers.callbacks },
    email: options.submissionNotice ? submissionEmail(operations.email, options.submissionNotice) : undefined,
    history: historySources(store),
    close: worker === false ? undefined : startBookingWorkers(operations, {
      ...worker,
      bindNudge: fn => {
        nudge = fn;
        worker?.bindNudge?.(fn);
      },
    }),
  };
  return { feature, ...operations, aladinBooking: aladinBooking(operations.booking) };
}

function aladinBooking(booking: Operations['booking']): AladinBooking {
  return {
    async change(caller, target, change, operationId) {
      try {
        const session = await booking.session(caller, target.sessionId);
        if (session.clientId !== target.clientId) return { status: 'rejected', code: 'forbidden' };
        if (change.kind === 'cancel') {
          await booking.cancel(caller, target.sessionId, operationId);
          return { status: 'cancelled' };
        }
        await booking.reschedule(caller, target.sessionId, Date.parse(change.start), operationId);
        return { status: 'applied', referenceId: target.sessionId };
      } catch (error) {
        if (!(error instanceof BookingError)) throw error;
        if (error.code === 'slot_unavailable') return { status: 'unavailable' };
        return { status: 'rejected', code: error.code };
      }
    },
  };
}
