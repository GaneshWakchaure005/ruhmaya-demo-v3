import { randomUUID } from 'node:crypto';
import { createBooking, day, minute } from '../../src/booking/index.js';
import type {
  BookingData, BookingDependencies, BookingQuery, BookingStore, CalendarInput, CalendarResult, Collection,
  Draft, PaymentObservation, Service, Webhook,
} from '../../src/booking/index.js';

export const start = Date.parse('2027-01-04T05:00:00Z');
export const iso = (value: number) => new Date(value).toISOString();
export const quote = { amountMinor: 99_900, currency: 'INR' };
const visitors = ['alice', 'bob'];
export const schedule = {
  zone: 'Asia/Kolkata', stepMinutes: 15, noticeMinutes: 30, horizonDays: 45,
  hours: Array.from({ length: 7 }, (_, weekday) => ({ weekday, startMinute: 9 * 60, endMinute: 17 * 60 })),
};

export function memoryStore(): BookingStore {
  let tables = new Map<string, Map<string, any>>();
  function storage(state: typeof tables): BookingData {
    function table(name: Collection) {
      if (!state.has(name)) state.set(name, new Map());
      return state.get(name)!;
    }
    function field(row: any, path: string) {
      return path.split('.').reduce((item, part) => item?.[part], row);
    }
    function matches(row: any, query: BookingQuery) {
      return Object.entries(query).every(([key, condition]) => {
        const value = field(row, key);
        if (typeof condition !== 'object') return value === condition;
        return (condition.$exists === undefined || (value !== undefined) === condition.$exists) &&
          (condition.$gt === undefined || value > condition.$gt) &&
          (condition.$gte === undefined || value >= condition.$gte) &&
          (condition.$lt === undefined || value < condition.$lt) &&
          (condition.$lte === undefined || value <= condition.$lte) &&
          (condition.$ne === undefined || value !== condition.$ne) &&
          (condition.$in === undefined || condition.$in.includes(value));
      });
    }
    return {
      async get(name, id) { return structuredClone(table(name).get(id)); },
      async find(name, query = {}, options = {}) {
        const items = [...table(name).values()].filter(row => matches(row, query));
        items.sort((first, second) => {
          for (const [key, direction] of Object.entries(options.sort ?? {})) {
            const a = field(first, key);
            const b = field(second, key);
            if (a !== b) return a < b ? -direction : direction;
          }
          return 0;
        });
        return structuredClone(items.slice(0, options.limit ?? items.length));
      },
      async put(name, row) { table(name).set(row._id, structuredClone(row)); },
      async remove(name, id) { table(name).delete(id); },
    };
  }
  let locked = Promise.resolve();
  return {
    get: (name, id) => storage(tables).get(name, id),
    find: (name, query, options) => storage(tables).find(name, query, options),
    put: (name, row) => storage(tables).put(name, row),
    remove: (name, id) => storage(tables).remove!(name, id),
    snapshot: run => run(storage(structuredClone(tables))),
    transaction(run) {
      const next = locked.then(async () => {
        const snapshot = structuredClone(tables);
        const result = await run(storage(snapshot));
        tables = snapshot;
        return result;
      });
      locked = next.then(() => {}, () => {});
      return next;
    },
  };
}

