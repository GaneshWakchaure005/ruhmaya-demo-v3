import { z } from 'zod';
import { BookingError, day, minute } from './contracts.js';
import type { Calendar, InstructorSchedule, Interval, Purchase, Schedule } from './contracts.js';
import type { BookingData } from './store.js';

const zoneSchema = z.string().max(100).regex(/^[A-Za-z][A-Za-z0-9_+\-/]*$/).refine(zone => {
  try { new Intl.DateTimeFormat('en', { timeZone: zone }); return true; }
  catch { return false; }
});

const hoursSchema = z.array(z.object({
  weekday: z.number().int().min(0).max(6),
  startMinute: z.number().int().min(0).max(1439),
  endMinute: z.number().int().min(1).max(1440),
}).refine(hours => hours.endMinute > hours.startMinute)).max(50);

export const scheduleSchema = z.object({
  zone: zoneSchema,
  stepMinutes: z.number().int().min(5).max(120),
  noticeMinutes: z.number().int().min(0).max(180 * 1440),
  horizonDays: z.number().int().min(1).max(180),
  hours: hoursSchema,
});

const instantOrMs = z.union([
  z.number().int().safe(),
  z.iso.datetime({ offset: true }).transform(value => Date.parse(value)),
]);

export const instructorScheduleSchema = z.strictObject({
  active: z.boolean(),
  zone: zoneSchema.optional(),
  hours: hoursSchema.optional(),
  blocked: z.array(z.strictObject({
    start: instantOrMs,
    end: instantOrMs,
    reason: z.string().trim().min(1).max(200).optional(),
  }).refine(interval => interval.end > interval.start)).max(200).default([]),
});

const weekdays = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

export const overlaps = (a: Interval, b: Interval) => a.start < b.end && a.end > b.start;

export function slotHoldDeadline(purchase: Purchase) {
  if (purchase.holdsSlot) return Math.min(purchase.holdUntil ?? purchase.expiresAt, purchase.expiresAt);
}

export async function getSchedule(data: BookingData) {
  const schedule = await data.get('schedule', 'business');
  if (!schedule) throw new BookingError(503, 'booking_schedule_unconfigured');
  return schedule;
}

export function slotChecker(schedule: Schedule, now: number) {
  const formatter = new Intl.DateTimeFormat('en', {
    timeZone: schedule.zone, weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  });
  const local = new Map<number, { weekday: number; minuteOfDay: number }>();
  function localMinute(time: number) {
    let parts = local.get(time);
    if (!parts) {
      const fields = formatter.formatToParts(time);
      const get = (key: string) => fields.find(field => field.type === key)?.value ?? '';
      parts = { weekday: weekdays.indexOf(get('weekday')), minuteOfDay: Number(get('hour')) * 60 + Number(get('minute')) };
      local.set(time, parts);
    }
    return parts;
  }
  return ({ start, end }: Interval) => {
    if (!Number.isSafeInteger(start) || start % minute || end <= start ||
      start < now + schedule.noticeMinutes * minute || end > now + schedule.horizonDays * day) return false;
    const first = localMinute(start);
    return schedule.hours.some(hours => {
      if (first.weekday !== hours.weekday || first.minuteOfDay < hours.startMinute ||
        first.minuteOfDay >= hours.endMinute || (first.minuteOfDay - hours.startMinute) % schedule.stepMinutes) return false;
      // Check wall-clock minutes across daylight-saving changes and midnight.
      for (let instant = start + minute; instant < end; instant += minute) {
        const part = localMinute(instant);
        if (part.weekday !== hours.weekday || part.minuteOfDay < hours.startMinute || part.minuteOfDay >= hours.endMinute) return false;
      }
      return true;
    });
  };
}

export function instructorSlotChecker(schedule: Schedule, instructor: InstructorSchedule | undefined) {
  if (!instructor) return () => true;
  if (!instructor.active) return () => false;
  const hours = instructor.hours;
  const zone = instructor.zone ?? schedule.zone;
  return (slot: Interval) => {
    if (instructor.blocked.some(block => overlaps(slot, block))) return false;
    if (!hours) return true;
    // Check that the entire slot falls within one of the instructor's working-hour windows.
    return slotFitsHours(zone, hours, slot);
  };
}

function slotFitsHours(zone: string, windows: { weekday: number; startMinute: number; endMinute: number }[], { start, end }: Interval) {
  const formatter = new Intl.DateTimeFormat('en', {
    timeZone: zone, weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  });
  const localMinute = (time: number) => {
    const fields = formatter.formatToParts(time);
    const get = (key: string) => fields.find(field => field.type === key)?.value ?? '';
    return { weekday: weekdays.indexOf(get('weekday')), minuteOfDay: Number(get('hour')) * 60 + Number(get('minute')) };
  };
  const first = localMinute(start);
  return windows.some(hours => {
    if (first.weekday !== hours.weekday || first.minuteOfDay < hours.startMinute || first.minuteOfDay >= hours.endMinute) return false;
    for (let instant = start + minute; instant < end; instant += minute) {
      const part = localMinute(instant);
      if (part.weekday !== hours.weekday || part.minuteOfDay < hours.startMinute || part.minuteOfDay >= hours.endMinute) return false;
    }
    return true;
  });
}

export async function localConflicts(data: BookingData, range: Interval, now: number,
  options: { excludeSessionId?: string; excludePurchaseId?: string } = {}) {
  const sessions = (await data.find('sessions', {
    status: { $in: ['confirmed', 'awaiting_payment', 'confirmation_pending'] },
    start: { $lt: range.end }, end: { $gt: range.start },
  })).filter(session => session._id !== options.excludeSessionId && session.purchaseId !== options.excludePurchaseId);
  const pending = [...new Set(sessions.filter(session => session.status !== 'confirmed').map(session => session.purchaseId))];
  if (!pending.length) return sessions;
  const purchases = await data.find('purchases', { _id: { $in: pending }, holdsSlot: true });
  const holds = new Set(purchases.filter(purchase => purchase.unpaidClosedAt === undefined &&
    ((purchase.holdUntil ?? purchase.expiresAt) > now && purchase.expiresAt > now || purchase.confirmAt !== undefined)).map(purchase => purchase._id));
  return sessions.filter(session => session.status === 'confirmed' || holds.has(session.purchaseId));
}

export async function syncedCalendarConflicts(
  data: BookingData,
  range: Interval,
  options: { excludeEventId?: string; excludeSessionId?: string } = {},
) {
  const events = await data.find('calendarEvents', { start: { $lt: range.end }, end: { $gt: range.start } });
  return events
    .filter(event =>
      event.status !== 'cancelled' &&
      event.transparency !== 'transparent' &&
      event.eventId !== options.excludeEventId &&
      (!options.excludeSessionId || event.sessionId !== options.excludeSessionId),
    )
    .map(event => ({ start: event.start, end: event.end }));
}

export async function calendarBusy(calendar: Calendar, interval: Interval, excludeEventId?: string) {
  try {
    const busy = await calendar.busy(interval, excludeEventId);
    if (!busy.every(item => Number.isFinite(item.start) && Number.isFinite(item.end) && item.start < item.end)) {
      throw new Error('Invalid busy interval');
    }
    return busy;
  } catch {
    throw new BookingError(503, 'calendar_availability_unavailable');
  }
}
