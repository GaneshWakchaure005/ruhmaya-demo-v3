import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Link } from '../ruhmaya/navigation.js';
import { paths } from '../ruhmaya/routes.js';
import { onThreadAssignmentChange } from '../ruhmaya/thread-events.js';
import { sessionRequest, useSessionTask } from './api.js';
import type { RequestFailure, SessionRequest } from './api.js';
import { displayTime, Failure } from './display.js';
import './session-tools.css';

type Thread = { threadId: string; instructorId: string; clientId: string };
type Message = { messageId: string; text: string; createdAt: number; senderKind: 'client' | 'staff'; senderId: string; status: 'accepted' };
type MessagePage = { items: Message[]; nextCursor: string | null };
type Outgoing = { requestId: string; text: string };
export type PrivateThreadProps = {
  audience: 'client' | 'owner'; clientId: string; threadId: string; identityKey: string; request?: SessionRequest;
};

function combine(...pages: Message[][]) {
  return [...new Map(pages.flat().map(message => [message.messageId, message])).values()].sort(
    (a, b) => a.createdAt - b.createdAt || a.messageId.localeCompare(b.messageId)
  );
}

export function PrivateThread(props: PrivateThreadProps) {
  return <ThreadContent key={JSON.stringify([props.audience, props.identityKey, props.clientId, props.threadId])} {...props}/>;
}

