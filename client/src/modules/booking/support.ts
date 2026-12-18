import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError } from '../ruhmaya/api.js';
import { paths } from '../ruhmaya/routes.js';
export { money } from '../ruhmaya/ui.js';

export const clientApi = '/api/client/booking';
export const staffApi = '/api/owner/booking';
export const encoded = encodeURIComponent;
export const bookingPaths = {
  service: paths.book,
  result: (purchaseId: string, sessionId?: string) => paths.bookingResult(purchaseId) +
    (sessionId ? '#' + sessionAnchor(sessionId) : ''),
  staff: (purchaseId?: string, sessionId?: string) => (purchaseId ? paths.ownerBooking(purchaseId) : paths.ownerBookings) +
    (purchaseId && sessionId ? '#' + sessionAnchor(sessionId) : ''),
  schedule: paths.ownerSchedule,
};
export const sessionAnchor = (sessionId: string) => 'session-' + encoded(sessionId);

const bookingEvent = 'ruhmaya:booking-changed';

export function invalidateBookingReads(purchaseId?: string) {
  window.dispatchEvent(new CustomEvent(bookingEvent, { detail: purchaseId }));
}

export function useBookingRefresh(refresh: () => void, purchaseId?: string) {
  useEffect(() => {
    function invalidate(event: Event) {
      const changed = (event as CustomEvent<string | undefined>).detail;
      if (!purchaseId || !changed || purchaseId === changed) refresh();
    }
    function restored(event: PageTransitionEvent) {
      if (event.persisted) refresh();
    }
    window.addEventListener(bookingEvent, invalidate);
    window.addEventListener('pageshow', restored);
    return () => {
      window.removeEventListener(bookingEvent, invalidate);
      window.removeEventListener('pageshow', restored);
    };
  }, [refresh, purchaseId]);
}

const errors: Record<string, string> = {
  accepted_intake_required: 'An accepted intake for this service and client is required. Please complete the intake again.',
  appointment_change_not_allowed: 'The booking policy does not allow this change.',
  appointment_changed: 'This appointment changed. Review its current details before trying again.',
  booking_identity_required: 'We couldn’t load your account email. Please try again.',
  booking_key_reused: 'This booking request already has different details. Review your selection and try again.',
  booking_schedule_unconfigured: 'Working hours have not been configured.',
  calendar_availability_unavailable: 'The calendar is temporarily unavailable. Try again shortly.',
  calendar_retry_unavailable: 'Calendar retry is unavailable for this appointment state.',
  calendar_sync_in_progress: 'Calendar sync is still running. Refresh for the latest status.',
  calendar_sync_unsupported: 'Google Calendar event sync is not configured for this environment.',
  instructor_not_found: 'The selected instructor account could not be found.',
  checkout_closed: 'Checkout has closed for this purchase. Refresh to see the current status.',
  checkout_provider_unavailable: 'The payment provider is temporarily unavailable. Try again shortly.',
  email_dispatch_in_progress: 'An email is being processed for this session. Try the change again shortly.',
  gateway_unconfigured: 'Online checkout is currently unavailable.',
  invalid_appointment_transition: 'The current appointment status does not allow this action.',
  payment_already_pending: 'A payment attempt is awaiting verification. Refresh for its latest status.',
  payment_attempt_mismatch: 'This checkout needs staff review.',
  payment_reconciliation_unavailable: 'The provider could not verify this payment attempt. Try again shortly.',
  payment_retries_exhausted: 'This purchase has reached its payment attempt limit. Contact staff for help.',
  payment_review_required: 'Staff must finish reviewing the payment before resolving the appointment.',
  payments_unavailable: 'Contact RUHMAYA for help with your payment.',
  programme_schedule_not_allowed: 'These times do not meet the programme scheduling terms. Review the terms and choose different times.',
  provider_attempt_not_found: 'The provider has no matching payment attempt.',
  purchase_not_found: 'This purchase could not be found.',
  quote_changed: 'Payment details changed. Contact RUHMAYA before continuing.',
  schedule_changed: 'Working hours changed. Review the updated availability.',
  service_ineligible: 'This account is not eligible to book the service.',
  service_terms_changed: 'The service terms changed. Choose your appointments again to continue.',
  service_unavailable: 'This service is currently unavailable for online booking.',
  slot_unavailable: 'A selected time is no longer available. Review the updated availability.',
};

