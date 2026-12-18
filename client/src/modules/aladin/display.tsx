import type { RequestFailure } from './api.js';

export type Appointment = {
  sessionId: string; serviceName: string; status: string; startsAt: string | null; timeZone: string | null;
  programmeId?: string; nextSteps?: string[];
};

export function displayTime(value: number | string, zone?: string | null) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return 'Time unavailable';
  try {
    return new Intl.DateTimeFormat(undefined, {
      dateStyle: 'medium', timeStyle: 'short', timeZone: zone ?? undefined
    }).format(date);
  } catch {
    return date.toISOString();
  }
}

export const readable = (value: string) => value.replaceAll('_', ' ');

export function Inference({ id }: { id?: string }) {
  return id ? <p className="st-muted">Inference ID <code>{id}</code></p> : null;
}

export function Failure({ error }: { error?: RequestFailure }) {
  if (!error) return null;
  const message = error.status === 401 ? 'Your session has expired. Sign in to continue.'
    : error.status === 403 ? 'Access to this action was denied.'
    : error.status === 409 ? 'The record changed. Review the current information before retrying.'
    : error.status === 404 ? 'The requested record is unavailable.'
    : error.status === 400 ? 'The server rejected this request. Check the entered values.'
    : 'The request could not be completed. Try again.';
  return <div role="alert" className="st-alert">
    <p>{message} {error.code && <code>{error.code}</code>}</p>
    <Inference id={error.inferenceId}/>
  </div>;
}

export function AppointmentList({ appointments, showSteps = true }: { appointments: Appointment[]; showSteps?: boolean }) {
  return <ul className="st-records">{appointments.map(appointment => <li key={appointment.sessionId}>
    <strong>{appointment.serviceName}</strong>
    <p>{appointment.startsAt ? <time dateTime={appointment.startsAt}>
      {displayTime(appointment.startsAt, appointment.timeZone)} ({appointment.timeZone ?? 'your local time'})
    </time> : 'Time to be confirmed'} · {readable(appointment.status)}</p>
    {appointment.programmeId && <small>Programme {appointment.programmeId}</small>}
    {showSteps && !!appointment.nextSteps?.length && <ul>{appointment.nextSteps.map((step, index) =>
      <li key={index}>{step}</li>)}</ul>}
  </li>)}</ul>;
}

export type ActionOutcome = { status: 'applied'; referenceId: string } | { status: 'rejected'; code: string }
  | { status: 'unavailable' | 'cancelled' };

export function Outcome({ outcome }: { outcome: ActionOutcome }) {
  return <p>
    <strong>{outcome.status[0].toUpperCase() + outcome.status.slice(1)}</strong>
    {outcome.status === 'rejected' && <> · <code>{outcome.code}</code></>}
    {outcome.status === 'applied' && <> · Reference <code>{outcome.referenceId}</code></>}
  </p>;
}

