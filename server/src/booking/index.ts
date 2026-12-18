import { Booking } from './booking.js';
import { CalendarSync } from './calendar.js';
import type { BookingDependencies } from './contracts.js';
import { Email } from './email.js';
import { Payments } from './payments.js';
import type { BookingStore } from './store.js';

export * from './contracts.js';
export { createMongoBookingStore } from './store.js';
export type { BookingStore, BookingData, BookingQuery, Collection } from './store.js';
export { createBookingRouters } from './routes.js';
export { CalendarApiError, createGoogleCalendar } from './google-calendar.js';
export { createCalendarTokenProvider, loadCalendarConfig } from './calendar-config.js';
export type { CalendarConfig, CalendarCredentials } from './calendar-config.js';

export function createBooking<P>(store: BookingStore, deps: BookingDependencies<P>) {
  const { policy } = deps;
  const { reminderBeforeMinutes: offsets } = policy;
  if (policy.flow !== 'pay_before_confirmation_without_hold' ||
    !Number.isSafeInteger(policy.unpaidMinutes) || policy.unpaidMinutes <= 0 || policy.unpaidMinutes > 30 * 1440 ||
    !Number.isSafeInteger(policy.maxPaymentAttempts) || policy.maxPaymentAttempts <= 0 || policy.maxPaymentAttempts > 20 ||
    (policy.reviewWindowMinutes !== undefined &&
      (!Number.isSafeInteger(policy.reviewWindowMinutes) || policy.reviewWindowMinutes < 60 || policy.reviewWindowMinutes > 10080)) ||
    (offsets !== undefined && (!Array.isArray(offsets) || offsets.length < 1 || offsets.length > 3 ||
      new Set(offsets).size !== offsets.length ||
      [...offsets].some(offset => !Number.isSafeInteger(offset) || offset < 1 || offset > 180 * 1440)))) {
    throw new Error('Invalid booking policy');
  }
  const email = new Email(store, deps);
  const payments = new Payments(store, deps, email);
  const calendar = new CalendarSync(store, deps, email);
  const booking = new Booking(store, deps, email, async () => {
    const state = await calendar.pullEvents(true);
    if (state.status === 'failed') throw new Error(state.lastError ?? 'calendar_sync_failed');
  });
  return { booking, payments, calendar, email };
}

export function startBookingWorkers<P>(feature: ReturnType<typeof createBooking<P>>, options: {
  pollMs?: number;
  onError?(worker: 'booking' | 'calendar' | 'email'): void;
  bindNudge?(nudge: () => void): void;
} = {}) {
  let stopping = false;
  let timer: ReturnType<typeof setTimeout>;
  let active: Promise<void> | undefined;
  let rerun = false;
  function schedule(delay: number) {
    clearTimeout(timer);
    timer = setTimeout(() => { active = run(); }, delay).unref();
  }
  async function run() {
    rerun = false;
    for (const worker of ['booking', 'calendar', 'email'] as const) {
      if (stopping) return;
      try { await feature[worker].runDue(); }
      catch { options.onError?.(worker); }
    }
    active = undefined;
    if (!stopping) schedule(rerun ? 0 : (options.pollMs ?? 5000));
  }
  options.bindNudge?.(() => {
    if (stopping) return;
    if (active) {
      rerun = true;
      return;
    }
    schedule(0);
  });
  schedule(0);
  return async () => {
    stopping = true;
    clearTimeout(timer);
    await active;
  };
}
