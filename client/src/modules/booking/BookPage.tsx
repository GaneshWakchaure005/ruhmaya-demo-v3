import { useCallback, useEffect, useRef, useState } from 'react';
import type { MouseEvent } from 'react';
import { ArrowRight, CalendarDays, Check, LockKeyhole } from 'lucide-react';
import { ApiError, api as defaultRequest } from '../ruhmaya/api.js';
import { Link } from '../ruhmaya/navigation.js';
import { Action } from '../ruhmaya/ui.js';
import type { ApiRequest, BookingIntegration, PurchaseResult, Service } from './contracts.js';
import { bookingReturnParam, saveBookingHandoff, takeBookingHandoff } from './sign-in-handoff.js';
import { recheckSlots, serviceAvailabilityPath, SlotPicker } from './SlotPicker.js';
import type { SelectedSlot } from './SlotPicker.js';
import { bookingPaths, clientApi, errorMessage, localTime, money, stateLabel, useCommand, useRead } from './support.js';
import { Banner, BookingSurface, PageHeading, ReadFeedback, TimeRange } from './ui.js';

export function BookPage({ serviceId, signInReturn, integration = {} }: {
  serviceId?: string; signInReturn?: string; integration?: BookingIntegration;
}) {
  const request = integration.request ?? defaultRequest;
  const load = useCallback((signal: AbortSignal) => request<Service[]>('/api/public/services', { signal }), [request]);
  const read = useRead(load);
  const selected = read.data?.find(item => item.id === serviceId);
  const bookable = selected && canBook(selected);
  const identity = integration.client?.state === 'authenticated' ? integration.client.id : integration.client?.state ?? 'server';
  useEffect(() => {
    if (!signInReturn || (read.data && !bookable)) takeBookingHandoff(signInReturn, serviceId);
  }, [signInReturn, serviceId, read.data, bookable]);
  const groups = new Map<string, Service[]>();
  for (const service of read.data ?? []) {
    const key = service.programme ?? service.id;
    const group = groups.get(key) ?? [];
    group.push(service);
    groups.set(key, group);
  }
  return <BookingSurface className="booking-appointment">
    <PageHeading title="Book an appointment">Choose a service and find a time that works for you.</PageHeading>
    <ReadFeedback loading={read.loading} error={read.error ? errorMessage(read.error) : undefined} retry={read.refresh} label="services"/>
    {read.data && <div className="booking-two-column">
      <details key={serviceId} className="booking-panel booking-service-panel" open={!bookable}>
        <summary>
          <span>{bookable ? selected.name : 'Choose a service'}</span>
          {bookable && <span>{selected.format === 'in_person' ? 'In-Person' : 'Online'} · {money(selected.amountMinor, selected.currency)}</span>}
        </summary>
        {serviceId && !selected && <Banner error="This service could not be found. Choose an available service below."/>}
        {read.data.length === 0 && <p>There are no services available.</p>}
        {Array.from(groups, ([key, offers]) => {
          const [first] = offers;
          const active = offers.find(offer => offer.id === selected?.id);
          const service = active ?? first;
          return <div className="booking-service" key={key} data-selected={!!active}>
            <h3>{service.name}</h3>
            <p className="booking-metadata">
              {service.durationMinutes && <span>{service.durationMinutes} min per session</span>}
              {service.sessionCount && <span>{service.sessionCount} {service.sessionCount === 1 ? 'session' : 'sessions'}</span>}
              {service.programmeWeeks && <span>{service.programmeWeeks} weeks</span>}
            </p>
            <div className="booking-formats">
              {offers.map(offer => {
                const format = offer.format === 'online' ? 'Online' : offer.format === 'in_person' ? 'In-Person' : offer.name;
                const chosen = offer.id === selected?.id;
                const label = <>
                  <span>{format}</span>
                  <strong>{money(offer.amountMinor, offer.currency)}</strong>
                  {chosen && <Check size={16} aria-label="Selected"/>}
                </>;
                return canBook(offer) ? <Link key={offer.id} className="booking-format"
                  href={bookingPaths.service(offer.id)} aria-current={chosen ? 'page' : undefined}
                  aria-label={offer.name + ', ' + format + ', ' + money(offer.amountMinor, offer.currency)}>
                  {label}
                </Link> : <div key={offer.id} className="booking-format">
                  {format} · Online booking unavailable
                  <small>{offer.pendingTerms.map(stateLabel).join(', ')}</small>
                </div>;
              })}
            </div>
          </div>;
        })}
      </details>
      {bookable && <PurchasePicker key={identity + ':' + selected.id} service={selected} signInReturn={signInReturn}
        integration={integration} request={request}/>}
      {!bookable && <aside className="booking-panel booking-summary">
        <CalendarDays size={22} aria-hidden="true"/>
        <h2>Your booking</h2><p>{selected ? 'Booking will open when the remaining service terms are approved.' : 'Choose an available service to view times.'}</p>
        {integration.enquiryPath && <a href={integration.enquiryPath} className="booking-link">Contact RUHMAYA</a>}
      </aside>}
    </div>}
  </BookingSurface>;
}

