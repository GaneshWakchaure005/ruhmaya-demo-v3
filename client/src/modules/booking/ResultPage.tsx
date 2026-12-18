import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowRight, RefreshCw } from 'lucide-react';
import { ApiError, api as defaultRequest } from '../ruhmaya/api.js';
import { Action } from '../ruhmaya/ui.js';
import type { ApiRequest, Amount, Appointment, BookingIntegration, ManualPaymentAttempt, NextAction, PurchaseResult } from './contracts.js';
import { AppointmentRecording } from './AppointmentRecording.js';
import { SessionChange } from './SessionChange.js';
import {
  bookingPaths, clientApi, encoded, errorMessage, invalidateBookingReads, localTime, money, safeHttps,
  sessionAnchor, useBookingRefresh, useCommand, useRead,
} from './support.js';
import { Banner, BookingSurface, MeetLink, PageHeading, ReadFeedback, Status, TimeRange } from './ui.js';

const checkoutActions: Partial<Record<NextAction, string>> = {
  checkout: 'Open secure checkout', resume_checkout: 'Resume checkout', retry_payment: 'Retry payment',
};
const pollLimit = 12;

function awaitingUpdates(purchase: PurchaseResult) {
  if (purchase.nextAction === 'awaiting_verification' || purchase.nextAction === 'wait_for_confirmation' || purchase.nextAction === 'wait_for_payment' ||
    (purchase.nextAction === 'resume_checkout' && purchase.payment.status === 'pending')) return true;
  return purchase.sessions.some(session => session.eventStatus === 'pending' || session.meetStatus === 'pending' ||
    [session.email?.appointmentNotice, session.email?.joiningInstructions].some(status => status === 'queued' || status === 'sending'));
}

export function ResultPage({ purchaseId, integration = {} }: { purchaseId: string; integration?: BookingIntegration }) {
  const identity = integration.client;
  const signIn = integration.clientSignIn?.(bookingPaths.result(purchaseId));
  if (identity?.state === 'loading') return <BookingSurface><p role="status">Checking your sign-in…</p></BookingSurface>;
  if (identity?.state === 'anonymous') return <BookingSurface><PageHeading title="Booking result"/>
    <SignIn signIn={signIn}/>
  </BookingSurface>;
  const scope = identity?.state === 'authenticated' ? identity.id : 'server';
  return <PurchaseResultView key={scope + ':' + purchaseId} purchaseId={purchaseId} integration={integration} signIn={signIn}/>;
}

function SignIn({ signIn }: { signIn?: string }) {
  return signIn ? <a className="rm-action rm-action--primary" href={signIn}>Sign in to continue</a> :
    <p>Sign in with your client account to view this purchase.</p>;
}

