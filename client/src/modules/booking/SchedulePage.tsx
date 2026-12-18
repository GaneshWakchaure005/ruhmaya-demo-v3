import { useCallback, useEffect, useRef, useState } from 'react';
import { Plus, RefreshCw, Trash2 } from 'lucide-react';
import { ApiError, api as defaultRequest } from '../ruhmaya/api.js';
import { Action, Field } from '../ruhmaya/ui.js';
import type { BookingIntegration, CalendarSyncView, InstructorScheduleView, Schedule } from './contracts.js';
import {
  errorMessage, invalidateBookingReads, localTime, staffApi, stateLabel,
  useBookingRefresh, useCommand, useRead,
} from './support.js';
import { formatZonedInput, parseZonedInput } from './timezone.js';
import { Banner, MeetLink, PageHeading, ReadFeedback, Status, TimeRange } from './ui.js';

const schedulePath = `${staffApi}/schedule`;
const weekdays = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const numericFields = [
  { name: 'stepMinutes', label: 'Time between slot starts (minutes)', min: 5, max: 120 },
  { name: 'noticeMinutes', label: 'Minimum notice (minutes)', min: 0, max: 259200 },
  { name: 'horizonDays', label: 'Booking window (days)', min: 1, max: 180 },
] as const;

function wallTime(minute: number) {
  return String(Math.floor(minute / 60)).padStart(2, '0') + ':' + String(minute % 60).padStart(2, '0');
}

function wallMinute(time: string) {
  if (time === '24:00') return 1440;
  if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time)) return NaN;
  const [hour, minute] = time.split(':').map(Number);
  return hour * 60 + minute;
}

export function SchedulePage({ integration = {} }: { integration?: BookingIntegration }) {
  const request = integration.request ?? defaultRequest;
  const load = useCallback((signal: AbortSignal) => request<Schedule>(schedulePath, { signal }), [request]);
  const read = useRead(load);
  useBookingRefresh(read.refresh);
  const canEdit = integration.staff?.role === 'owner';
  const unconfigured = read.error instanceof ApiError && read.error.code === 'booking_schedule_unconfigured';
  return <>
    <PageHeading title="Working hours">Set when appointments are offered in the business time zone.</PageHeading>
    {!canEdit ? <Banner error="Only an owner can edit working hours."/> : <>
      <ReadFeedback loading={read.loading && !read.data} error={read.error && !unconfigured ? errorMessage(read.error) : undefined} retry={read.refresh} label="working hours"/>
      {(read.data || unconfigured) && <div className="booking-stack">
        <ScheduleForm schedule={read.data} request={request} onAccessChanged={read.refresh}/>
        <CalendarSyncPanel request={request} defaultZone={read.data?.zone ?? 'UTC'}/>
        <InstructorSchedulePanel request={request} defaultZone={read.data?.zone ?? 'UTC'}/>
      </div>}
    </>}
  </>;
}

