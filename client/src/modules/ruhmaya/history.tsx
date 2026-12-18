import { GoogleAccountLink } from './GoogleAccountLink.js';
import { useState } from 'react';
import { api } from './api.js';
import { useNavigation } from './navigation.js';
import { paths } from './routes.js';
import type { PageProps } from './routes.js';
import { useSessions } from './session.js';
import { invalidateThreadAssignment } from './thread-events.js';
import { clientIdPattern } from './staff-pages.js';
import { Action, ActionLink, Facts, Field, Notice, Page, Panel, RequestError, dateTime, formatIntakeAnswer, formatStatus, issue, money, useFormAction, useResource } from './ui.js';
import type { IntakeAnswer } from './ui.js';

type Preference = {
  key: string; value: string; updatedAt: number;
  source: { kind: 'explicit'; actorKind: 'staff' | 'client'; actorId?: string; sourceRef?: string } |
    { kind: 'ai'; workflowId: string; inferenceId: string };
};
type Session = {
  sessionId: string; purchaseId: string; serviceId: string; startsAt: string | null; timeZone: string | null; status: string;
  summary: { summaryId: string; status: string; keyPoints: string[]; nextSteps: string[]; updatedAt: number } | null;
  sharedNextSteps?: string[]; pendingNextSteps: { followUpId: string; status: string; nextStep: string }[];
  recordings: { recordingId: string; status: string }[];
};
type History = {
  clientId: string; instructorId?: string | null;
  intake: { intakeId: string; serviceId: string; acceptedAt: number; formVersion?: string; answers?: Record<string, IntakeAnswer> }[];
  sessions: Session[];
  payments: { purchaseId: string; paymentId: string; amountMinor: number; currency: string; status: string }[];
  preferences: Preference[];
  thread?: { clientId: string; threadId: string; instructorId: string };
};

function Points({ title, points }: { title: string; points?: string[] }) {
  if (!points?.length) return null;
  return <div><h4>{title}</h4><ul className="rm-bullets">{points.map((point, index) => <li key={index}>{point}</li>)}</ul></div>;
}

function Appointments({ history, audience }: { history: History; audience: 'owner' | 'client' }) {
  const navigation = useNavigation();
  const groups = new Map<string, Session[]>();
  for (const session of history.sessions) {
    const group = groups.get(session.purchaseId);
    if (group) group.push(session);
    else groups.set(session.purchaseId, [session]);
  }
  return <div className="rm-stack">
    {!groups.size && <Panel title="Appointments"><p>No appointments are available.</p></Panel>}
    {[...groups].map(([purchaseId, sessions]) => {
      const booking = audience === 'owner' ? paths.ownerBooking(purchaseId) : paths.bookingResult(purchaseId);
      const payments = history.payments.filter(payment => payment.purchaseId === purchaseId);
      return <Panel key={purchaseId} title={formatStatus(sessions[0].serviceId) + ' · ' + sessions.length + (sessions.length === 1 ? ' session' : ' sessions')}
        actions={navigation.available(booking) && <ActionLink href={booking} tone="secondary">Open booking</ActionLink>}>
        <p className="rm-muted">Purchase {purchaseId}</p>
        <ol className="rm-session-list">{sessions.map((session, index) => {
          const tools = paths.sessionTools(session.sessionId);
          return <li key={session.sessionId} className="rm-stack">
            <div className="rm-row"><div><h3>Session {index + 1}</h3>
              <p className="rm-muted">{session.startsAt ? dateTime(session.startsAt, session.timeZone) : 'Time pending'}</p></div>
              <span className="rm-status">{formatStatus(session.status)}</span>
            </div>
            {session.summary && <details><summary>Session summary · {formatStatus(session.summary.status)}</summary>
              <div className="rm-stack">
                <Points title="Key points" points={session.summary.keyPoints}/>
                <Points title="Next steps" points={session.summary.nextSteps}/>
              </div>
            </details>}
            <Points title="Shared next steps" points={session.sharedNextSteps}/>
            <Points title="Pending next steps" points={session.pendingNextSteps.map(step => step.nextStep + ' · ' + formatStatus(step.status))}/>
            {session.recordings.length > 0 && <Facts items={session.recordings.map(recording =>
              ['Recording ' + recording.recordingId, formatStatus(recording.status)])}/>}
            {audience === 'owner' && navigation.available(tools) && <div className="rm-actions">
              <ActionLink href={tools} tone="secondary">Open session tools</ActionLink>
            </div>}
          </li>;
        })}</ol>
        {payments.length > 0 && <section className="rm-stack">
          <h3>Payments</h3>
          <Facts items={payments.map(payment => [payment.paymentId, money(payment.amountMinor, payment.currency) + ' · ' + formatStatus(payment.status)])}/>
        </section>}
      </Panel>;
    })}
  </div>;
}