export type Caller = 'alice' | 'bob' | 'staff' | 'anonymous';
export async function setup(store: BookingStore = memoryStore()) {
  let clock = start - day;
  let price = quote.amountMinor;
  let unavailable = false;
  let failConference = false;
  let pendingConference = false;
  let timeoutOnce = false;
  let failMail = false;
  let verifyRead: PaymentObservation | undefined;
  const events = new Map<string, CalendarInput>();
  const syncCalls: CalendarInput[] = [];
  const providerCheckouts = new Map<string, string>();
  const blocked: { start: number; end: number }[] = [];
  const sent = new Map<string, Draft>();
  const services: Record<string, Service> = {
    clarity: { id: 'clarity', name: 'Clarity', ...quote, durationMinutes: 45, sessionCount: 1, requiresIntake: true, online: true },
    discovery: { id: 'discovery', name: 'Self Discovery', amountMinor: 399_900, currency: 'INR', durationMinutes: 60, sessionCount: 4, requiresIntake: true, online: true },
  };
  const dependencies: BookingDependencies<Caller> = {
    async catalogue(id) {
      const service = services[id];
      if (service) return { ...service, amountMinor: id === 'clarity' ? price : service.amountMinor };
    },
    now: () => clock,
    access: {
      async buyer(caller) {
        if (visitors.includes(caller)) return { ownerId: caller, clientId: caller, email: caller + '@example.com' };
      },
      async allows(caller, action, target) {
        if (action === 'availability') return true;
        if (caller === 'staff') return true;
        return visitors.includes(caller) && !action.startsWith('staff:') && !action.startsWith('email:') &&
          (target.ownerId === caller || (action === 'client:bookings' && target.clientId === caller));
      },
      async acceptedIntake({ reference, buyer, serviceId }) { return reference === buyer.ownerId + '-' + serviceId; },
      async approvedEmail(caller, _source, draft) { return caller === 'staff' && draft.to === 'owner@example.com'; },
      async staffLinks(_principal, target) { return { intakeId: target.intakeId }; },
    },
    policy: {
      flow: 'pay_before_confirmation_without_hold', unpaidMinutes: 60, maxPaymentAttempts: 3, reminderBeforeMinutes: [60],
      programme({ operation, proposed }) {
        if (operation !== 'create') return true;
        return proposed.every((session, index) => session.start - proposed[0].start === index * 7 * day);
      },
      change: ({ session, now }) => !session || session.start > now,
      notices(notice) {
        return [{ recipientKey: 'visitor', draft: {
          to: notice.visitorEmail, subject: notice.kind,
          text: [notice.serviceName, notice.start, notice.localStart, notice.zone, notice.sessionCount, notice.joinUrl].join(' '),
        } }];
      },
    },
    gateway: {
      async createCheckout({ attemptId }) {
        providerCheckouts.set(attemptId, 'provider-' + attemptId);
        return { providerAttemptId: providerCheckouts.get(attemptId)!, url: 'https://pay.example.com/' + attemptId };
      },
      async verify(message) { return verified(message); },
      async inspect() { return verifyRead; },
    },
    calendar: {
      async busy(_range, exclude) {
        if (unavailable) throw new Error('Unavailable');
        return [...blocked, ...[...events.values()].filter(event => event.eventId !== exclude)];
      },
      async sync(input): Promise<CalendarResult> {
        events.set(input.eventId, input);
        syncCalls.push(input);
        if (timeoutOnce) { timeoutOnce = false; throw new Error('Timed out after insert'); }
        if (failConference) return { meet: 'failed' };
        if (pendingConference) return { meet: 'pending' };
        return { meet: 'ready', joinUrl: 'https://meet.google.com/' + input.eventId };
      },
      async cancel(input) { events.delete(input.eventId); },
    },
    mail: {
      async send({ id, ...draft }) {
        if (failMail) throw new Error('Temporary send failure');
        if (!sent.has(id)) sent.set(id, draft);
        return { providerMessageId: 'mail-' + id };
      },
      async verify(message) { return verified(message); },
    },
  };
  const operations = createBooking(store, dependencies);
  const { booking, payments } = operations;
  await booking.setSchedule('staff', schedule);
  async function purchase(caller: 'alice' | 'bob', times = [start], id = 'clarity') {
    return booking.create(caller, { requestKey: randomUUID(), serviceId: id, starts: times, intakeId: caller + '-' + id });
  }
  async function checkout(caller: Caller, id: string, amountMinor = price) {
    return payments.checkout(caller, id, { amountMinor, currency: 'INR' });
  }
  function observation(attempt: Awaited<ReturnType<typeof checkout>>, patch: Partial<PaymentObservation> = {}): PaymentObservation {
    const { amountMinor, currency, attemptId, purchaseId, serviceId } = attempt;
    return {
      amountMinor, currency, attemptId, purchaseId, serviceId,
      eventId: randomUUID(), providerAttemptId: 'provider-' + attemptId, status: 'successful', ...patch,
    };
  }
  return {
    ...operations, dependencies, store, purchase, checkout, observation, events, syncCalls, sent, providerCheckouts, blocked,
    setClock(value: number) { clock = value; },
    setPrice(value: number) { price = value; },
    breakAvailability(value: boolean) { unavailable = value; },
    breakConference(value: boolean) { failConference = value; },
    delayConference(value: boolean) { pendingConference = value; },
    timeoutCalendar() { timeoutOnce = true; },
    breakMail(value: boolean) { failMail = value; },
    setProviderRead(value: PaymentObservation) { verifyRead = value; },
  };
}

export const signed = (data: unknown): Webhook => ({ body: Buffer.from(JSON.stringify(data)), headers: { 'x-fixture-signature': 'verified' } });
function verified(message: Webhook) {
  if (message.headers['x-fixture-signature'] === 'verified') return JSON.parse(message.body.toString('utf8'));
}