function ScheduleForm({ schedule, request, onAccessChanged }: {
  schedule?: Schedule; request: NonNullable<BookingIntegration['request']>; onAccessChanged: () => void;
}) {
  const [configured, setConfigured] = useState(!!schedule);
  const [zone, setZone] = useState(schedule?.zone ?? '');
  const [numbers, setNumbers] = useState({
    stepMinutes: String(schedule?.stepMinutes ?? ''), noticeMinutes: String(schedule?.noticeMinutes ?? ''), horizonDays: String(schedule?.horizonDays ?? ''),
  });
  const sequence = useRef(schedule?.hours.length ?? 0);
  const [hours, setHours] = useState(() => schedule?.hours.map((row, key) => ({
    key, weekday: row.weekday, start: wallTime(row.startMinute), end: wallTime(row.endMinute),
  })) ?? []);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const command = useCommand();

  function submit() {
    setNotice('');
    setError('');
    const timeZone = zone.trim();
    try {
      if (!/^[A-Za-z][A-Za-z0-9_+\-/]*$/.test(timeZone)) throw new Error();
      new Intl.DateTimeFormat('en', { timeZone });
    } catch {
      setError('Enter a valid IANA time zone, such as Asia/Kolkata.');
      return;
    }
    const rows = hours.map(row => ({ weekday: row.weekday, startMinute: wallMinute(row.start), endMinute: wallMinute(row.end) }));
    const invalid = rows.findIndex(row => !Number.isFinite(row.startMinute) || !Number.isFinite(row.endMinute) || row.endMinute <= row.startMinute);
    if (invalid !== -1) {
      setError(`Working hours row ${invalid + 1} needs a valid start and a later end on the same day.`);
      return;
    }
    for (const field of numericFields) {
      const value = Number(numbers[field.name]);
      if (!numbers[field.name] || !Number.isInteger(value) || value < field.min || value > field.max) {
        setError(`${field.label} must be a whole number from ${field.min} to ${field.max}.`);
        return;
      }
    }
    const body: Schedule = {
      zone: timeZone, stepMinutes: Number(numbers.stepMinutes), noticeMinutes: Number(numbers.noticeMinutes),
      horizonDays: Number(numbers.horizonDays), hours: rows,
    };
    void command.run(async signal => {
      const updated = await request<Schedule>(schedulePath, { method: 'PUT', body, signal });
      if (signal.aborted) return;
      setConfigured(true);
      setZone(updated.zone);
      setNumbers({
        stepMinutes: String(updated.stepMinutes), noticeMinutes: String(updated.noticeMinutes), horizonDays: String(updated.horizonDays),
      });
      setHours(updated.hours.map((row, key) => ({ key, weekday: row.weekday, start: wallTime(row.startMinute), end: wallTime(row.endMinute) })));
      sequence.current = updated.hours.length;
      setNotice('Working hours saved.');
      invalidateBookingReads();
    }, failure => {
      const issue = failure instanceof ApiError && failure.issues?.[0];
      setError(issue ? `${issue.path} · ${issue.message}` : errorMessage(failure));
      if (failure instanceof ApiError && failure.status === 401) onAccessChanged();
    });
  }

  return <form className="booking-panel booking-stack" onSubmit={event => { event.preventDefault(); submit(); }}>
    {!configured && <p>Working hours are unconfigured. Add the schedule to open appointment availability.</p>}
    <fieldset disabled={command.busy} className="booking-stack">
      <legend>Schedule settings</legend>
      <div className="booking-form-grid">
        <Field label="Business time zone" hint="IANA time zone, for example Asia/Kolkata.">
          {props => <input {...props} required value={zone} maxLength={100} onChange={event => setZone(event.target.value)}/>}
        </Field>
        {numericFields.map(field => <Field label={field.label} key={field.name}>
          {props => <input {...props} type="number" required step={1} min={field.min} max={field.max} value={numbers[field.name]}
            onChange={event => setNumbers({ ...numbers, [field.name]: event.target.value })}/>}
        </Field>)}
      </div>
    </fieldset>
    <fieldset disabled={command.busy} className="booking-stack">
      <legend>Weekly availability</legend>
      <p className="booking-muted">Enter local wall times in 24-hour format. Use 24:00 for an interval that ends at midnight.</p>
      {!hours.length && <p>There are no working hours. Clients will see no available appointments.</p>}
      {hours.map((row, index) => {
        function change(update: Partial<typeof row>) { setHours(hours.map(item => item.key === row.key ? { ...item, ...update } : item)); }
        return <div className="booking-hours-row" key={row.key} role="group" aria-label={'Working hours row ' + (index + 1)}>
          <Field label="Day">{props => <select {...props} value={row.weekday} onChange={event => change({ weekday: Number(event.target.value) })}>
            {weekdays.map((day, number) => <option key={day} value={number}>{day}</option>)}
          </select>}</Field>
          <Field label="Start">{props => <input {...props} required placeholder="09:00" value={row.start} maxLength={5} onChange={event => change({ start: event.target.value })}/>}</Field>
          <Field label="End">{props => <input {...props} required placeholder="17:00" value={row.end} maxLength={5} onChange={event => change({ end: event.target.value })}/>}</Field>
          <Action tone="secondary" type="button" data-square="" aria-label={'Remove hours row ' + (index + 1)} onClick={() => setHours(hours.filter(item => item.key !== row.key))}><Trash2 size={17}/></Action>
        </div>;
      })}
      <div><Action tone="secondary" type="button" disabled={hours.length >= 50} onClick={() => {
        const key = sequence.current++;
        setHours([...hours, { key, weekday: 0, start: '09:00', end: '17:00' }]);
      }}><Plus size={17} aria-hidden="true"/> Add working hours</Action></div>
    </fieldset>
    <Banner error={error || undefined} notice={notice || undefined}/>
    <div><Action type="submit" disabled={command.busy}>{command.busy ? 'Saving schedule…' : 'Save schedule'}</Action></div>
  </form>;
}

