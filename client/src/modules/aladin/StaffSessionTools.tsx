import { useId, useState } from 'react';
import { sessionRequest, useSessionTask } from './api.js';
import type { RequestFailure, SessionRequest } from './api.js';
import { AppointmentList, displayTime, Failure, Inference, Outcome, readable } from './display.js';
import type { ActionOutcome, Appointment } from './display.js';
import { SessionSummary } from './SessionSummary.js';
import { SessionFollowUps } from './SessionFollowUps.js';
import './session-tools.css';

export type BookingChange = { kind: 'cancel' } | { kind: 'reschedule'; start: string };
type SchedulingIntent = { operationId: string; change: BookingChange };
export type RecordingReference = { status?: string; reference?: string };

export type StaffSessionToolsProps = {
  identityKey: string;
  sessionId: string;
  request?: SessionRequest;
  recording?: RecordingReference;
  onBookingRefresh: (sessionId: string) => void | Promise<void>;
};

export const staffSessionToolsPath = (sessionId: string) => '/owner/sessions/' + encodeURIComponent(sessionId);

type ContextReply = { context: {
  appointments: Appointment[]; intake?: string[];
  summaries?: { sessionId: string; keyPoints: string[]; nextSteps: string[] }[];
} };
type DraftReply = { result: { subject: string; body: string }; inferenceId?: string };

export function StaffSessionTools(props: StaffSessionToolsProps) {
  return <StaffSessionContent key={JSON.stringify([props.identityKey, props.sessionId])} {...props}/>;
}

function StaffSessionContent({ sessionId, request = sessionRequest, onBookingRefresh, recording }: StaffSessionToolsProps) {
  const [expired, setExpired] = useState(false);
  const expire = () => setExpired(true);
  if (expired) return <section className="st-ui st-panel"><Failure error={{ status: 401 }}/></section>;
  const base = `/api/owner/aladin/sessions/${encodeURIComponent(sessionId)}` as const;
  return <section className="st-ui st-panel" aria-label="Staff session tools">
    <h2>Staff session tools</h2>
    <p>Session <code>{sessionId}</code></p>
    <AdminAssistant {...{ sessionId, request, onBookingRefresh, expire }}/>
    <SessionSummary {...{ base, request, expire }}/>
    <SessionFollowUps {...{ base, request, expire }}/>
    {(recording?.status || recording?.reference) && <details className="st-disclosure">
      <summary>Recording</summary>
      {recording.status && <p>Status {readable(recording.status)}</p>}
      {recording.reference && <p>Reference <code>{recording.reference}</code></p>}
    </details>}
  </section>;
}

