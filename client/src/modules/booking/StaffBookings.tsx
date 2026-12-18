import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowRight, RefreshCw } from 'lucide-react';
import { ApiError, api as defaultRequest } from '../ruhmaya/api.js';
import { Action } from '../ruhmaya/ui.js';
import type { ApiRequest, BookingIntegration, BookingPage, StaffPurchase } from './contracts.js';
import { AppointmentRecording } from './AppointmentRecording.js';
import { SessionChange } from './SessionChange.js';
import { recheckSlots, serviceAvailabilityPath, SlotPicker } from './SlotPicker.js';
import type { SelectedSlot } from './SlotPicker.js';
import {
  bookingPaths, encoded, errorMessage, invalidateBookingReads, localTime, money, sessionAnchor, staffApi,
  stateLabel, useBookingRefresh, useCommand, useRead,
} from './support.js';
import { Banner, MeetLink, PageHeading, ReadFeedback, Status, TimeRange } from './ui.js';

const bookingFilters = [
  { status: 'all', label: 'All bookings' },
  { status: 'to_verify', label: 'To verify' },
  { status: 'needs_resolution', label: 'Needs resolution' },
] as const;
type BookingFilter = typeof bookingFilters[number]['status'];

async function visiblePage(request: ApiRequest, signal: AbortSignal, status: BookingFilter, cursor?: string): Promise<BookingPage> {
  const traversed = new Set<string>();
  for (;;) {
    const query = new URLSearchParams({ status });
    if (cursor) query.set('after', cursor);
    const page = await request<BookingPage>(`${staffApi}/purchases?${query}`, { signal });
    if (!page.next || page.items.length) return page;
    if (traversed.has(page.next)) throw new ApiError(502, 'INVALID_RESPONSE', 'The server returned an invalid booking cursor.');
    traversed.add(page.next);
    cursor = page.next;
  }
}

export function StaffBookings({ purchaseId, integration = {} }: { purchaseId?: string; integration?: BookingIntegration }) {
  const request = integration.request ?? defaultRequest;
  return purchaseId ? <BookingDetail key={purchaseId} purchaseId={purchaseId} integration={integration} request={request}/> :
    <BookingList request={request} owner={integration.staff?.role === 'owner'}/>;
}

function BookingList({ request, owner }: { request: ApiRequest; owner: boolean }) {
  const [status, setStatus] = useState<BookingFilter>('all');
  const load = useCallback((signal: AbortSignal) => visiblePage(request, signal, status), [request, status]);
  const read = useRead(load);
  const [pages, setPages] = useState<BookingPage[]>([]);
  const [error, setError] = useState<unknown>();
  const command = useCommand();
  const version = useRef(0);
  const refresh = useCallback(() => {
    version.current++;
    setPages([]);
    setError(undefined);
    read.refresh();
  }, [read.refresh]);
  useBookingRefresh(refresh);
  const page = pages.at(-1) ?? read.data;
  const items = [...new Map([...(read.data?.items ?? []), ...pages.flatMap(item => item.items)].map(item => [item.purchaseId, item])).values()];
  return <>
    <PageHeading title="Bookings" action={<Action tone="secondary" disabled={read.loading || command.busy} onClick={refresh}>
      <RefreshCw size={16} aria-hidden="true"/> Refresh bookings
    </Action>}>Review appointments and payment status.</PageHeading>
    {owner && <div className="booking-actions" role="group" aria-label="Booking status">
      {bookingFilters.map(filter => <Action key={filter.status} type="button" tone="secondary"
        aria-pressed={status === filter.status} onClick={() => {
          if (status === filter.status) return;
          setStatus(filter.status);
          refresh();
        }}>{filter.label}</Action>)}
    </div>}
    <ReadFeedback loading={read.loading} error={read.error ? errorMessage(read.error) : undefined} retry={refresh} label="bookings"/>
    {!read.error && !read.loading && <section className="booking-panel booking-stack" aria-label="Booking list">
      {!items.length && <p>No bookings are available to this account.</p>}
      {items.map(item => <article className="booking-list-row" key={item.purchaseId}>
        <div><h2>{item.service.name}</h2><small>{item.sessions.length} {item.sessions.length === 1 ? 'session' : 'sessions'}{item.sessions[0]?.instructorId ? ` · ${item.sessions[0].instructorId}` : ''}</small></div>
        <div>{item.sessions[0] && <TimeRange {...item.sessions[0]}/>}</div>
        <div className="booking-actions">
          <Status value={item.payment.status}/>
          {!!item.attention.length && <Status value="staff_attention"/>}
          {item.sessions[0] && <Status value={item.sessions[0].status}/>}
          {item.sessions[0]?.status === 'confirmed' && item.sessions[0].meetStatus !== 'not_requested' && <Status value={item.sessions[0].meetStatus}/>}
        </div>
        <a className="rm-action rm-action--secondary" href={bookingPaths.staff(item.purchaseId)} aria-label={'Open booking ' + item.purchaseId}>View <ArrowRight size={16}/></a>
      </article>)}
      <Banner error={error ? errorMessage(error) : undefined}/>
      {page?.next && <div><Action tone="secondary" disabled={command.busy} onClick={() => {
        setError(undefined);
        const started = version.current;
        void command.run(async signal => {
          const next = await visiblePage(request, signal, status, page.next);
          if (!signal.aborted && version.current === started) setPages(previous => [...previous, next]);
        }, failure => {
          if (version.current !== started) return;
          if (failure instanceof ApiError && [401, 403].includes(failure.status)) refresh();
          else setError(failure);
        });
      }}>{command.busy ? 'Loading bookings…' : 'Load more bookings'}</Action></div>}
    </section>}
  </>;
}