function Preferences({ endpoint, rows, refresh }: { endpoint: string; rows: Preference[]; refresh: () => void }) {
  const action = useFormAction();
  return <Panel title="Preferences">
    {rows.length ? <ul className="rm-preferences">{rows.map(item => <li key={item.source.kind + ':' + item.key}>
      <strong>{item.key}</strong><p>{item.value}</p>
      <p className="rm-muted">{item.source.kind === 'ai' ? 'AI observation' : 'Explicit preference · ' + item.source.actorKind} · {dateTime(item.updatedAt)}</p>
      {item.source.kind === 'explicit' && item.source.sourceRef && <p className="rm-muted">Source {item.source.sourceRef}</p>}
    </li>)}</ul> : <p>No preferences have been recorded.</p>}
    <form className="rm-form" onSubmit={event => {
      const data = new FormData(event.currentTarget);
      const key = String(data.get('key')).trim();
      const value = String(data.get('value')).trim();
      const sourceRef = String(data.get('sourceRef')).trim();
      void action.perform(async signal => {
        await api(endpoint + '/preferences', { method: 'PUT', body: { key, value, ...(sourceRef && { sourceRef }) }, signal });
        refresh();
      }, { event });
    }}>
      <h3>Save an explicit preference</h3>
      <RequestError error={action.error}/>
      <Field label="Preference key" hint="Use letters, numbers, underscores or hyphens. Start with a letter or number." error={issue(action.error, 'key')}>
        {props => <input {...props} name="key" required maxLength={80}/>}
      </Field>
      <Field label="Preference" error={issue(action.error, 'value')}>
        {props => <textarea {...props} name="value" required maxLength={2000} rows={2}/>}
      </Field>
      <Field label="Source reference (optional)" error={issue(action.error, 'sourceRef')}>
        {props => <input {...props} name="sourceRef" maxLength={80}/>}
      </Field>
      <div className="rm-actions"><Action type="submit" disabled={action.pending}>{action.pending ? 'Saving…' : 'Save preference'}</Action></div>
    </form>
  </Panel>;
}

function Assignment({ endpoint, history, refresh }: { endpoint: string; history: History; refresh: () => void }) {
  const directory = useResource(signal => api<{ id: string }[]>('/api/owner/instructors', { signal }), 'instructors');
  const [selected, setSelected] = useState(history.instructorId ?? '');
  const action = useFormAction();
  return <Panel title="Instructor assignment">
    {directory.loading ? <Notice>Loading instructor accounts…</Notice> : directory.error ? <RequestError error={directory.error}/>
      : <form className="rm-form" onSubmit={event => void action.perform(async signal => {
        await api(endpoint + '/assignment', { method: 'PUT', body: { instructorId: selected || null }, signal });
        invalidateThreadAssignment(history.clientId);
        refresh();
      }, { event })}>
        <p className="rm-muted">Changing the instructor closes access to the previous private thread.</p>
        <RequestError error={action.error}/>
        <Field label="Instructor" error={issue(action.error, 'instructorId')}>
          {props => <select {...props} value={selected} onChange={event => setSelected(event.target.value)} disabled={action.pending}>
            <option value="">Unassigned</option>
            {directory.data?.map(({ id }) => <option key={id}>{id}</option>)}
            {history.instructorId && !directory.data?.some(({ id }) => id === history.instructorId) &&
              <option value={history.instructorId} disabled>{history.instructorId} (unavailable)</option>}
          </select>}
        </Field>
        <div className="rm-actions"><Action type="submit" disabled={action.pending || selected === (history.instructorId ?? '')}>
          {action.pending ? 'Saving…' : 'Save assignment'}</Action></div>
      </form>}
  </Panel>;
}

