import { useState } from 'react';
import { useSessionTask } from './api.js';
import type { RequestFailure, SessionRequest } from './api.js';
import { displayTime, Failure, Inference, readable } from './display.js';

type Source = { kind: string; id: string; version: string };
type SummaryText = { keyPoints: string[]; nextSteps: string[] };
type SummaryVersion = SummaryText & {
  version: string; source: Source; inferenceId: string; updatedAt: number;
  sharedSteps?: { indices: number[]; approvedAt: number };
};
type Summary = {
  status: 'generating' | 'missing_source' | 'incomplete_output' | 'generation_failed' | 'completed';
  reason?: string; source?: Source; inferenceId?: string; current?: SummaryVersion;
};
type Props = { base: `/api/${string}`; request: SessionRequest; expire: () => void };
const statuses = {
  generating: 'Generating summary', missing_source: 'Approved source unavailable',
  incomplete_output: 'Generated output was incomplete', generation_failed: 'Generation failed', completed: 'Summary completed'
};

function SourceDetails({ source, inferenceId }: { source?: Source; inferenceId?: string }) {
  if (!source && !inferenceId) return null;
  return <details className="st-disclosure">
    <summary>Source and inference</summary>
    {source && <p>{source.kind} · <code>{source.id}</code> · Version <code>{source.version}</code></p>}
    <Inference id={inferenceId}/>
  </details>;
}

export function SessionSummary({ base, request, expire }: Props) {
  const task = useSessionTask();
  const path = `${base}/summary` as const;
  const [summary, setSummary] = useState<Summary | null>();
  const [error, setError] = useState<RequestFailure>();
  const [notice, setNotice] = useState('');
  const [editorRevision, setEditorRevision] = useState(0);

  function fail(failure: RequestFailure) {
    if (failure.status === 401) expire();
    if (failure.status === 403) setSummary(undefined);
    setError(failure);
  }

  async function read(signal: AbortSignal) {
    try {
      const result = await request<Summary>(path, { signal });
      if (!signal.aborted) setSummary(result);
    } catch (error) {
      if (signal.aborted) return;
      if ((error as RequestFailure).status === 404) setSummary(null);
      else throw error;
    }
  }

  function load() {
    void task.run(async signal => {
      setError(undefined);
      await read(signal);
    }, fail);
  }

  function mutate(method: 'POST' | 'PATCH' | 'PUT', body?: unknown) {
    void task.run(async signal => {
      setError(undefined);
      setNotice(method === 'POST' ? 'Generating summary…' : 'Saving summary changes…');
      try {
        const result = await request<Summary>(`${path}${method === 'PUT' ? '/shared-next-steps' : ''}`, { method, body, signal });
        if (signal.aborted) return;
        setSummary(result);
        setEditorRevision(previous => previous + 1);
        setNotice(method === 'PUT' ? 'Sharing updated.' : method === 'PATCH' ? 'Correction saved. Review the next steps before sharing.' : '');
      } catch (error) {
        if (signal.aborted) return;
        setNotice('');
        if ((error as RequestFailure).status !== 409) throw error;
        setSummary(undefined);
        setEditorRevision(previous => previous + 1);
        await read(signal);
        if (!signal.aborted) setNotice('A newer record was loaded. Review the current summary and confirm your changes again.');
      }
    }, failure => {
      setNotice('');
      fail(failure);
    });
  }

  return <details className="st-disclosure" onToggle={event => {
    if (event.currentTarget.open && summary === undefined && !error) load();
  }}>
    <summary>Session summary and sharing</summary>
    <div className="st-actions">
      <button type="button" disabled={task.pending} onClick={load}>Refresh summary</button>
      <button type="button" className="st-primary"
        disabled={task.pending || summary === undefined} onClick={() => mutate('POST')}>
        {summary?.status === 'generating' ? 'Check or retry generation' : summary?.current ? 'Generate new summary' : 'Generate summary'}
      </button>
    </div>
    <div role="status">
      {(notice || task.pending) && <p>{notice || 'Loading summary…'}</p>}
      {summary === null && <p>No summary has been generated.</p>}
      {summary && <p>{statuses[summary.status]}{summary.reason ? ' · ' + readable(summary.reason) : ''}</p>}
    </div>
    <Failure error={error}/>
    {summary && <SourceDetails source={summary.source} inferenceId={summary.inferenceId}/>}
    {summary?.current && <>
      <h3>{summary.status === 'completed' ? 'Current completed version' : 'Earlier completed version'}</h3>
      <SummaryEditor key={JSON.stringify([summary.current.version, summary.current.sharedSteps?.indices, editorRevision])} version={summary.current}
        disabled={task.pending || summary.status === 'generating'} mutate={mutate}/>
    </>}
  </details>;
}