function BookingDetail({ purchaseId, integration, request }: {
  purchaseId: string; integration: BookingIntegration; request: ApiRequest;
}) {
  const path = `${staffApi}/purchases/${encoded(purchaseId)}` as const;
  const load = useCallback((signal: AbortSignal) => request<StaffPurchase>(path, { signal }), [request, path]);
  const read = useRead(load);
  useBookingRefresh(read.refresh, purchaseId);
  const purchase = read.data;
  const owner = integration.staff?.role === 'owner';
  const [actionError, setActionError] = useState<unknown>();
  const [notice, setNotice] = useState('');
  const [resolve, setResolve] = useState(false);
  const [replacements, setReplacements] = useState<SelectedSlot[]>([]);
  const [slotRefresh, setSlotRefresh] = useState(0);
  const command = useCommand();
  const refresh = () => invalidateBookingReads(purchaseId);
  const canResolve = purchase?.payment.some(payment => payment.attemptId === purchase.paidAttemptId &&
    payment.status === 'successful' && payment.refundedMinor === 0) &&
    purchase.sessions.every(session => session.eventStatus === 'not_requested' &&
      ['confirmation_pending', 'unavailable', 'expired', 'cancelled', 'awaiting_payment'].includes(session.status)) &&
    !purchase.attention.some(reason => ['multiple_payments', 'provider_mismatch'].includes(reason));
  const zone = purchase?.sessions[0]?.zone ?? 'UTC';

  function act(endpoint: `/api/${string}`, message: string, body?: { starts: string[] } | { decision: 'approve' | 'reject'; reason?: string }) {
    setActionError(undefined);
    setNotice('');
    void command.run(async signal => {
      try {
        await request<void>(endpoint, { method: 'POST', body, signal });
      } catch (error) {
        if (body && 'starts' in body && error instanceof ApiError && ['slot_unavailable', 'schedule_changed'].includes(error.code) && purchase) {
          const valid = await recheckSlots(request, purchase.service.id, replacements, signal);
          if (!signal.aborted) {
            setReplacements(valid);
            setSlotRefresh(value => value + 1);
          }
        }
        throw error;
      }
      if (signal.aborted) return;
      if (body && 'starts' in body) { setResolve(false); setReplacements([]); }
      setNotice(message);
      refresh();
    }, failure => {
      setActionError(failure);
      if (failure instanceof ApiError && [401, 403, 409].includes(failure.status)) refresh();
    });
  }

  return <>
    <a href={bookingPaths.staff()} className="booking-link">← All bookings</a>
    <PageHeading title={purchase?.service.name ?? 'Booking details'} action={<Action tone="secondary" disabled={read.loading} onClick={read.refresh}>
      <RefreshCw size={16} aria-hidden="true"/> Refresh status
    </Action>}>{purchaseId}</PageHeading>
    <ReadFeedback loading={!purchase && read.loading} error={read.error ? errorMessage(read.error) : undefined} retry={read.refresh} label="booking details"/>
    {purchase && <>
      <div role="status">{notice && <Banner notice={notice}/>}</div>
      <Banner error={actionError ? errorMessage(actionError) : undefined}/>
      <div className="booking-two-column booking-result">
        <section className="booking-stack">
          <h2>Appointments</h2>
          {purchase.clientId && integration.historyPath && <div>
            <a className="rm-action rm-action--secondary" href={integration.historyPath(purchase.clientId)}>Client history</a>
          </div>}
          {purchase.sessions.map((session, index) => <StaffSession key={session.sessionId + ':' + session.revision} session={session}
            number={index + 1} integration={integration} purchase={purchase} request={request} onChanged={refresh} busy={command.busy}
            onRetry={() => act(`${staffApi}/sessions/${encoded(session.sessionId)}/calendar/retry`, 'Calendar retry requested. Check the session status for the outcome.')}/>)}
          {owner && canResolve && <section className="booking-panel booking-stack">
            <h3>Resolve appointment availability</h3>
            {!resolve ? <div><Action tone="secondary" onClick={() => setResolve(true)}>Choose replacement times</Action></div> :
              <form className="booking-stack" onSubmit={event => {
                event.preventDefault();
                if (replacements.length === purchase.sessions.length) {
                  act(`${path}/resolve`, 'Resolution submitted. Check each appointment for its updated status.', { starts: replacements.map(slot => slot.start) });
                }
              }}>
                <p>Choose a replacement time for each session. The original session IDs will be kept.</p>
                <SlotPicker request={request} availabilityPath={serviceAvailabilityPath(purchase.service.id)}
                  selected={replacements} select={setReplacements}
                  count={purchase.sessions.length} refresh={slotRefresh} disabled={command.busy}/>
                {replacements.map(slot => <div key={slot.start} className="booking-row">
                  <TimeRange {...slot}/>
                  <Action tone="secondary" type="button" disabled={command.busy} onClick={() => setReplacements(replacements.filter(item => item.start !== slot.start))}>Remove</Action>
                </div>)}
                <div className="booking-actions">
                  <Action type="submit" disabled={command.busy || replacements.length !== purchase.sessions.length}>Confirm replacement times</Action>
                  <Action tone="secondary" type="button" disabled={command.busy} onClick={() => { setResolve(false); setReplacements([]); }}>Back</Action>
                </div>
              </form>}
          </section>}
        </section>
        <aside className="booking-panel booking-summary booking-stack">
          <h2>Payment attempts</h2>

          {!!purchase.attention.length && <div className="booking-attention"><h3>Staff attention</h3>
            <ul>{purchase.attention.map(reason => <li key={reason}>{stateLabel(reason)}</li>)}</ul></div>}
          {!purchase.payment.length && <p>No payment attempts yet.</p>}
          {purchase.payment.map((payment, index) => <details key={payment.attemptId} className="booking-disclosure">
            <summary><span>Attempt {index + 1} · {money(payment.amountMinor, payment.currency)}</span><Status value={payment.status}/></summary>
            <div className="booking-stack booking-disclosure-body">
              <small className="break">{payment.attemptId}</small>
              {payment.providerAttemptId && <small className="break">Provider reference · {payment.providerAttemptId}</small>}
              {purchase.paidAttemptId === payment.attemptId && <small>Verified payment for this purchase</small>}
              <small>Updated · {localTime(payment.updatedAt, zone)} ({zone})</small>
              {payment.refundedMinor > 0 && <p>Refunded · {money(payment.refundedMinor, payment.currency)}</p>}
              {payment.verificationIssue && <p>{stateLabel(payment.verificationIssue)}</p>}
              {owner && payment.receipt && <ReceiptReview payment={payment} busy={command.busy}
                path={`${path}/attempts/${encoded(payment.attemptId)}`}
                review={(decision, reason) => act(`${path}/attempts/${encoded(payment.attemptId)}/review`,
                  decision === 'approve' ? 'Payment approved. Checking appointment availability.' : 'Payment proof rejected.',
                  { decision, reason })}/>}
              {owner && payment.method !== 'manual_upi' && payment.providerAttemptId && <div><Action tone="secondary" disabled={command.busy} onClick={() => act(
                `${path}/payments/${encoded(payment.attemptId)}/reconcile`, 'Payment verification requested. Review the returned payment status.',
              )}>Reconcile payment</Action></div>}
            </div>
          </details>)}
        </aside>
      </div>
    </>}
  </>;
}