function AdminAssistant({ sessionId, request, onBookingRefresh, expire }: Pick<StaffSessionToolsProps, 'sessionId' | 'onBookingRefresh'> & {
  request: SessionRequest; expire: () => void;
}) {
  const task = useSessionTask();
  const [context, setContext] = useState<ContextReply['context']>();
  const [draft, setDraft] = useState<DraftReply>();
  const [kind, setKind] = useState<BookingChange['kind']>('reschedule');
  const changeId = useId();
  const [start, setStart] = useState('');
  const [proposed, setProposed] = useState<SchedulingIntent>();
  const [outcome, setOutcome] = useState<ActionOutcome>();
  const [error, setError] = useState<RequestFailure>();
  const [refreshFailed, setRefreshFailed] = useState(false);

  function fail(failure: RequestFailure) {
    if (failure.status === 401) expire();
    if (failure.status === 403) {
      setContext(undefined);
      setDraft(undefined);
      setProposed(undefined);
    }
    setError(failure);
  }

  function ask(action: 'context' | 'draft') {
    void task.run(async signal => {
      setError(undefined);
      if (action === 'context') {
        setContext(undefined);
        const reply = await request<ContextReply>('/api/owner/aladin/admin', { method: 'POST', body: { kind: action, sessionId }, signal });
        if (!signal.aborted) setContext(reply.context);
      } else {
        setDraft(undefined);
        const reply = await request<DraftReply>('/api/owner/aladin/admin', { method: 'POST', body: { kind: action, sessionId }, signal });
        if (!signal.aborted) setDraft(reply);
      }
    }, fail);
  }

  function schedule(intent: SchedulingIntent) {
    void task.run(async signal => {
      setError(undefined);
      setOutcome(undefined);
      setRefreshFailed(false);
      const reply = await request<{ operationId: string; outcome: ActionOutcome }>('/api/owner/aladin/admin', {
        method: 'POST', body: { kind: 'schedule', sessionId, ...intent }, signal
      });
      if (signal.aborted) return;
      setOutcome(reply.outcome);
      setProposed(undefined);
      setContext(undefined);
      setDraft(undefined);
      try {
        await onBookingRefresh(sessionId);
      } catch {
        if (!signal.aborted) setRefreshFailed(true);
      }
    }, failure => {
      if ([400, 401, 403, 404, 409, 422].includes(failure.status ?? 0)) setProposed(undefined);
      fail(failure);
    });
  }

  return <>
    <details className="st-disclosure">
      <summary>Pre-session context and draft</summary>
      <div className="st-actions">
        <button type="button" disabled={task.pending} onClick={() => ask('context')}>Read session context</button>
        <button type="button" disabled={task.pending} onClick={() => ask('draft')}>Prepare follow-up draft</button>
      </div>
      {context && <div className="st-stack">
        <h3>Appointment context</h3>
        {context.appointments.length ? <AppointmentList appointments={context.appointments}/> : <p>No appointments returned.</p>}
        {!!context.intake?.length && <details className="st-disclosure">
          <summary>Intake context</summary>
          <ul>{context.intake.map((item, i) => <li key={i}>{item}</li>)}</ul>
        </details>}
        {context.summaries?.map(item => <details className="st-disclosure" key={item.sessionId}>
          <summary>Summary for {item.sessionId}</summary>
          <h3>Key points</h3><ul>{item.keyPoints.map((point, i) => <li key={i}>{point}</li>)}</ul>
          <h3>Next steps</h3><ul>{item.nextSteps.map((step, i) => <li key={i}>{step}</li>)}</ul>
        </details>)}
      </div>}
      {draft && <div className="st-answer">
        <h3>Follow-up draft preview</h3>
        <p>This draft is unsent.</p>
        <strong>{draft.result.subject}</strong>
        <p className="st-prewrap">{draft.result.body}</p>
        <Inference id={draft.inferenceId}/>
      </div>}
    </details>
    <details className="st-disclosure">
      <summary>Change booking</summary>
      <form className="st-stack" onSubmit={event => {
        event.preventDefault();
        const date = new Date(start);
        if (proposed || task.pending || (kind === 'reschedule' && Number.isNaN(date.getTime()))) return;
        setProposed({
          operationId: crypto.randomUUID(),
          change: kind === 'cancel' ? { kind } : { kind, start: date.toISOString() }
        });
        setOutcome(undefined);
        setError(undefined);
      }}>
        <div className="st-field">
          <label htmlFor={changeId}>Change</label>
          <select id={changeId} value={kind} disabled={task.pending} onChange={event => {
            setKind(event.target.value === 'cancel' ? 'cancel' : 'reschedule');
            setProposed(undefined);
          }}>
            <option value="reschedule">Reschedule</option><option value="cancel">Cancel session</option>
          </select>
        </div>
        {kind === 'reschedule' && <label className="st-field">New start (your local time)
          <input type="datetime-local" value={start} disabled={task.pending} required onChange={event => {
            setStart(event.target.value);
            setProposed(undefined);
          }}/>
        </label>}
        <button disabled={task.pending || !!proposed}>Review change</button>
      </form>
      {proposed && <div className="st-answer">
        <p>{proposed.change.kind === 'cancel' ? 'Cancel this session?' : `Move this session to ${displayTime(proposed.change.start)} (your local time)?`}</p>
        <div className="st-actions">
          <button type="button" className="st-primary" disabled={task.pending} onClick={() => schedule(proposed)}>Confirm change</button>
          <button type="button" disabled={task.pending} onClick={() => setProposed(undefined)}>Back to change details</button>
        </div>
      </div>}
      {outcome && <div role="status"><Outcome outcome={outcome}/></div>}
      {refreshFailed && <p role="alert">The booking view could not refresh. Reload the appointment to see its current state.</p>}
    </details>
    {task.pending && <p role="status">Waiting for Aladin…</p>}
    <Failure error={error}/>
  </>;
}