function PurchaseResultView({ purchaseId, integration, signIn }: {
  purchaseId: string; integration: BookingIntegration; signIn?: string;
}) {
  const request = integration.request ?? defaultRequest;
  const load = useCallback((signal: AbortSignal) => request<PurchaseResult>(
    `${clientApi}/purchases/${encoded(purchaseId)}`, { signal },
  ), [request, purchaseId]);
  const read = useRead(load);
  const result = read.data;
  const pending = !!result && awaitingUpdates(result);
  const polls = useRef(0);
  const refresh = useCallback(() => {
    polls.current = 0;
    read.refresh();
  }, [read.refresh]);
  useBookingRefresh(refresh, purchaseId);

  useEffect(() => {
    if (!pending || read.loading || read.error || polls.current >= pollLimit) return;
    const id = window.setTimeout(() => {
      polls.current++;
      read.refresh();
    }, 3000);
    return () => window.clearTimeout(id);
  }, [pending, read.loading, read.error, result, read.refresh]);

  const [actionNotice, setActionNotice] = useState('');
  const expired = result?.sessions.some(session => session.status === 'expired');
  const Intake = integration.Intake;
  const [submitted, setSubmitted] = useState(false);
  const paid = result?.payment.status === 'successful';
  const canStartManualPayment = result?.nextAction === 'checkout' || result?.nextAction === 'retry_payment' ||
    result?.nextAction === 'upload_receipt';
  const awaitingPayment = !paid && result?.sessions.some(session => session.status === 'awaiting_payment');
  const holdEnded = !!result?.holdUntil && Date.parse(result.holdUntil) <= Date.now();
  const zone = result?.sessions[0]?.zone;
  const needsResolution = paid && (expired || result.sessions.some(session => session.status === 'unavailable'));
  useEffect(() => {
    if (!result || !awaitingPayment) return;
    const now = Date.now();
    const deadlines = [result.holdUntil, result.expiresAt]
      .flatMap(value => value ? [Date.parse(value)] : [])
      .filter(deadline => deadline > now);
    if (deadlines.length === 0) return;
    const id = window.setTimeout(read.refresh, Math.min(Math.min(...deadlines) - now, 2_147_483_647));
    return () => window.clearTimeout(id);
  }, [result, awaitingPayment, read.refresh]);

  const changed = () => {
    setActionNotice('Appointment updated. The latest statuses are shown here.');
    invalidateBookingReads(purchaseId);
  };
  return <BookingSurface className="booking-appointment">
    <PageHeading title="Booking result" action={<Action tone="secondary" onClick={refresh} disabled={read.loading}>
      <RefreshCw size={16} aria-hidden="true"/> Refresh status
    </Action>}>{result?.service.name}</PageHeading>
    <ReadFeedback loading={!result && read.loading} error={read.error ? errorMessage(read.error) : undefined} retry={refresh} label="booking result"/>
    {read.error instanceof ApiError && read.error.status === 401 && <SignIn signIn={signIn}/>}
    {result && <div className="booking-two-column booking-result">
      <section className="booking-stack">
        {actionNotice && <Banner notice={actionNotice}/>}
        {needsResolution && <Banner error="Payment was verified, but an appointment could not be confirmed. Contact staff to resolve your booking."/>}
        {paid && submitted && <Banner notice="Intake received."/>}
        {paid && !submitted && result.nextAction === 'fill_onboarding_form' && Intake &&
          <section className="booking-panel booking-stack">
            <h2>Intake</h2>
            <Intake serviceId={result.service.id} onAccepted={() => {
              setSubmitted(true);
              refresh();
            }}/>
          </section>}
        <h2>Appointments</h2>
        {result.sessions.map((session, index) =>
          <ResultSession key={session.sessionId + ':' + session.start + ':' + session.status} session={session}
            index={index} result={result} request={request} onChanged={changed} onRefresh={refresh}/>)}
      </section>
      <aside className="booking-panel booking-summary booking-stack">
        <h2>Payment</h2>
        <div><Status value={result.payment.status}/></div>
        {!canStartManualPayment && <div className="booking-total">
          <span>Total</span><strong>{money(result.payment.amountMinor, result.payment.currency)}</strong>
        </div>}
        {zone && !paid && (awaitingPayment || expired) && <div className="booking-stack booking-compact">
          {result.holdUntil && <p>{holdEnded ? 'Slot hold ended' : 'Slot held until'}{' '}
            <time dateTime={result.holdUntil}>{localTime(result.holdUntil, zone)}</time> ({zone})
          </p>}
          <p>Checkout deadline{' '}<time dateTime={result.expiresAt}>{localTime(result.expiresAt, zone)}</time> ({zone})</p>
          {awaitingPayment && holdEnded && <p role="status">Your slot is no longer reserved.
            {canStartManualPayment && ' You can still submit payment proof before the checkout deadline.'}
          </p>}
        </div>}
        {result.payment.refundedMinor > 0 && <p>Refunded · <strong>{money(result.payment.refundedMinor, result.payment.currency)}</strong></p>}
        {result.nextAction === 'awaiting_verification' && <div role="status" className="booking-proof-notice">
          <strong>Payment proof received</strong>
          <p>We’ll check your payment and appointment availability before confirming. Please don’t pay again.</p>
        </div>}
        {result.nextAction === 'wait_for_payment' && <p>Waiting for the payment provider to verify the payment.</p>}
        {result.nextAction === 'wait_for_confirmation' && <p>Payment verified. Appointment confirmation is pending.</p>}
        {(needsResolution || result.nextAction === 'contact_staff') && <>
          {!needsResolution && <p>{expired && !paid ? 'This purchase has expired.' : 'Contact staff if you need help with this booking.'}</p>}
          {integration.enquiryPath && <a className={'rm-action rm-action--' + (needsResolution ? 'primary' : 'secondary')}
            href={integration.enquiryPath}>Contact RUHMAYA</a>}
          {expired && !paid && <a className="rm-action rm-action--secondary" href={bookingPaths.service(result.service.id)}>Choose another time</a>}
        </>}
        {!paid && result.nextAction === 'resume_checkout' && <Checkout purchase={result} request={request} refresh={refresh}/>}
        {!paid && canStartManualPayment && <PaymentOptions purchase={result} request={request} refresh={refresh}/>}
        {pending && polls.current >= pollLimit && <p className="booking-muted">Use Refresh status to check for further updates.</p>}
        <small>Booking reference<br/><span className="break">{result.purchaseId}</span></small>
      </aside>
    </div>}
  </BookingSurface>;
}