function HistoryView({ clientId, audience, canAssign }: { clientId: string; audience: 'owner' | 'client'; canAssign: boolean }) {
  const navigation = useNavigation();
  const endpoint = '/api/' + audience + '/clients/' + encodeURIComponent(clientId);
  const [revision, refresh] = useState(0);
  const [notice, setNotice] = useState<string>();
  const result = useResource(signal => api<History>(endpoint + '/history', { signal }), endpoint, revision);
  const history = result.data;
  const thread = history?.thread && paths.thread(history.thread.clientId, history.thread.threadId, audience);
  return <Page title={audience === 'owner' ? 'Client history' : 'Your history'} back={audience === 'owner' ? { href: paths.staff, label: 'Staff workspace' } : undefined}>
    <div className="rm-stack">
      {audience === 'client' && <GoogleAccountLink audience="client"/>}
      {result.loading ? <Notice>Loading history…</Notice> : result.error ? <>
        <RequestError error={result.error}/>
        <div className="rm-actions"><Action tone="secondary" onClick={() => refresh(value => value + 1)}>Try again</Action></div>
      </> : history && <>
        {notice && <Notice tone="success">{notice}</Notice>}
        <div className="rm-row">
          {audience === 'owner' && <p className="rm-muted">Client {history.clientId}</p>}
          {audience === 'client' && navigation.available(paths.clientAssistant) &&
            <ActionLink href={paths.clientAssistant} tone="secondary">Open client assistant</ActionLink>}
          {thread && navigation.available(thread) && <ActionLink href={thread} tone="secondary">Open private messages</ActionLink>}
        </div>
        <Appointments history={history} audience={audience}/>
        <Panel title="Intake">
          {history.intake.length ? <ul className="rm-record-list">{history.intake.map(record => <li key={record.intakeId}>
            <div><strong>{formatStatus(record.serviceId)}</strong><p>{dateTime(record.acceptedAt)}</p></div>
            {record.answers && <details><summary>View answers</summary>
              <Facts items={Object.entries(record.answers).map(([key, value]) => [key, formatIntakeAnswer(value)])}/>
            </details>}
            {canAssign && <ActionLink href={paths.ownerIntake(record.intakeId)} tone="secondary">Open intake record</ActionLink>}
          </li>)}</ul> : <p>No intake records are available.</p>}
        </Panel>
        <Preferences endpoint={endpoint} rows={history.preferences} refresh={() => { setNotice('Preference saved.'); refresh(value => value + 1); }}/>
        {canAssign && <Assignment endpoint={endpoint} history={history}
          refresh={() => { setNotice('Instructor assignment updated.'); refresh(value => value + 1); }}/>}
      </>}
    </div>
  </Page>;
}

export function StaffHistoryPage({ params }: PageProps) {
  const { staff } = useSessions();
  if (staff.status !== 'ready') return null;
  if (!clientIdPattern.test(params.clientId)) return <Page title="Client history" back={{ href: paths.staff, label: 'Staff workspace' }}>
    <Notice tone="error">The client reference is invalid.</Notice>
  </Page>;
  return <HistoryView clientId={params.clientId} audience="owner" canAssign={staff.account.role === 'owner'}/>;
}

export function ClientHistoryPage({ params }: PageProps) {
  const { client } = useSessions();
  if (client.status !== 'ready') return null;
  if (params.clientId && params.clientId !== client.account.id) return <Page title="Your history">
    <Notice tone="error">You do not have permission to open this client’s history.</Notice>
  </Page>;
  return <HistoryView clientId={client.account.id} audience="client" canAssign={false}/>;
}