function SummaryEditor({ version, disabled, mutate }: {
  version: SummaryVersion; disabled: boolean;
  mutate: (method: 'PATCH' | 'PUT', body: unknown) => void;
}) {
  const [keyPoints, setKeyPoints] = useState(version.keyPoints);
  const [nextSteps, setNextSteps] = useState(version.nextSteps);
  const [selected, setSelected] = useState(version.sharedSteps?.indices ?? []);
  const [confirmShare, setConfirmShare] = useState(false);
  const [editing, setEditing] = useState(false);
  const valid = keyPoints.length && [...keyPoints, ...nextSteps].every(value => value.trim() && value.length <= 2000);

  return <div className="st-stack">
    <p>Updated {displayTime(version.updatedAt)}</p>
    <SourceDetails source={version.source} inferenceId={version.inferenceId}/>
    <h3>Staff-only key points</h3>
    <ul>{version.keyPoints.map((point, index) => <li key={index}>{point}</li>)}</ul>
    <fieldset className="st-choices" disabled={disabled || editing}>
      <legend>Next steps to share with the client</legend>
      {!version.nextSteps.length && <p>No next steps in this version.</p>}
      {version.nextSteps.map((step, index) => <label key={index}>
        <input type="checkbox" checked={selected.includes(index)} onChange={event => {
          setConfirmShare(false);
          setSelected(previous => event.target.checked ? [...previous, index] : previous.filter(value => value !== index));
        }}/>
        <span>{step}{version.sharedSteps?.indices.includes(index) && <small className="st-shared">Shared with client</small>}</span>
      </label>)}
      {!!version.nextSteps.length && <div className="st-actions">
        {confirmShare ? <>
          <button type="button" className="st-primary" onClick={() => mutate('PUT', {
            expectedVersion: version.version, indices: [...selected].sort((a, b) => a - b)
          })}>{selected.length ? 'Confirm selected next steps' : 'Confirm removal of shared next steps'}</button>
          <button type="button" onClick={() => setConfirmShare(false)}>Back to selections</button>
        </> : <button type="button" onClick={() => setConfirmShare(true)}>Review sharing</button>}
      </div>}
    </fieldset>
    {!editing && <button type="button" disabled={disabled} onClick={() => {
      setConfirmShare(false);
      setEditing(true);
    }}>Correct summary</button>}
    {editing && <form className="st-stack" onSubmit={event => {
      event.preventDefault();
      if (valid) mutate('PATCH', { expectedVersion: version.version, summary: {
        keyPoints: keyPoints.map(item => item.trim()), nextSteps: nextSteps.map(item => item.trim())
      } });
    }}>
      {([['Key point', keyPoints, setKeyPoints], ['Next step', nextSteps, setNextSteps]] as const).map(([label, values, setValues]) =>
        <fieldset className="st-stack" key={label} disabled={disabled}>
          <legend>{label}s</legend>
          {values.map((value, index) => <div key={index} className="st-stack">
            <label className="st-field">{label} {index + 1}
              <textarea rows={2} required maxLength={2000} value={value} onChange={event =>
                setValues(previous => previous.map((item, n) => n === index ? event.target.value : item))}/>
            </label>
            <button type="button" disabled={label === 'Key point' && values.length === 1}
              onClick={() => setValues(previous => previous.filter((_, n) => n !== index))}>Remove {label.toLowerCase()} {index + 1}</button>
          </div>)}
          <button type="button" disabled={values.length >= 20} onClick={() => setValues(previous => [...previous, ''])}>Add {label.toLowerCase()}</button>
        </fieldset>)}
      <p>Saving a correction removes the previous sharing selections.</p>
      <div className="st-actions">
        <button className="st-primary" disabled={disabled || !valid}>Save correction</button>
        <button type="button" disabled={disabled} onClick={() => {
          setKeyPoints(version.keyPoints);
          setNextSteps(version.nextSteps);
          setEditing(false);
        }}>Discard edits</button>
      </div>
    </form>}
  </div>;
}