function canBook(service: Service) {
  return service.schedulingEligible && service.pendingTerms.length === 0 && !!service.durationMinutes &&
    service.intakeRequired !== null && [1, 4].includes(service.sessionCount ?? 0);
}

function PurchasePicker({ service, signInReturn, integration, request }: {
  service: Service; signInReturn?: string; integration: BookingIntegration; request: ApiRequest;
}) {
  const count = service.sessionCount!;
  const [selected, setSelected] = useState<SelectedSlot[]>([]);
  const [refresh, setRefresh] = useState(0);
  const [error, setError] = useState<unknown>();
  const [notice, setNotice] = useState<string>();
  const [returnSlots, setReturnSlots] = useState<SelectedSlot[] | null>();
  const [unavailableSlots, setUnavailableSlots] = useState<SelectedSlot[]>([]);
  const intentKey = useRef<string | undefined>(undefined);
  const command = useCommand();
  const canCreate = selected.length === count;
  const identity = integration.client;
  const clientState = identity?.state;
  const requiresSignIn = clientState === 'anonymous' ||
    (error instanceof ApiError && (error.status === 401));
  const servicePath = bookingPaths.service(service.id);
  const signIn = integration.clientSignIn?.(servicePath);

  useEffect(() => {
    if (!signInReturn || clientState === 'loading' || clientState === 'error') return;
    const slots = takeBookingHandoff(signInReturn, service.id);
    if (clientState === 'authenticated') setReturnSlots(previous => previous ?? (slots?.length ? slots : null));
  }, [signInReturn, clientState, service.id]);

  const checkReturn = useCallback(async (signal: AbortSignal) => {
    if (!returnSlots) return;
    const available = await recheckSlots(request, service.id, returnSlots, signal, { allowUnchecked: false });
    return { available: available.slice(0, count), unavailable: returnSlots.filter(slot =>
      !available.some(current => current.start === slot.start)) };
  }, [request, service.id, count, returnSlots]);
  const returned = useRead(checkReturn);
  useEffect(() => {
    if (!returned.data) return;
    setSelected(returned.data.available);
    setUnavailableSlots(returned.data.unavailable);
    if (returned.data.unavailable.length) setRefresh(value => value + 1);
    setReturnSlots(null);
  }, [returned.data]);

  const checkingReturn = !!signInReturn && (clientState === 'loading' ||
    (clientState === 'authenticated' && (returnSlots === undefined || (!!returnSlots && !returned.error))));

  function continueToSignIn(event: MouseEvent<HTMLAnchorElement>) {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
    const href = saveBookingHandoff(service.id, clientState === 'anonymous' ? selected : [], token =>
      integration.clientSignIn?.(servicePath + '?' + new URLSearchParams({ [bookingReturnParam]: token })));
    if (!href) return;
    event.preventDefault();
    window.location.assign(href);
  }

  function changeSlots(slots: SelectedSlot[]) {
    intentKey.current = undefined;
    setError(undefined);
    setNotice(undefined);
    setSelected(slots);
    setReturnSlots(null);
    if (slots.length === count) setUnavailableSlots([]);
  }

  const inputs = JSON.stringify(selected.map(slot => slot.start));
  const lastInputs = useRef(inputs);
  function submit() {
    if (!canCreate || identity?.state !== 'authenticated') return;
    setError(undefined);
    setNotice(undefined);
    void command.run(async signal => {
      if (!intentKey.current || lastInputs.current !== inputs) intentKey.current = crypto.randomUUID();
      lastInputs.current = inputs;
      const result = await request<PurchaseResult>(`${clientApi}/purchases`, { method: 'POST', signal, body: {
        requestKey: intentKey.current, serviceId: service.id, starts: selected.map(slot => slot.start),
      } });
      if (signal.aborted) return;
      const target = bookingPaths.result(result.purchaseId);
      if (integration.navigate) integration.navigate(target);
      else window.location.assign(target);
    }, async (failure, signal) => {
      setError(failure);
      if (!(failure instanceof ApiError)) return;
      if (failure.code === 'slot_unavailable' || failure.code === 'schedule_changed') {
        const valid = await recheckSlots(request, service.id, selected, signal);
        if (signal.aborted) return;
        if (valid.length !== selected.length) {
          intentKey.current = undefined;
          setNotice(valid.length ? 'Your other selected times are still selected.' : undefined);
        }
        setSelected(valid);
        setRefresh(value => value + 1);
      }
    });
  }

  const formatLabel = service.format === 'online' ? 'Online' : service.format === 'in_person' ? 'In-Person' : undefined;
  const busy = command.busy || checkingReturn;
  return <div className="booking-picker-layout">
    <section className="booking-panel booking-stack booking-dates-panel">
      <h2 tabIndex={-1}>Choose {count === 1 ? 'a date and time' : 'four appointment times'}</h2>
      {count > 1 && <p>Choose a time for each session. You can select appointments across different dates.</p>}
      <SlotPicker request={request} availabilityPath={serviceAvailabilityPath(service.id)} selected={selected}
        select={changeSlots} count={count} refresh={refresh} disabled={busy}/>
    </section>
    <aside className="booking-panel booking-summary booking-stack">
      <CalendarDays size={22} aria-hidden="true"/><h2>Your booking</h2>
      <p><strong>{service.name}</strong> · {count} {count === 1 ? 'session' : 'sessions'}</p>
      {service.description && <p className="booking-muted">{service.description}</p>}
      {formatLabel && !service.description?.includes(formatLabel) && <p className="booking-selected">{formatLabel}</p>}
      {selected.length > 0 && <ol className="booking-selection">
        {selected.map(slot => <li key={slot.start}>
          <TimeRange {...slot}/>
          <Action tone="secondary" type="button" disabled={busy} onClick={() => changeSlots(selected.filter(item => item.start !== slot.start))}
            aria-label={'Remove appointment on ' + localTime(slot.start, slot.zone) + ' (' + slot.zone + ')'}>Remove</Action>
        </li>)}
      </ol>}
      <p role="status" className="booking-muted">{checkingReturn ? 'Checking your previous appointment times…' : `${selected.length} of ${count} selected`}</p>
      {returned.error !== undefined && <ReadFeedback loading={false} label="previous times" retry={returned.refresh}
        error="We couldn’t check your previous appointment times. Try again or choose new times."/>}
      {unavailableSlots.length > 0 && <div role="status" className="booking-stack booking-compact">
        <p>{unavailableSlots.length === 1 ? 'This appointment is no longer available. Choose a replacement.' :
          'These appointments are no longer available. Choose replacements.'}</p>
        <ul className="booking-selection">{unavailableSlots.map(slot => <li key={slot.start}><TimeRange {...slot}/></li>)}</ul>
      </div>}
      <div className="booking-total"><span>Total</span><strong>{money(service.amountMinor, service.currency)}</strong></div>
      <p className="booking-muted">Appointments are confirmed after payment and a final availability check.</p>
      <Banner error={error ? errorMessage(error) : undefined} notice={error ? undefined : notice}/>
      {!!error && notice && <p role="status">{notice}</p>}
      {requiresSignIn && signIn ? <a href={signIn} onClick={continueToSignIn} className="rm-action rm-action--primary">Sign in to continue <ArrowRight size={17}/></a> :
        <Action disabled={!canCreate || busy || identity?.state !== 'authenticated'} onClick={submit}>
          {command.busy ? 'Checking your booking…' : 'Review and pay'} <ArrowRight size={17} aria-hidden="true"/>
        </Action>}
      {requiresSignIn && !signIn && <p className="booking-muted">Client sign-in is currently unavailable.</p>}
      {identity?.state === 'unconfigured' && <p>Online client access is currently unavailable.</p>}
      {identity?.state === 'error' && <div><Banner error="Client access could not be checked."/>
        <Action tone="secondary" type="button" onClick={integration.retryIdentity}>Try again</Action></div>}
    </aside>
  </div>;
}
