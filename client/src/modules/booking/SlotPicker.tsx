import { useCallback, useState } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { Action, Field } from '../ruhmaya/ui.js';
import type { ApiRequest, Availability, Slot } from './contracts.js';
import { addDays, dateKey, encoded, errorMessage, useRead } from './support.js';
import { ReadFeedback } from './ui.js';

type SelectedSlot = Slot & { zone: string };
export type { SelectedSlot };

export const serviceAvailabilityPath = (serviceId: string) => `/api/public/booking/availability/${encoded(serviceId)}` as const;

function readAvailability(request: ApiRequest, path: `/api/${string}`, date: string, days: number, signal: AbortSignal) {
  // The range encloses the named wall dates in any IANA zone. The response supplies the zone for filtering.
  const from = addDays(date, -1) + 'T00:00:00.000Z';
  const to = addDays(date, days + 1) + 'T00:00:00.000Z';
  const query = new URLSearchParams({ from, to });
  return request<Availability>(`${path}?${query}`, { signal });
}

export const overlaps = (first: Slot, second: Slot) => Date.parse(first.start) < Date.parse(second.end) &&
  Date.parse(second.start) < Date.parse(first.end);

export async function recheckSlots(request: ApiRequest, serviceId: string, selected: SelectedSlot[], signal: AbortSignal,
  { allowUnchecked = true } = {}) {
  const dates = [...new Set(selected.map(slot => dateKey(slot.start, slot.zone)))];
  const path = serviceAvailabilityPath(serviceId);
  const windows = await Promise.allSettled(dates.map(date => readAvailability(request, path, date, 1, signal)));
  return selected.flatMap(slot => {
    const window = windows[dates.indexOf(dateKey(slot.start, slot.zone))];
    if (window.status === 'rejected') {
      if (!allowUnchecked) throw window.reason;
      return [slot];
    }
    const match = window.value.slots.find(current => current.start === slot.start && current.end === slot.end);
    return match ? [{ ...match, zone: window.value.zone }] : [];
  });
}

export function SlotPicker({ request, availabilityPath, initialDay, selected, select, count, refresh, disabled }: {
  request: ApiRequest; availabilityPath: `/api/${string}`; initialDay?: string;
  selected: SelectedSlot[]; select: (slots: SelectedSlot[]) => void; count: number; refresh: number; disabled?: boolean;
}) {
  const initialDate = dateKey(Date.now(), 'UTC');
  const [range, setRange] = useState(initialDay);
  const [activeDate, setActiveDate] = useState<string>();
  const [dateInput, setDateInput] = useState<string>();
  const load = useCallback((signal: AbortSignal) => {
    return readAvailability(request, availabilityPath, range ?? initialDate, 7, signal);
  // A conflict triggers a fresh server read even if the range stayed the same.
  }, [request, availabilityPath, range, initialDate, refresh]);
  const read = useRead(load);
  const zone = read.data?.zone;
  const today = zone ? dateKey(Date.now(), zone) : initialDate;
  const first = range ?? today;
  const date = activeDate ?? first;
  const slots = read.data?.slots.filter(slot => dateKey(slot.start, read.data!.zone) === date) ?? [];
  const dateDisplay = new Intl.DateTimeFormat('en-IN', { timeZone: 'UTC', day: 'numeric', month: 'short' });
  const weekday = new Intl.DateTimeFormat('en-IN', { timeZone: 'UTC', weekday: 'short' });
  const time = zone && new Intl.DateTimeFormat('en-IN', {
    timeZone: zone, hour: 'numeric', minute: '2-digit',
  });
  const dates = Array.from({ length: 7 }, (_, i) => addDays(first, i));
  function goTo(next: string) {
    setRange(next);
    setActiveDate(next);
    setDateInput(undefined);
  }

  return <div className="booking-stack">
    <div className="booking-date-controls">
      <Field label="Jump to a date">
        {props => <input {...props} type="date" value={dateInput ?? date} min={today} max={addDays(today, 180)} disabled={disabled}
          onChange={event => {
            const input = event.target;
            setDateInput(input.value);
            if (input.value && input.validity.valid) goTo(input.value);
          }}/>}
      </Field>
      <div className="booking-actions">
        <Action tone="secondary" type="button" data-square="" aria-label="Previous week" disabled={disabled || first <= today}
          onClick={() => goTo(addDays(first, -7) < today ? today : addDays(first, -7))}><ChevronLeft size={18}/></Action>
        <Action tone="secondary" type="button" data-square="" aria-label="Next week" disabled={disabled || addDays(first, 7) > addDays(today, 180)}
          onClick={() => goTo(addDays(first, 7))}><ChevronRight size={18}/></Action>
      </div>
    </div>
    <div className="booking-days" role="group" aria-label="Appointment dates">
      {dates.map(day => <Action tone="secondary" key={day} type="button" disabled={disabled || day < today || day > addDays(today, 180)}
        aria-pressed={day === date} onClick={() => { setActiveDate(day); setDateInput(undefined); }}>
        <span>{weekday.format(new Date(day))}</span>
        <strong>{dateDisplay.format(new Date(day))}</strong>
      </Action>)}
    </div>
    <div className="booking-times">
      <h3>Available times {zone && <small>({zone})</small>}</h3>
      <ReadFeedback loading={read.loading} error={read.error ? errorMessage(read.error) : undefined} retry={read.refresh} label="available times"/>
      {!read.loading && !read.error && (slots.length && time ? <div className="booking-slot-grid" role="group" aria-label={`Available times on ${date}`}>
        {slots.map(slot => {
          const chosen = selected.some(item => item.start === slot.start);
          const blocked = count > 1 && !chosen && (selected.length >= count || selected.some(item => overlaps(item, slot)));
          return <Action tone="secondary" type="button" aria-pressed={chosen} disabled={disabled || blocked} key={slot.start}
            onClick={() => {
              if (chosen) select(selected.filter(item => item.start !== slot.start));
              else if (time && zone) select(count === 1 ? [{ ...slot, zone }] : [...selected, { ...slot, zone }]
                .sort((a, b) => Date.parse(a.start) - Date.parse(b.start)));
            }}>{time.format(new Date(slot.start))}</Action>;
        })}
      </div> : <p role="status">No times are available on this date.</p>)}
    </div>
  </div>;
}
