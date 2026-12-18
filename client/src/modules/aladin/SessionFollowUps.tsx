import { useState } from 'react';
import { useSessionTask } from './api.js';
import type { RequestFailure, SessionRequest } from './api.js';
import { displayTime, Failure, Inference, Outcome, readable } from './display.js';
import type { ActionOutcome } from './display.js';

type Action = { owner: 'user-context'; nextStep: string; clientVisible?: boolean }
  | { owner: 'email'; templateId: string; generate: boolean }
  | { owner: 'booking'; change: { kind: 'cancel' } | { kind: 'reschedule'; start: string } };
type Override = 'pending' | 'paused' | 'cancelled';
type FollowUp = {
  _id: string; revision: number; action: Action;
  workflow: { ruleId: string; ruleVersion: string };
  trigger: { event: string; occurredAt: number };
  state: Override | 'preparing' | 'dispatching' | 'completed' | 'failed';
  dueAt: number; readyAt?: number; updatedAt: number; inferenceIds: string[]; result?: ActionOutcome;
  override?: { state: Override; at: number };
};

const overrideLabel = { pending: 'Resume', paused: 'Pause', cancelled: 'Cancel' };
const actionLabels = { 'user-context': 'Client next step', email: 'Email', booking: 'Booking change' };

export function SessionFollowUps({ base, request, expire }: { base: `/api/${string}`; request: SessionRequest; expire: () => void }) {
  const task = useSessionTask();
  const path = `${base}/follow-ups` as const;
  const [items, setItems] = useState<FollowUp[]>();
  const [error, setError] = useState<RequestFailure>();
  const [notice, setNotice] = useState('');
  const [proposal, setProposal] = useState<{ id: string; state: Override }>();

  function fail(failure: RequestFailure) {
    if (failure.status === 401) expire();
    if (failure.status === 403) setItems(undefined);
    setError(failure);
  }

  async function read(signal: AbortSignal, id?: string) {
    if (id) {
      const result = await request<FollowUp>(`${path}/${encodeURIComponent(id)}`, { signal });
      if (!signal.aborted) setItems(previous => previous?.map(item => item._id === id ? result : item));
    } else {
      const result = await request<FollowUp[]>(path, { signal });
      if (!signal.aborted) setItems(result);
    }
  }

  function load(id?: string) {
    void task.run(async signal => {
      setError(undefined);
      setNotice('');
      setProposal(undefined);
      await read(signal, id);
    }, fail);
  }

  function override(item: FollowUp, state: Override) {
    void task.run(async signal => {
      setError(undefined);
      setNotice('');
      try {
        const saved = await request<FollowUp>(`${path}/${encodeURIComponent(item._id)}`, {
          method: 'PATCH', body: { expectedRevision: item.revision, state }, signal
        });
        if (signal.aborted) return;
        setItems(previous => previous?.map(entry => entry._id === item._id ? saved : entry));
        setNotice('Follow-up updated to ' + readable(saved.state) + '.');
      } catch (error) {
        if (signal.aborted) return;
        if ((error as RequestFailure).status !== 409) throw error;
        setNotice('The follow-up changed before the update. Review its refreshed state.');
      } finally {
        if (!signal.aborted) setProposal(undefined);
      }
      await read(signal);
    }, fail);
  }

  return <details className="st-disclosure" onToggle={event => {
    if (event.currentTarget.open && items === undefined && !error) load();
  }}>
    <summary>Follow-ups</summary>
    <button type="button" disabled={task.pending} onClick={() => load()}>Refresh follow-ups</button>
    {task.pending && <p role="status">Checking follow-up state…</p>}
    {notice && <p role="status">{notice}</p>}
    <Failure error={error}/>
    {items?.length === 0 && <p>No follow-ups for this session.</p>}
    {items?.map(item => {
      const options: Override[] = item.state === 'paused' ? ['pending', 'cancelled']
        : item.state === 'pending' || item.state === 'preparing' ? ['paused', 'cancelled'] : [];
      const confirming = proposal?.id === item._id ? proposal : undefined;
      return <details className="st-disclosure" key={item._id} onToggle={event => {
        if (event.currentTarget.open) load(item._id);
      }}>
        <summary>{actionLabels[item.action.owner]} · {readable(item.state)} · {displayTime(item.dueAt)}</summary>
        <h3>Action</h3>
        {item.action.owner === 'user-context' && <p>{item.action.nextStep}</p>}
        {item.action.owner === 'email' && <p>Template <code>{item.action.templateId}</code>{item.action.generate && ' · Generated draft'}</p>}
        {item.action.owner === 'booking' && <p>{item.action.change.kind === 'cancel' ? 'Cancel session'
          : 'Reschedule to ' + displayTime(item.action.change.start)}</p>}
        <p>Workflow <code>{item.workflow.ruleId}</code> · Version <code>{item.workflow.ruleVersion}</code></p>
        <p>Triggered by {item.trigger.event} on {displayTime(item.trigger.occurredAt)}</p>
        <p>Updated {displayTime(item.updatedAt)}{item.readyAt !== undefined && ' · Ready ' + displayTime(item.readyAt)}</p>
        {item.override && <p>Last override {readable(item.override.state)} · {displayTime(item.override.at)}</p>}
        {item.result && <><h3>Result</h3><Outcome outcome={item.result}/></>}
        {item.inferenceIds.map(id => <Inference key={id} id={id}/>)}
        {item.state === 'dispatching' && <p>Dispatch is in progress.</p>}
        <div className="st-actions">
          <button type="button" disabled={task.pending} onClick={() => load(item._id)}>Refresh this follow-up</button>
          {options.map(state => <button type="button" key={state} disabled={task.pending}
            onClick={() => setProposal({ id: item._id, state })}>{overrideLabel[state]} follow-up</button>)}
        </div>
        {confirming && options.includes(confirming.state) && <div className="st-answer">
          <p>{overrideLabel[confirming.state]} this follow-up?</p>
          <div className="st-actions">
            <button type="button" className="st-primary" disabled={task.pending} onClick={() => override(item, confirming.state)}>Confirm {overrideLabel[confirming.state].toLowerCase()}</button>
            <button type="button" disabled={task.pending} onClick={() => setProposal(undefined)}>Keep current state</button>
          </div>
        </div>}
      </details>;
    })}
  </details>;
}