function CalendarSyncPanel({ request, defaultZone }: { request: ApiRequest; defaultZone: string }) {
  const load = useCallback((signal: AbortSignal) => request<CalendarSyncView>(`${staffApi}/calendar/sync`, { signal }), [request]);
  const read = useRead(load);
  const command = useCommand();
  const [error, setError] = useState<unknown>();
  const [notice, setNotice] = useState('');
  const data = read.data;
  const zone = data?.sync.timeZone ?? defaultZone;

  function syncNow() {
    setError(undefined);
    setNotice('');
    void command.run(async signal => {
      await request(`${staffApi}/calendar/sync`, { method: 'POST', signal });
      if (signal.aborted) return;
      setNotice('Google Calendar events synchronized.');
      read.refresh();
      invalidateBookingReads();
    }, failure => {
      setError(failure);
      read.refresh();
    });
  }

  return <section className="booking-panel booking-stack" aria-label="Google Calendar sync">
    <div className="booking-row">
      <h2>Google Calendar synchronization</h2>
      <div className="booking-actions">
        <Action tone="secondary" type="button" disabled={read.loading || command.busy} onClick={read.refresh}>
          <RefreshCw size={16} aria-hidden="true"/> Refresh
        </Action>
        {data?.connected && <Action type="button" disabled={command.busy} onClick={syncNow}>
          {command.busy ? 'Syncing…' : 'Sync Google Calendar'}
        </Action>}
      </div>
    </div>
    <ReadFeedback loading={!data && read.loading} error={read.error ? errorMessage(read.error) : undefined} retry={read.refresh} label="calendar sync"/>
    <Banner error={error ? errorMessage(error) : undefined} notice={notice || undefined}/>
    {data && <>
      <dl className="booking-facts">
        <div><dt>Connection</dt><dd>{data.connected ? 'Google Calendar connected' : 'Using configured adapter'}</dd></div>
        <div><dt>Calendar ID</dt><dd className="break">{data.calendarId}</dd></div>
        <div><dt>Sync status</dt><dd><Status value={data.sync.status}/></dd></div>
        <div><dt>Synced events</dt><dd>{data.sync.eventCount}</dd></div>
        {data.sync.lastSyncedAt !== undefined && <div><dt>Last synced</dt><dd>{localTime(data.sync.lastSyncedAt, zone)} ({zone})</dd></div>}
        {data.sync.lastError && <div><dt>Last error</dt><dd>{stateLabel(data.sync.lastError)}</dd></div>}
      </dl>
      {data.events.length > 0 ? <details className="booking-disclosure">
        <summary>Upcoming synced events ({data.events.length})</summary>
        <div className="booking-stack booking-disclosure-body">
          {data.events.map(event => <div key={event.eventId + ':' + event.start} className="booking-row">
            <div className="booking-stack booking-compact">
              <strong>{event.summary || (event.isBooking ? 'Booked appointment' : 'Calendar busy block')}</strong>
              <TimeRange start={event.start} end={event.end} zone={zone}/>
            </div>
            <div className="booking-actions">
              <Status value={event.isBooking ? 'confirmed' : event.status}/>
              {event.meetUrl && <MeetLink url={event.meetUrl}/>}
            </div>
          </div>)}
        </div>
      </details> : <p className="booking-muted">No synced Calendar events in the upcoming window.</p>}
    </>}
  </section>;
}

type ApiRequest = NonNullable<BookingIntegration['request']>;