function PaymentOptions(props: Parameters<typeof Checkout>[0]) {
  const { request, purchase, refresh } = props;
  const path = `${clientApi}/purchases/${encoded(purchase.purchaseId)}` as const;
  const validation = useRead(useCallback(async (signal: AbortSignal) => {
    const attempt = await request<ManualPaymentAttempt>(`${path}/manual-payment`, { method: 'POST', body: {}, signal });
    if (attempt.demo && !(import.meta.env.DEV && ['localhost', '127.0.0.1', '[::1]'].includes(window.location.hostname))) {
      throw new ApiError(503, 'payments_unavailable', 'payments_unavailable');
    }
    if (!signal.aborted) refresh();
    return attempt;
  }, [request, path, refresh]));
  const [upload, setUpload] = useState(false);
  const [file, setFile] = useState<File>();
  const [error, setError] = useState('');
  const [sent, setSent] = useState(false);
  const [qrFailed, setQrFailed] = useState(false);
  const command = useCommand();
  const attempt = validation.data;
  if (validation.loading || validation.error || qrFailed || !attempt) {
    return <ReadFeedback loading={validation.loading} label="payment options"
      error={validation.error ? errorMessage(validation.error) : qrFailed ? 'Could not load payment options.' : undefined}
      retry={() => { setQrFailed(false); validation.refresh(); }}/>;
  }
  if (sent) return <p role="status">Screenshot received. Awaiting payment review.</p>;
  function submitProof(attemptId: string, proof: File) {
    setError('');
    void command.run(async signal => {
      await request(`${path}/attempts/${encoded(attemptId)}/receipt`, { method: 'POST', body: proof, signal });
      if (!signal.aborted) {
        setSent(true);
        refresh();
      }
    }, failure => {
      setError(failure instanceof ApiError && [413, 415, 422].includes(failure.status)
        ? 'Select a valid PNG, JPG or WebP screenshot up to 5 MB.' : errorMessage(failure));
      if (failure instanceof ApiError && failure.status === 409) refresh();
    });
  }
  return <>
    {purchase.payment.rejectionReason && <Banner error={purchase.payment.rejectionReason}/>}
    <p>Payment reference <strong>{attempt.reference}</strong></p>
    {!upload ? <>
      <figure className="booking-demo-qr">
        <strong>{attempt.demo ? 'Demo QR' : 'Scan to pay'} · {money(attempt.amountMinor, attempt.currency)}</strong>
        <img src={attempt.demo ? new URL('./demo-qr.svg', import.meta.url).href : attempt.qrUrl}
          width="196" height="196" alt={attempt.demo ? 'Demo QR code' : 'UPI payment QR code'} onError={() => setQrFailed(true)}/>
        <figcaption>{attempt.demo ? 'Preview only. This QR cannot accept payments.' :
          <>{attempt.payeeName}<br/>{attempt.upiId}</>}</figcaption>
      </figure>
      {!attempt.demo && <small>Add this reference in the UPI note.</small>}
      <Action onClick={() => setUpload(true)}>Done <ArrowRight size={17} aria-hidden="true"/></Action>
      <small>Next, upload your payment screenshot for review.</small>
    </> : <form className="booking-stack booking-proof" onSubmit={event => {
      event.preventDefault();
      if (file) submitProof(attempt.attemptId, file);
    }}>
      <div className="booking-total"><span>Total</span><strong>{money(attempt.amountMinor, attempt.currency)}</strong></div>
      <label>Upload payment screenshot
        <input autoFocus required type="file" accept="image/png,image/jpeg,image/webp" disabled={command.busy}
          onChange={event => {
            const selected = event.target.files?.[0];
            const invalid = selected && (!['image/png', 'image/jpeg', 'image/webp'].includes(selected.type) || selected.size > 5242880 || !selected.size);
            setError(invalid ? 'Choose a PNG, JPG or WebP image up to 5 MB.' : '');
            setFile(invalid ? undefined : selected);
          }}/>
      </label>
      <small>PNG, JPG or WebP · Up to 5 MB</small>
      <p>{attempt.demo ? 'Use a test screenshot only. ' : ''}Your appointment will be confirmed after payment review and an availability check.</p>
      <Banner error={error}/>
      <Action type="submit" disabled={!file || command.busy}>{command.busy ? 'Uploading…' : 'Submit for review'}</Action>
      <Action type="button" tone="secondary" disabled={command.busy} onClick={() => {
        setUpload(false); setFile(undefined); setError('');
      }}>Back to QR</Action>
    </form>}
  </>;
}

