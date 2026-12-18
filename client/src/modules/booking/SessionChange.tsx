import { useState } from 'react';
import { ApiError } from '../ruhmaya/api.js';
import { Action } from '../ruhmaya/ui.js';
import type { ApiRequest, Appointment } from './contracts.js';
import { SlotPicker } from './SlotPicker.js';
import type { SelectedSlot } from './SlotPicker.js';
import { addDays, dateKey, encoded, errorMessage, useCommand, useIntentKey } from './support.js';
import { Banner, TimeRange } from './ui.js';

export function SessionChange({ session, sessionCount, api, request, onChanged, disabled }: {
  session: Pick<Appointment, 'sessionId' | 'status' | 'start' | 'end' | 'zone'>;
  sessionCount: number; api: `/api/${string}`; request: ApiRequest;
  onChanged: () => void; disabled?: boolean;
}) {
  const [action, setAction] = useState<'cancel' | 'reschedule'>();
  const [selected, setSelected] = useState<SelectedSlot[]>([]);
  const [refresh, setRefresh] = useState(0);
  const [error, setError] = useState<unknown>();
  const command = useCommand();
  const operationKey = useIntentKey();
  const active = session.status === 'confirmed';
  if (session.status === 'cancelled' || session.status === 'expired') return null;
  const sessionPath = `${api}/sessions/${encoded(session.sessionId)}` as const;
  const currentDay = dateKey(session.start, session.zone);
  const today = dateKey(Date.now(), session.zone);
  const initialDay = currentDay >= today && currentDay <= addDays(today, 180) ? currentDay : undefined;

  function submit() {
    if (!action || (action === 'reschedule' && selected.length !== 1)) return;
    const start = action === 'reschedule' ? selected[0].start : undefined;
    setError(undefined);
    void command.run(async signal => {
      await request(`${sessionPath}/${action}`, {
        method: 'POST', signal, body: { start, operationId: operationKey(JSON.stringify([action, start])) },
      });
      if (signal.aborted) return;
      setAction(undefined);
      setSelected([]);
      onChanged();
    }, failure => {
      setError(failure);
      if (!(failure instanceof ApiError)) return;
      if (['slot_unavailable', 'schedule_changed'].includes(failure.code)) {
        setRefresh(value => value + 1);
        setSelected([]);
      }
      if (failure.status === 401 || failure.status === 403 || failure.code === 'appointment_changed') onChanged();
    });
  }

  return <>
    <div className="booking-actions">
      {active && <Action tone="secondary" disabled={disabled || command.busy} aria-expanded={action === 'reschedule'} onClick={() => { setError(undefined); setAction('reschedule'); }}>Reschedule</Action>}
      <Action tone="secondary" disabled={disabled || command.busy} aria-expanded={action === 'cancel'} onClick={() => { setError(undefined); setAction('cancel'); }}>Cancel appointment</Action>
    </div>
    {action && <form className="booking-confirm booking-stack" onSubmit={event => { event.preventDefault(); submit(); }}>
      <h3>{action === 'cancel' ? 'Confirm cancellation' : 'Confirm reschedule'}</h3>
      <p>Current appointment · <TimeRange {...session}/></p>
      {action === 'cancel' ? <>
        <p>{!active && sessionCount > 1 ? 'This closes the booking and cancels the remaining sessions.' : 'This cancels the selected appointment.'} Refund status is shown separately.</p>
      </> : <>
        <p>This moves the selected appointment. Check its updated meeting and reminder details after saving.</p>
        <SlotPicker request={request} availabilityPath={`${sessionPath}/reschedule/availability`} initialDay={initialDay}
          count={1} selected={selected} select={setSelected}
          refresh={refresh} disabled={disabled || command.busy}/>
        {selected[0] && <p>New appointment · <TimeRange {...selected[0]}/></p>}
      </>}
      <Banner error={error ? errorMessage(error) : undefined}/>
      <div className="booking-actions">
        <Action tone={action === 'cancel' ? 'danger' : 'primary'} type="submit"
          disabled={disabled || command.busy || (action === 'reschedule' && (!selected.length || selected[0].start === session.start))}>
          {command.busy ? 'Saving…' : action === 'cancel' ? 'Confirm cancellation' : 'Confirm new time'}
        </Action>
        <Action tone="secondary" type="button" disabled={command.busy} onClick={() => { setAction(undefined); setSelected([]); }}>Keep appointment</Action>
      </div>
    </form>}
  </>;
}
