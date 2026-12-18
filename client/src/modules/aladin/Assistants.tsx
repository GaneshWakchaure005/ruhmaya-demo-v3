import { useState } from 'react';
import { localURL } from '../ruhmaya/navigation.js';
import { sessionRequest, useSessionTask } from './api.js';
import type { RequestFailure, SessionRequest } from './api.js';
import { AppointmentList, Failure, Inference } from './display.js';
import type { Appointment } from './display.js';
import './session-tools.css';

type VisitorReply = {
  status: 'answer' | 'enquiry'; answer?: string; destination?: string; inferenceId?: string;
  offering?: { id: string; name: string; description: string | null; amountMinor: number; currency: string };
};

function visitorDestination(destination?: string) {
  const url = destination && localURL(destination);
  if (url && !url.pathname.startsWith('//')) return url.pathname + url.search + url.hash;
}

export function VisitorAssistant({ request = sessionRequest }: { request?: SessionRequest }) {
  const task = useSessionTask();
  const [question, setQuestion] = useState('');
  const [reply, setReply] = useState<VisitorReply>();
  const [error, setError] = useState<RequestFailure>();
  const destination = visitorDestination(reply?.destination);

  return <section className="st-ui st-panel" aria-label="Visitor assistant">
    <h2>Visitor assistant</h2>
    <p>Ask about RUHMAYA services and booking.</p>
    <form className="st-stack" onSubmit={event => {
      event.preventDefault();
      if (!question.trim()) return;
      void task.run(async signal => {
        setReply(undefined);
        setError(undefined);
        const result = await request<VisitorReply>('/api/public/aladin/visitor', { method: 'POST', body: { question: question.trim() }, signal });
        if (!signal.aborted) setReply(result);
      }, setError);
    }}>
      <label className="st-field">Your question
        <textarea rows={3} value={question} maxLength={500} required onChange={event => setQuestion(event.target.value)}/>
      </label>
      <button className="st-primary" disabled={task.pending || !question.trim()}>Ask assistant</button>
    </form>
    {task.pending && <p role="status">Looking up your answer…</p>}
    <Failure error={error}/>
    {reply && <div className="st-answer">
      <div role="status">{reply.status === 'enquiry' ? <p>RUHMAYA can help with this through an enquiry.</p> : <p>{reply.answer}</p>}</div>
      {reply.offering && <div className="st-stack">
        <strong>{reply.offering.name}</strong>
        {reply.offering.description !== reply.answer && reply.offering.description && <p>{reply.offering.description}</p>}
        <p>{new Intl.NumberFormat(undefined, { style: 'currency', currency: reply.offering.currency }).format(reply.offering.amountMinor / 100)}</p>
      </div>}
      {destination && <a href={destination}>{reply.status === 'enquiry' ? 'Make an enquiry' : 'View offering or booking'}</a>}
      <Inference id={reply.inferenceId}/>
    </div>}
  </section>;
}

export type ClientAssistantProps = {
  identityKey: string; sessionId?: string; request?: SessionRequest;
};

const topics = {
  appointments: 'Appointments', programme: 'Programme', next_steps: 'Next steps'
};
type Topic = keyof typeof topics;
type ClientPage = { appointments: Appointment[]; nextCursor?: string; inferenceId?: string };

export function ClientAssistant(props: ClientAssistantProps) {
  return <ClientAssistantContent key={JSON.stringify([props.identityKey, props.sessionId])} {...props}/>;
}

function ClientAssistantContent({ sessionId, request = sessionRequest }: ClientAssistantProps) {
  const task = useSessionTask();
  const [topic, setTopic] = useState<Topic>();
  const [page, setPage] = useState<ClientPage>();
  const [references, setReferences] = useState<string[]>([]);
  const [error, setError] = useState<RequestFailure>();

  function ask(next: Topic, after?: string) {
    void task.run(async signal => {
      setError(undefined);
      if (!after) {
        setTopic(next);
        setPage(undefined);
        setReferences([]);
      }
      const result = await request<ClientPage>('/api/client/aladin/client', {
        method: 'POST', body: { topic: next, sessionId, after }, signal
      });
      if (signal.aborted) return;
      setPage(previous => ({
        ...result, appointments: after && previous
          ? [...new Map([...previous.appointments, ...result.appointments].map(item => [item.sessionId, item])).values()]
          : result.appointments
      }));
      const reference = result.inferenceId;
      if (reference) setReferences(previous => [...new Set([...previous, reference])]);
    }, failure => {
      if (failure.status === 401 || failure.status === 403) {
        setPage(undefined);
        setReferences([]);
      }
      setError(failure);
    });
  }

  return <section className="st-ui st-panel" aria-label="Client assistant">
    <h2>Client assistant</h2>
    <p>Look up appointment information and shared next steps.</p>
    <div className="st-actions">{(Object.keys(topics) as Topic[]).map(item =>
      <button key={item} type="button" aria-pressed={topic === item} disabled={task.pending} onClick={() => ask(item)}>{topics[item]}</button>)}</div>
    {task.pending && <p role="status">Looking up {topic ? topics[topic].toLowerCase() : 'your appointments'}…</p>}
    <Failure error={error}/>
    {page && <>
      <p role="status">{page.appointments.length
        ? `${page.appointments.length} appointment${page.appointments.length === 1 ? '' : 's'} shown.`
        : topic === 'next_steps' ? 'There are no shared next steps.' : 'There are no appointments for this topic.'}</p>
      <AppointmentList appointments={page.appointments} showSteps={topic === 'next_steps'}/>
      {page.nextCursor && topic && <button type="button" disabled={task.pending} onClick={() => ask(topic, page.nextCursor)}>Load more appointments</button>}
      {references.map(reference => <Inference key={reference} id={reference}/>)}
    </>}
  </section>;
}