function ThreadContent({ audience, clientId, threadId, request = sessionRequest }: PrivateThreadProps) {
  const base = `/api/${audience}/clients/${encodeURIComponent(clientId)}/chat` as const;
  const task = useSessionTask();
  const threadRef = useRef<Thread | null>(null);
  const [thread, setThread] = useState<Thread | null>(null);
  const [currentThreadId, setCurrentThreadId] = useState<string>();
  const [assignmentRevision, setAssignmentRevision] = useState(0);
  const [messages, setMessages] = useState<Message[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loadedOlder, setLoadedOlder] = useState(false);
  const [draft, setDraft] = useState('');
  const [outgoing, setOutgoing] = useState<Outgoing>();
  const [error, setError] = useState<RequestFailure>();
  const [status, setStatus] = useState('Opening conversation…');
  const list = useRef<HTMLOListElement>(null);
  const scroll = useRef<{ height: number; top: number } | null>(null);

  function clearThread() {
    threadRef.current = null;
    setThread(null);
    setMessages([]);
    setCursor(null);
    setLoadedOlder(false);
    setDraft('');
    setOutgoing(undefined);
    scroll.current = null;
  }

  function path(current: Thread, before?: string): `/api/${string}` {
    const query = before ? '?' + new URLSearchParams({ before }) : '';
    return `${base}/${encodeURIComponent(current.threadId)}/messages${query}`;
  }

  async function resolve(signal: AbortSignal) {
    const current = await request<Thread>(base, { signal });
    if (signal.aborted) return;
    if (current.threadId !== threadId) {
      clearThread();
      setCurrentThreadId(current.threadId);
      setStatus('');
      setError(undefined);
      return;
    }
    setCurrentThreadId(undefined);
    const previous = threadRef.current;
    if (previous?.threadId !== current.threadId || previous?.instructorId !== current.instructorId) clearThread();
    threadRef.current = current;
    setThread(current);
    return current;
  }

  async function refresh(signal: AbortSignal) {
    // Replace a disjoint latest page so its cursor can recover the intervening history.
    const previous = threadRef.current;
    const current = await resolve(signal);
    if (!current) return;
    const page = await request<MessagePage>(path(current), { signal });
    if (signal.aborted) return;
    const sameThread = previous?.threadId === current.threadId && previous.instructorId === current.instructorId;
    const last = messages.at(-1);
    const gap = last && page.nextCursor && !page.items.some(item => item.messageId === last.messageId)
      && (page.items[0]?.createdAt ?? 0) >= last.createdAt;
    if (sameThread && !gap) {
      setMessages(existing => combine(existing, page.items));
      if (!loadedOlder) setCursor(page.nextCursor);
    } else {
      setMessages(page.items);
      setCursor(page.nextCursor);
      setLoadedOlder(false);
    }
    return current;
  }

  function failed(failure: RequestFailure) {
    if ([401, 403, 404].includes(failure.status ?? 0)) {
      clearThread();
      setCurrentThreadId(undefined);
    }
    setStatus('');
    setError(failure);
  }

  async function recover(failure: RequestFailure, signal: AbortSignal) {
    if (signal.aborted) return;
    failed(failure);
    if (failure.status === 403 || failure.status === 404) {
      // An assignment may have changed between thread lookup and the message request.
      try { await refresh(signal); } catch (error) {
        if (!signal.aborted) failed(error as RequestFailure);
      }
    }
  }

  function reload() {
    void task.run(async signal => {
      setError(undefined);
      setStatus('Refreshing conversation…');
      try {
        const current = await refresh(signal);
        if (current && !signal.aborted) setStatus('Conversation refreshed.');
      } catch (error) {
        await recover(error as RequestFailure, signal);
      }
    }, failed);
  }

  useEffect(() => onThreadAssignmentChange(clientId, () => {
    setAssignmentRevision(previous => previous + 1);
  }), [clientId]);

  useEffect(() => {
    task.cancel();
    reload();
  }, [base, request, assignmentRevision]);

  useLayoutEffect(() => {
    if (scroll.current && list.current) {
      list.current.scrollTop = scroll.current.top + list.current.scrollHeight - scroll.current.height;
      scroll.current = null;
    }
  }, [messages]);

  function loadOlder() {
    if (!thread || !cursor) return;
    void task.run(async signal => {
      setStatus('Loading earlier messages…');
      setError(undefined);
      try {
        const page = await request<MessagePage>(path(thread, cursor), { signal });
        if (signal.aborted) return;
        if (list.current) scroll.current = { height: list.current.scrollHeight, top: list.current.scrollTop };
        setMessages(existing => combine(page.items, existing));
        setCursor(page.nextCursor);
        setLoadedOlder(true);
        setStatus('Earlier messages loaded.');
      } catch (error) {
        await recover(error as RequestFailure, signal);
      }
    }, failed);
  }

  function send() {
    if (!thread || (!draft.trim() && !outgoing)) return;
    void task.run(async signal => {
      const message = outgoing ?? { requestId: crypto.randomUUID(), text: draft.trim() };
      setOutgoing(message);
      setError(undefined);
      setStatus('Sending message…');
      try {
        const latest = await resolve(signal);
        if (!latest || signal.aborted) return;
        if (latest.instructorId !== thread.instructorId) {
          await refresh(signal);
          if (!signal.aborted) setStatus('The instructor changed. Compose a new message for this conversation.');
          return;
        }
        const accepted = await request<Message>(path(latest), { method: 'POST', body: message, signal });
        if (signal.aborted) return;
        setMessages(previous => combine(previous, [accepted]));
        setDraft('');
        setOutgoing(undefined);
        setStatus('Message accepted.');
      } catch (error) {
        await recover(error as RequestFailure, signal);
        return;
      }
      try {
        await refresh(signal);
      } catch (error) {
        if (signal.aborted) return;
        if ([401, 403, 404].includes((error as RequestFailure).status ?? 0)) await recover(error as RequestFailure, signal);
        else setError(error as RequestFailure);
      }
    }, failed);
  }

  return <section className="st-ui st-panel" aria-label="Private conversation">
    <h2>Private conversation</h2>
    <p>Messages between the client and their assigned instructor.</p>
    <div className="st-actions">
      <button type="button" disabled={task.pending} onClick={reload}>Refresh conversation</button>
      {cursor && <button type="button" disabled={task.pending} onClick={loadOlder}>Load earlier messages</button>}
    </div>
    {status && <p role="status">{status}</p>}
    {currentThreadId && <div className="st-answer">
      <p role="status">This conversation has closed following an instructor assignment change.</p>
      <Link href={paths.thread(clientId, currentThreadId, audience)}>Open current conversation</Link>
    </div>}
    {error && outgoing && <p role="alert">Message not acknowledged. Retry to send the original message.</p>}
    <Failure error={error}/>
    {thread && <>
      {messages.length ? <ol className="st-messages" aria-label="Conversation messages" tabIndex={0} ref={list}>
        {messages.map(message => <li key={message.messageId}>
          <header><strong>{message.senderKind === 'client' ? 'Client' : 'Instructor'}</strong>
            <time dateTime={new Date(message.createdAt).toISOString()}>{displayTime(message.createdAt)}</time>
          </header>
          <p>{message.text}</p>
        </li>)}
      </ol> : !task.pending && <p>No messages yet.</p>}
      <form className="st-stack" onSubmit={event => { event.preventDefault(); send(); }}>
        <label className="st-field">Message
          <textarea rows={3} maxLength={5000} value={draft} readOnly={!!outgoing || task.pending}
            onChange={event => setDraft(event.target.value)}/>
        </label>
        <div className="st-actions">
          <button className="st-primary" disabled={task.pending || !draft.trim()}>{outgoing ? 'Retry message' : 'Send message'}</button>
          {outgoing && <button type="button" disabled={task.pending} onClick={() => {
            setOutgoing(undefined);
            setDraft('');
            setError(undefined);
          }}>Discard draft</button>}
        </div>
      </form>
    </>}
  </section>;
}