function Checkout({ purchase, request, refresh }: { purchase: PurchaseResult; request: ApiRequest; refresh: () => void }) {
  const [quote, setQuote] = useState<Amount>();
  const [error, setError] = useState<unknown>();
  const command = useCommand();
  const amount = quote ?? purchase.payment;
  return <>
    {quote && <p role="status">The total changed to <strong>{money(quote.amountMinor, quote.currency)}</strong>. Accept the new total to continue.</p>}
    <Banner error={error ? errorMessage(error) : undefined}/>
    <Action disabled={command.busy} onClick={() => {
      setError(undefined);
      void command.run(async signal => {
        const checkout = await request<{ url?: string }>(`${clientApi}/purchases/${encoded(purchase.purchaseId)}/checkout`, {
          method: 'POST', signal, body: { amountMinor: amount.amountMinor, currency: amount.currency },
        });
        if (signal.aborted) return;
        const url = safeHttps(checkout.url);
        if (!url) throw new ApiError(502, 'checkout_provider_unavailable', 'The provider did not supply a usable checkout link.');
        window.location.assign(url);
      }, failure => {
        if (failure instanceof ApiError && failure.code === 'quote_changed') {
          const revised = failure.details as Partial<Amount> | undefined;
          if (revised && Number.isSafeInteger(revised.amountMinor) && revised.amountMinor! > 0 && /^[A-Z]{3}$/.test(revised.currency ?? '')) {
            setQuote(revised as Amount);
            return;
          }
        }
        setError(failure);
        if (failure instanceof ApiError && (failure.status === 409 || failure.status === 401 || failure.status === 403)) refresh();
      });
    }}>{command.busy ? 'Opening checkout…' : quote ? 'Accept new total and pay' : checkoutActions[purchase.nextAction]} <ArrowRight size={17} aria-hidden="true"/></Action>
  </>;
}

function ResultSession({ session, index, result, request, onChanged, onRefresh }: {
  session: Appointment; index: number; result: PurchaseResult; request: ApiRequest; onChanged: () => void; onRefresh: () => void;
}) {
  const [meetingRead, setMeeting] = useState<{ source: Appointment; data: Appointment }>();
  const meeting = meetingRead?.source === session ? meetingRead.data : undefined;
  const [meetingError, setMeetingError] = useState<unknown>();
  const command = useCommand();
  const active = session.status === 'confirmed';
  const anchor = sessionAnchor(session.sessionId);
  const node = useRef<HTMLElement>(null);
  useEffect(() => {
    if (window.location.hash.slice(1) === anchor) node.current?.scrollIntoView();
  }, [anchor]);
  const joinUrl = meeting ? meeting.joinUrl : session.joinUrl;
  return <article className="booking-panel booking-stack" id={anchor} ref={node}>
    <header className="booking-row"><h3>Session {index + 1}</h3><Status value={session.status}/></header>
    <p><TimeRange {...session}/></p>
    <dl className="booking-facts">
      <div><dt>Calendar event</dt><dd><Status value={session.eventStatus}/></dd></div>
      <div><dt>Google Meet</dt><dd><Status value={meeting?.meetStatus ?? session.meetStatus}/></dd></div>
      {session.email && <>
        <div><dt>Appointment email</dt><dd><Status value={session.email.appointmentNotice}/></dd></div>
        <div><dt>Joining email</dt><dd><Status value={session.email.joiningInstructions}/></dd></div>
      </>}
    </dl>
    {active && <div className="booking-actions">
      <MeetLink url={joinUrl}/>
      {(session.meetStatus !== 'not_requested' || session.eventStatus !== 'not_requested') && !safeHttps(joinUrl) &&
        <Action tone="secondary" disabled={command.busy} onClick={() => {
          setMeetingError(undefined);
          void command.run(async signal => {
            const update = await request<Appointment>(
              `${clientApi}/sessions/${encoded(session.sessionId)}/meeting`, { signal },
            );
            if (signal.aborted) return;
            if (update.status !== 'confirmed') onRefresh();
            else setMeeting({ source: session, data: update });
          }, error => {
            setMeeting(undefined);
            setMeetingError(error);
            if (error instanceof ApiError && [401, 403, 404].includes(error.status)) onRefresh();
          });
        }}>{command.busy ? 'Checking…' : 'Check joining details'}</Action>}
    </div>}
    {active && (meeting?.meetStatus ?? session.meetStatus) === 'ready' && joinUrl &&
      <AppointmentRecording sessionId={session.sessionId} role="client" request={request}/>}
    {active && (session.eventStatus === 'failed' || (meeting?.meetStatus ?? session.meetStatus) === 'failed') &&
      <Banner error="Joining details are temporarily unavailable. Staff have been notified."/>}
    <Banner error={meetingError ? errorMessage(meetingError) : undefined}/>
    <SessionChange session={session} sessionCount={result.service.sessionCount} api={clientApi}
      request={request} onChanged={onChanged}/>
  </article>;
}