function ReceiptReview({ payment, busy, path, review }: {
  payment: StaffPurchase['payment'][number]; busy: boolean; path: string;
  review: (decision: 'approve' | 'reject', reason?: string) => void;
}) {
  const [reason, setReason] = useState('');
  const [verified, setVerified] = useState(false);
  return <div className="booking-stack">
    {payment.reference && <strong>{payment.reference}</strong>}
    <a className="rm-action rm-action--secondary" href={path + '/receipt'} target="_blank" rel="noreferrer">View payment proof</a>
    {!!payment.receipt?.duplicateOf?.length && <Banner error="This screenshot was used for another booking. Check the transaction carefully."/>}
    {payment.status === 'pending' && <>
      <label><input type="checkbox" checked={verified} disabled={busy}
        onChange={event => setVerified(event.target.checked)}/> I verified this payment against the account statement.</label>
      <Action disabled={busy || !verified} onClick={() => review('approve')}>Approve payment</Action>
      <details>
        <summary>Reject proof</summary>
        <div className="booking-stack">
          <label>Reason shown to the client
            <textarea maxLength={300} value={reason} disabled={busy} onChange={event => setReason(event.target.value)}/>
          </label>
          <Action tone="secondary" disabled={busy || !reason.trim()} onClick={() => review('reject', reason.trim())}>Reject proof</Action>
        </div>
      </details>
    </>}
  </div>;
}