function InstructorSchedulePanel({ request, defaultZone }: { request: ApiRequest; defaultZone: string }) {
  const loadDirectory = useCallback((signal: AbortSignal) => request<{ id: string }[]>('/api/owner/instructors', { signal }), [request]);
  const directory = useRead(loadDirectory);
  const [selectedId, setSelectedId] = useState('');
  const activeId = selectedId || directory.data?.[0]?.id || '';
  const loadSchedule = useCallback((signal: AbortSignal) => {
    if (!activeId) return Promise.resolve(undefined);
    return request<InstructorScheduleView>(`${staffApi}/instructors/${encodeURIComponent(activeId)}/schedule`, { signal });
  }, [request, activeId]);
  const scheduleRead = useRead(loadSchedule);
  const effectiveZone = scheduleRead.data?.zone ?? defaultZone;
  const [active, setActive] = useState(true);
  const [useCustomHours, setUseCustomHours] = useState(false);
  const [hours, setHours] = useState<{ key: number; weekday: number; start: string; end: string }[]>([]);
  const [blocked, setBlocked] = useState<{ key: number; start: string; end: string; reason: string }[]>([]);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const sequence = useRef(0);
  const command = useCommand();

  useEffect(() => {
    const loaded = scheduleRead.data;
    if (!loaded) return;
    const zone = loaded.zone ?? defaultZone;
    setActive(loaded.active);
    setUseCustomHours(Boolean(loaded.hours));
    setHours((loaded.hours ?? []).map(row => ({
      key: sequence.current++, weekday: row.weekday, start: wallTime(row.startMinute), end: wallTime(row.endMinute),
    })));
    setBlocked(loaded.blocked.map(row => ({
      key: sequence.current++, start: formatZonedInput(row.start, zone), end: formatZonedInput(row.end, zone), reason: row.reason ?? '',
    })));
  }, [scheduleRead.data, defaultZone]);

  function save() {
    if (!activeId) return;
    setError('');
    setNotice('');
    let parsedHours: { weekday: number; startMinute: number; endMinute: number }[] | undefined;
    if (useCustomHours) {
      parsedHours = hours.map(row => ({ weekday: row.weekday, startMinute: wallMinute(row.start), endMinute: wallMinute(row.end) }));
      const invalid = parsedHours.findIndex(row => !Number.isFinite(row.startMinute) || !Number.isFinite(row.endMinute) || row.endMinute <= row.startMinute);
      if (invalid !== -1) {
        setError(`Instructor hours row ${invalid + 1} needs a valid start and later end.`);
        return;
      }
    }
    const parsedBlocked: { start: number; end: number; reason?: string }[] = [];
    for (const [index, block] of blocked.entries()) {
      const startMs = parseZonedInput(block.start, effectiveZone, 'start');
      const endMs = parseZonedInput(block.end, effectiveZone, 'end');
      if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) {
        setError(`Unavailable period ${index + 1} needs a valid start and later end in ${effectiveZone}.`);
        return;
      }
      parsedBlocked.push({ start: startMs, end: endMs, ...(block.reason.trim() ? { reason: block.reason.trim() } : {}) });
    }
    void command.run(async signal => {
      await request(`${staffApi}/instructors/${encodeURIComponent(activeId)}/schedule`, {
        method: 'PUT',
        signal,
        body: {
          active,
          ...(scheduleRead.data?.zone ? { zone: scheduleRead.data.zone } : {}),
          ...(parsedHours ? { hours: parsedHours } : {}),
          blocked: parsedBlocked,
        },
      });
      if (signal.aborted) return;
      setNotice(`Saved availability for ${activeId}.`);
      scheduleRead.refresh();
      invalidateBookingReads();
    }, failure => setError(errorMessage(failure)));
  }

  return <section className="booking-panel booking-stack" aria-label="Instructor availability">
    <h2>Instructor availability</h2>
    <p className="booking-muted">Restrict an assigned instructor’s available hours or block time off in {effectiveZone}.</p>
    <ReadFeedback loading={directory.loading} error={directory.error ? errorMessage(directory.error) : undefined} retry={directory.refresh} label="instructors"/>
    {directory.data && !directory.data.length && <p className="booking-muted">No instructor accounts are configured.</p>}
    {directory.data && directory.data.length > 0 && <>
      <Field label="Instructor">
        {props => <select {...props} value={activeId} onChange={event => {
          setSelectedId(event.target.value);
          setNotice('');
          setError('');
        }}>
          {directory.data!.map(({ id }) => <option key={id} value={id}>{id}</option>)}
        </select>}
      </Field>
      <ReadFeedback loading={!scheduleRead.data && scheduleRead.loading} error={scheduleRead.error ? errorMessage(scheduleRead.error) : undefined} retry={scheduleRead.refresh} label="instructor schedule"/>
      {scheduleRead.data && <form className="booking-stack" onSubmit={event => { event.preventDefault(); save(); }}>
        <label className="booking-actions">
          <input type="checkbox" checked={active} disabled={command.busy} onChange={event => setActive(event.target.checked)}/>
          <span>Accepting appointments</span>
        </label>
        <label className="booking-actions">
          <input type="checkbox" checked={useCustomHours} disabled={command.busy} onChange={event => setUseCustomHours(event.target.checked)}/>
          <span>Use custom weekly hours for this instructor</span>
        </label>
        {useCustomHours && <fieldset disabled={command.busy} className="booking-stack">
          <legend>Instructor weekly hours ({effectiveZone})</legend>
          {hours.map((row, index) => {
            const change = (update: Partial<typeof row>) => setHours(hours.map(item => item.key === row.key ? { ...item, ...update } : item));
            return <div className="booking-hours-row" key={row.key}>
              <Field label="Day">{props => <select {...props} value={row.weekday} onChange={event => change({ weekday: Number(event.target.value) })}>
                {weekdays.map((day, number) => <option key={day} value={number}>{day}</option>)}
              </select>}</Field>
              <Field label="Start">{props => <input {...props} required value={row.start} maxLength={5} onChange={event => change({ start: event.target.value })}/>}</Field>
              <Field label="End">{props => <input {...props} required value={row.end} maxLength={5} onChange={event => change({ end: event.target.value })}/>}</Field>
              <Action tone="secondary" type="button" data-square="" aria-label={'Remove instructor hours ' + (index + 1)} onClick={() => setHours(hours.filter(item => item.key !== row.key))}><Trash2 size={17}/></Action>
            </div>;
          })}
          <div><Action tone="secondary" type="button" onClick={() => setHours([...hours, { key: sequence.current++, weekday: 1, start: '09:00', end: '17:00' }])}><Plus size={17} aria-hidden="true"/> Add instructor hours</Action></div>
        </fieldset>}
        <fieldset disabled={command.busy} className="booking-stack">
          <legend>Blocked time-off intervals ({effectiveZone})</legend>
          {blocked.map((block, index) => {
            const change = (update: Partial<typeof block>) => setBlocked(blocked.map(item => item.key === block.key ? { ...item, ...update } : item));
            return <div className="booking-form-grid" key={block.key}>
              <Field label={`Start (${effectiveZone})`}>{props => <input {...props} type="datetime-local" required value={block.start} onChange={event => change({ start: event.target.value })}/>}</Field>
              <Field label={`End (${effectiveZone})`}>{props => <input {...props} type="datetime-local" required value={block.end} onChange={event => change({ end: event.target.value })}/>}</Field>
              <Field label="Reason (optional)">{props => <input {...props} value={block.reason} maxLength={200} onChange={event => change({ reason: event.target.value })}/>}</Field>
              <div><Action tone="secondary" type="button" aria-label={'Remove blocked interval ' + (index + 1)} onClick={() => setBlocked(blocked.filter(item => item.key !== block.key))}><Trash2 size={17}/> Remove</Action></div>
            </div>;
          })}
          <div><Action tone="secondary" type="button" onClick={() => {
            const now = Date.now();
            setBlocked([...blocked, { key: sequence.current++, start: formatZonedInput(now + 3600_000, effectiveZone), end: formatZonedInput(now + 7200_000, effectiveZone), reason: '' }]);
          }}><Plus size={17} aria-hidden="true"/> Add unavailable period</Action></div>
        </fieldset>
        <Banner error={error || undefined} notice={notice || undefined}/>
        <div><Action type="submit" disabled={command.busy}>{command.busy ? 'Saving…' : 'Save instructor availability'}</Action></div>
      </form>}
    </>}
  </section>;
}