export function errorMessage(error: unknown) {
  if (!(error instanceof ApiError)) return 'The request could not be completed. Check your connection and try again.';
  if (error.status === 401) return 'Sign in to continue.';
  if (error.status === 403 && !errors[error.code]) return 'You do not have permission to access this record or action.';
  if (error.status === 429) return 'Too many requests. Wait a moment and try again.';
  if (errors[error.code]) return errors[error.code];
  if (error.message !== error.code) return error.message;
  return error.status === 404 ? 'This feature or record is unavailable.' : 'The request could not be completed. Try again shortly.';
}

export function stateLabel(value: string) {
  if (value === 'successful') return 'Paid';
  if (value === 'accepted') return 'Accepted by email provider';
  if (value === 'ok') return 'Synced';
  if (value === 'idle') return 'Not synced yet';
  const spaced = value.replace(/([a-z])([A-Z])/g, '$1 $2').replaceAll('_', ' ');
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

export function dateKey(value: string | number, zone: string) {
  const fields = new Intl.DateTimeFormat('en', {
    timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(new Date(value));
  const part = (type: string) => fields.find(field => field.type === type)?.value;
  return [part('year'), part('month'), part('day')].join('-');
}

export function addDays(date: string, days: number) {
  const value = new Date(date + 'T00:00:00Z');
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

export function localTime(value: string | number, zone: string) {
  return new Intl.DateTimeFormat('en-IN', {
    timeZone: zone, dateStyle: 'medium', timeStyle: 'short',
  }).format(new Date(value));
}

export function safeHttps(value?: string) {
  if (!value) return undefined;
  try {
    const url = new URL(value);
    if (url.protocol === 'https:' && !url.username && !url.password) return url.href;
  } catch {
    return undefined;
  }
}

export function useRead<T>(load: (signal: AbortSignal) => Promise<T>) {
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<{ load: typeof load; attempt: number; data?: T; error?: unknown }>();
  const [refreshing, setRefreshing] = useState(true);
  useEffect(() => {
    const controller = new AbortController();
    setRefreshing(true);
    void load(controller.signal).then(
      data => { if (!controller.signal.aborted) setState({ load, attempt, data }); },
      error => {
        if (controller.signal.aborted) return;
        const denied = error instanceof ApiError && [401, 403, 404].includes(error.status);
        setState(previous => ({ load, attempt, data: !denied && previous?.load === load ? previous.data : undefined, error }));
      },
    ).finally(() => { if (!controller.signal.aborted) setRefreshing(false); });
    return () => controller.abort();
  }, [load, attempt]);
  return {
    data: state?.load === load ? state.data : undefined,
    error: state?.load === load && state.attempt === attempt ? state.error : undefined,
    loading: refreshing || state?.load !== load || state?.attempt !== attempt,
    refresh: useCallback(() => setAttempt(value => value + 1), []),
  };
}

export function useCommand() {
  const controller = useRef<AbortController>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => () => controller.current?.abort(), []);
  async function run(action: (signal: AbortSignal) => Promise<void>, failed: (error: unknown, signal: AbortSignal) => void | Promise<void>) {
    if (controller.current) return;
    const active = new AbortController();
    controller.current = active;
    setBusy(true);
    try { await action(active.signal); }
    catch (error) { if (!active.signal.aborted) await failed(error, active.signal); }
    finally {
      controller.current = null;
      if (!active.signal.aborted) setBusy(false);
    }
  }
  return { busy, run };
}

export function useIntentKey() {
  const intent = useRef<{ signature: string; key: string }>(null);
  return (signature: string) => {
    if (intent.current?.signature !== signature) intent.current = { signature, key: crypto.randomUUID() };
    return intent.current.key;
  };
}