function StaffSession({ session, number, integration, purchase, request, onChanged, onRetry, busy }: {
  session: StaffPurchase['sessions'][number]; number: number; integration: BookingIntegration; purchase: StaffPurchase;
  request: ApiRequest; onChanged: () => void; onRetry: () => void; busy: boolean;
}) {
  const anchor = sessionAnchor(session.sessionId);
  const entry = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    if (window.location.hash.slice(1) === anchor && entry.current) {
      entry.current.open = true;
      entry.current.scrollIntoView();
    }
  }, [anchor]);
  const intakeId = session.links?.intake?._id;
  const calendar = session.calendar;
  const instructorMeet = integration.staff?.role === 'instructor' && !!purchase.clientId &&
    session.status === 'confirmed' && session.meetStatus === 'ready' && !!calendar.joinUrl;
  const canRetry = integration.staff?.role === 'owner' && ['confirmed', 'cancelled'].includes(session.status) &&
    session.eventStatus !== 'not_requested' && (session.eventStatus === 'failed' || session.meetStatus === 'failed' ||
      session.eventStatus === 'pending' || session.meetStatus === 'pending');
  const calendarProblem = session.eventStatus === 'failed' || session.meetStatus === 'failed';
  return <article className="booking-panel booking-stack" id={anchor}>
    <div className="booking-row">
      <div><h3>Session {number}</h3>{session.instructorId && <small>Instructor · {session.instructorId}</small>}</div>
      <div className="booking-actions">
        <Status value={session.status}/>
        {session.status === 'confirmed' && session.meetStatus !== 'not_requested' && <Status value={session.meetStatus}/>}
      </div>
    </div>
    <TimeRange {...session}/>
    <SessionChange session={session} sessionCount={purchase.sessions.length} api={staffApi}
      request={request} onChanged={onChanged} disabled={busy}/>
    {session.status === 'confirmed' && !instructorMeet && calendar.joinUrl && <div className="booking-actions">
      <MeetLink url={calendar.joinUrl}/>
    </div>}
    {calendarProblem && <div className="booking-actions">
      <Banner error={calendar.failure ? stateLabel(calendar.failure) : 'Calendar or Google Meet synchronization needs attention.'}/>
      {canRetry && <Action tone="secondary" disabled={busy} onClick={onRetry}>Retry Calendar / Meet</Action>}
    </div>}
    {instructorMeet && <>
      <div className="booking-actions"><MeetLink url={calendar.joinUrl}/></div>
      <AppointmentRecording sessionId={session.sessionId} role="instructor" request={request}/>
    </>}
    <details className="booking-disclosure" ref={entry}>
      <summary>Meeting, email and records</summary>
      <div className="booking-stack booking-disclosure-body">
        <dl className="booking-facts">
          <div><dt>Calendar event</dt><dd><Status value={session.eventStatus}/></dd></div>
          <div><dt>Google Meet</dt><dd><Status value={session.meetStatus}/></dd></div>
          {calendar.eventId && <div>
            <dt>{session.eventStatus === 'ready' ? 'Calendar event ID' : 'Local event reference'}</dt><dd>{calendar.eventId}</dd>
          </div>}
          {calendar.failure && <div><dt>Calendar failure</dt><dd>{stateLabel(calendar.failure)}</dd></div>}
          {calendar.nextCheck !== undefined && <div><dt>Next Calendar check</dt><dd>{localTime(calendar.nextCheck, session.zone)} ({session.zone})</dd></div>}
        </dl>
        <div className="booking-actions">
          {canRetry && !calendarProblem && <Action tone="secondary" disabled={busy} onClick={onRetry}>Retry Calendar / Meet</Action>}
          {intakeId && (integration.intakePath ? <a className="rm-action rm-action--secondary" href={integration.intakePath(intakeId)}>Linked intake</a> :
            purchase.clientId && integration.historyPath && <a className="rm-action rm-action--secondary" href={integration.historyPath(purchase.clientId)}>Linked intake in client history</a>)}
          {integration.sessionToolsPath && <a className="rm-action rm-action--secondary" href={integration.sessionToolsPath(session.sessionId)}>Session tools</a>}
        </div>
        {session.email && <div className="booking-stack booking-compact">
          <h3>Email activity</h3>
          {!session.email.length && <p>No email activity recorded.</p>}
          {[...session.email].sort((a, b) => b.dueAt - a.dueAt).map(record => <details key={record.id} className="booking-disclosure">
            <summary><span>{stateLabel(record.booking?.kind ?? 'email')}</span><Status value={record.status}/></summary>
            <div className="booking-stack booking-disclosure-body">
              <p>Scheduled · {localTime(record.dueAt, session.zone)} ({session.zone})</p>
              {record.booking && <p>Session revision {record.booking.revision}{record.booking.revision < session.revision && ' · Previous appointment details'}</p>}
              {record.failure && <p>{stateLabel(record.failure)}</p>}
              {!record.attempts.length && <small>No delivery attempts recorded.</small>}
              {record.attempts.map((attempt, index) => <p key={index}>
                {localTime(attempt.startedAt, session.zone)} · {stateLabel(attempt.status)}
                {attempt.endedAt !== undefined && ' · Ended ' + localTime(attempt.endedAt, session.zone)}
                {attempt.failure && ' · ' + stateLabel(attempt.failure)}
              </p>)}
            </div>
          </details>)}
        </div>}
      </div>
    </details>
  </article>;
}
