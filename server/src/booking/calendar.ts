import { randomUUID } from 'node:crypto';
import { BookingError, day, minute, purchaseTarget, requireAccess } from './contracts.js';
import type {
  Appointment, BookingDependencies, CalendarInput, CalendarResult, CalendarSyncItem,
  CalendarSyncState, ExternalCalendarEvent, Interval,
} from './contracts.js';
import type { BookingData, BookingStore } from './store.js';
import { Email } from './email.js';
import { getPurchase } from './payments.js';

const leaseMs = 2 * minute;
const defaultSyncIntervalMs = minute;

function eventDocId(calendarId: string, eventId: string) {
  return calendarId + ':' + eventId;
}

function safeCalendarError(error: unknown) {
  if (error instanceof Error && /^[A-Za-z0-9 _.-]{1,120}$/.test(error.message)) return error.message;
  return 'calendar_sync_failed';
}

export class CalendarSync<P> {
  private readonly now: () => number;
  private readonly calendarId: string;
  private readonly syncIntervalMs: number;
  private pullInProgress: Promise<CalendarSyncState> | undefined;

  constructor(private readonly store: BookingStore, private readonly deps: BookingDependencies<P>, private readonly email: Email<P>) {
    this.now = deps.now ?? Date.now;
    this.calendarId = deps.calendar.calendarId ?? 'default';
    this.syncIntervalMs = deps.calendarSyncIntervalMs ?? defaultSyncIntervalMs;
  }

  async retry(principal: P, sessionId: string) {
    const session = await this.store.get('sessions', sessionId);
    if (!session) throw new BookingError(404, 'session_not_found');
    const purchase = await getPurchase(this.store, session.purchaseId);
    await requireAccess(this.deps.access, principal, 'staff:calendar', purchaseTarget(purchase, sessionId));
    await this.store.transaction(async data => {
      const current = await data.get('sessions', sessionId);
      if (this.deps.calendar.syncEnabled === false || !current ||
        !['confirmed', 'cancelled'].includes(current.status) || current.calendar.event === 'not_requested') {
        throw new BookingError(409, 'calendar_retry_unavailable');
      }
      const calendar = current.calendar;
      if (calendar.lease && calendar.lease.expiresAt > this.now()) throw new BookingError(409, 'calendar_sync_in_progress');
      if (current.status === 'confirmed' && calendar.failure === 'conference_failed') {
        // Google ignores a reused request ID after a terminal conference failure.
        calendar.conferenceRequestId = randomUUID();
        calendar.meet = 'pending';
      }
      calendar.dueAt = this.now();
      await data.put('sessions', current);
    });
    this.deps.onWorkQueued?.();
  }

  async syncNow(principal: P) {
    await requireAccess(this.deps.access, principal, 'staff:calendar');
    if (!this.deps.calendar.listEvents) throw new BookingError(503, 'calendar_sync_unsupported');
    const state = await this.pullEvents(true);
    if (state.status === 'failed') {
      throw new BookingError(503, 'calendar_availability_unavailable', { reason: state.lastError });
    }
    return state;
  }

  async readSync(principal: P, range?: Interval) {
    await requireAccess(this.deps.access, principal, 'staff:list');
    const state = await this.store.get('calendarSync', this.calendarId);
    const now = this.now();
    const window = range ?? { start: now - day, end: now + 30 * day };
    const stored = await this.store.find('calendarEvents', {
      calendarId: this.calendarId,
      start: { $lt: window.end },
      end: { $gt: window.start },
    }, { sort: { start: 1 }, limit: 250 });
    const isOwner = await this.deps.access.allows(principal, 'staff:calendar', {});
    const events = stored
      .filter(event => event.status !== 'cancelled')
      .map(event => ({
        eventId: event.eventId,
        start: new Date(event.start).toISOString(),
        end: new Date(event.end).toISOString(),
        timeZone: event.timeZone,
        status: event.status,
        transparency: event.transparency,
        allDay: event.allDay,
        summary: isOwner ? event.summary : event.sessionId ? 'Booked appointment' : 'Calendar event',
        meetUrl: isOwner ? event.meetUrl : undefined,
        isBooking: Boolean(event.sessionId),
        sessionId: isOwner ? event.sessionId : undefined,
        syncedAt: new Date(event.syncedAt).toISOString(),
      }));
    return {
      connected: Boolean(this.deps.calendar.listEvents),
      calendarId: this.calendarId,
      sync: state ?? {
        _id: this.calendarId,
        calendarId: this.calendarId,
        status: 'idle' as const,
        eventCount: events.length,
      },
      events,
    };
  }

  async pullEvents(force = false): Promise<CalendarSyncState> {
    if (!this.deps.calendar.listEvents) {
      return { _id: this.calendarId, calendarId: this.calendarId, status: 'idle', eventCount: 0 };
    }
    if (this.pullInProgress) return this.pullInProgress;
    const run = this.executePull(force).finally(() => {
      if (this.pullInProgress === run) this.pullInProgress = undefined;
    });
    this.pullInProgress = run;
    return run;
  }

  private async executePull(force: boolean): Promise<CalendarSyncState> {
    const startedAt = this.now();
    const existingState = await this.store.get('calendarSync', this.calendarId);
    if (!force && existingState?.lastAttemptAt !== undefined && startedAt - existingState.lastAttemptAt < this.syncIntervalMs) {
      return existingState;
    }

    const schedule = await this.store.get('schedule', 'business');
    const horizonDays = schedule?.horizonDays ?? 45;
    const windowStart = startedAt - day;
    const windowEnd = startedAt + horizonDays * day;

    const collected: CalendarSyncItem[] = [];
    let calendarTimeZone = schedule?.zone;
    try {
      let pageToken: string | undefined;
      const visited = new Set<string>();
      do {
        const page = await this.deps.calendar.listEvents!({
          timeMin: windowStart,
          timeMax: windowEnd,
          singleEvents: true,
          showDeleted: true,
          pageToken,
        });
        calendarTimeZone = page.timeZone || calendarTimeZone;
        collected.push(...page.items);
        pageToken = page.nextPageToken;
        if (pageToken && visited.has(pageToken)) throw new Error('Repeated Google Calendar page');
        if (pageToken) visited.add(pageToken);
      } while (pageToken);
    } catch (error) {
      const failedCount = (await this.store.find('calendarEvents', { calendarId: this.calendarId, status: { $ne: 'cancelled' } })).length;
      const failedState: CalendarSyncState = {
        ...existingState,
        _id: this.calendarId,
        calendarId: this.calendarId,
        timeZone: calendarTimeZone,
        status: 'failed',
        lastAttemptAt: startedAt,
        lastError: safeCalendarError(error),
        eventCount: failedCount,
      };
      await this.store.put('calendarSync', failedState);
      return failedState;
    }

    const syncedAt = this.now();
    let queuedRestore = false;
    const nextState = await this.store.transaction(async data => {
      const previous = await data.find('calendarEvents', { calendarId: this.calendarId });
      const activeIds = new Set<string>();

      for (const item of collected) {
        const docId = eventDocId(this.calendarId, item.eventId);
        if (item.status === 'cancelled' || item.start === undefined || item.end === undefined || item.end <= item.start) {
          await deleteOrCancel(data, docId, syncedAt);
          if (item.sessionId && await this.reconcileMissingSessionEvent(data, item.sessionId, syncedAt)) {
            queuedRestore = true;
          }
          continue;
        }
        activeIds.add(docId);
        const record: ExternalCalendarEvent = {
          _id: docId,
          calendarId: this.calendarId,
          eventId: item.eventId,
          sessionId: item.sessionId,
          bookingRevision: item.bookingRevision,
          status: item.status,
          transparency: item.transparency,
          allDay: item.allDay,
          start: item.start,
          end: item.end,
          timeZone: item.timeZone,
          summary: item.summary,
          meetUrl: item.meetUrl,
          etag: item.etag,
          updatedAt: item.updatedAt,
          syncedAt,
        };
        await data.put('calendarEvents', record);

        if (item.sessionId && await this.reconcileSessionEvent(data, item, syncedAt)) {
          queuedRestore = true;
        }
      }

      for (const old of previous) {
        if (activeIds.has(old._id)) continue;
        // Remove stale entries inside the scanned window that are no longer present in Google Calendar.
        if (old.start < windowEnd && old.end > windowStart) {
          await deleteOrCancel(data, old._id, syncedAt);
          if (old.sessionId && await this.reconcileMissingSessionEvent(data, old.sessionId, syncedAt)) {
            queuedRestore = true;
          }
        }
      }

      const remaining = (await data.find('calendarEvents', { calendarId: this.calendarId }))
        .filter(event => event.status !== 'cancelled').length;
      const state: CalendarSyncState = {
        _id: this.calendarId,
        calendarId: this.calendarId,
        timeZone: calendarTimeZone,
        status: 'ok',
        windowStart,
        windowEnd,
        lastAttemptAt: startedAt,
        lastSyncedAt: syncedAt,
        eventCount: remaining,
      };
      await data.put('calendarSync', state);
      return state;
    });
    if (queuedRestore) this.deps.onWorkQueued?.();
    return nextState;
  }

  private async reconcileSessionEvent(data: BookingData, item: CalendarSyncItem, syncedAt: number) {
    if (!item.sessionId) return false;
    const session = await data.get('sessions', item.sessionId);
    if (!session || session.status !== 'confirmed') return false;
    const hasLease = session.calendar.lease && session.calendar.lease.expiresAt > syncedAt;
    if (hasLease) return false;

    let changed = false;
    let queued = false;
    if (item.meetUrl && safeJoinUrl(item.meetUrl) && (session.calendar.meet !== 'ready' || session.calendar.joinUrl !== item.meetUrl)) {
      if (session.calendar.event === 'ready' || session.calendar.event === 'pending') {
        const oldUrl = session.calendar.joinUrl;
        session.calendar.event = 'ready';
        session.calendar.meet = 'ready';
        session.calendar.joinUrl = item.meetUrl;
        delete session.calendar.failure;
        delete session.calendar.dueAt;
        changed = true;
        if (item.meetUrl !== oldUrl) {
          const purchase = await getPurchase(data, session.purchaseId);
          await this.queueMeetNotices(data, purchase, session);
        }
      }
    }

    // If a confirmed RUHMAYA appointment was moved externally in Google Calendar, queue push sync to restore the authoritative time.
    if (session.calendar.event === 'ready' && (item.start !== session.start || item.end !== session.end || item.timeZone !== session.zone)) {
      session.calendar.event = 'pending';
      session.calendar.dueAt = syncedAt;
      changed = true;
      queued = true;
    }
    if (changed) await data.put('sessions', session);
    return queued;
  }

  private async reconcileMissingSessionEvent(data: BookingData, sessionId: string, syncedAt: number) {
    const session = await data.get('sessions', sessionId);
    if (!session || session.status !== 'confirmed' || session.calendar.event !== 'ready') return false;
    if (session.calendar.lease && session.calendar.lease.expiresAt > syncedAt) return false;
    session.calendar.event = 'pending';
    session.calendar.dueAt = syncedAt;
    await data.put('sessions', session);
    return true;
  }

  private async queueMeetNotices(data: BookingData, purchase: Awaited<ReturnType<typeof getPurchase>>, session: Appointment) {
    const { joinUrl } = session.calendar;
    if (!joinUrl) return;
    await this.email.queueNotice(data, purchase, session, 'confirmation', true);
    await this.email.queueNotice(data, purchase, session, 'rescheduled', true);
    const existing = await data.find('email', {
      'booking.sessionId': session._id, 'booking.revision': session.revision,
      'booking.kind': { $in: ['confirmation', 'rescheduled', 'meet_ready'] },
      status: { $in: ['queued', 'sending', 'accepted', 'delivered'] },
    });
    const alreadyHasLink = new Set(existing.filter(mail => mail.text.includes(joinUrl)).map(mail => mail.to));
    await this.email.queueNotice(data, purchase, session, 'meet_ready', false, alreadyHasLink);
    await this.email.queueNotice(data, purchase, session, 'reminder');
  }

  async runDue() {
    if (this.deps.calendar.syncEnabled === false) return;
    const due = await this.store.find('sessions', { 'calendar.dueAt': { $lte: this.now() } }, {
      sort: { 'calendar.dueAt': 1 }, limit: 50,
    });
    for (const session of due) await this.sync(session._id);
    if (this.deps.calendar.listEvents) {
      await this.pullEvents(false).catch(() => {});
    }
  }

  private async sync(sessionId: string) {
    const id = randomUUID();
    const claimed = await this.store.transaction(async data => {
      const session = await data.get('sessions', sessionId);
      if (!session || session.calendar.dueAt === undefined || session.calendar.dueAt > this.now() ||
        (session.calendar.lease && session.calendar.lease.expiresAt > this.now())) return;
      const purchase = await getPurchase(data, session.purchaseId);
      session.calendar.dueAt = this.now() + leaseMs;
      session.calendar.lease = { id, expiresAt: session.calendar.dueAt };
      await data.put('sessions', session);
      return { session, purchase };
    });
    if (!claimed) return;
    const { session, purchase } = claimed;
    const { calendar } = session;
    let result: CalendarResult | undefined;
    let failure = false;
    const input: CalendarInput = {
      sessionId, eventId: calendar.eventId, conferenceRequestId: calendar.conferenceRequestId,
      start: session.start, end: session.end, zone: session.zone,
      serviceName: purchase.service.name, online: purchase.service.online, revision: session.revision,
    };
    try {
      if (session.status === 'cancelled') await this.deps.calendar.cancel(input);
      else {
        result = await this.deps.calendar.sync(input);
        if (result.meet === 'ready' && !safeJoinUrl(result.joinUrl)) throw new Error('Invalid joining URL');
      }
    } catch { failure = true; }
    await this.store.transaction(async data => {
      const current = await data.get('sessions', sessionId);
      if (!current || current.calendar.lease?.id !== id) return;
      const state = current.calendar;
      delete state.lease;
      if (current.revision !== session.revision || state.conferenceRequestId !== calendar.conferenceRequestId) {
        state.dueAt = this.now();
      } else if (failure) {
        state.event = 'failed';
        state.failure = 'calendar_sync_failed';
        state.dueAt = this.now() + minute;
      } else if (session.status === 'cancelled') {
        state.event = 'cancelled';
        state.meet = 'cancelled';
        state.appliedRevision = current.revision;
        delete state.joinUrl;
        delete state.failure;
        delete state.dueAt;
        await deleteOrCancel(data, eventDocId(this.calendarId, state.eventId), this.now());
      } else if (result) {
        const oldUrl = state.joinUrl;
        state.event = 'ready';
        state.appliedRevision = current.revision;
        state.meet = result.meet;
        state.joinUrl = result.meet === 'ready' ? result.joinUrl : undefined;
        state.failure = result.meet === 'failed' ? 'conference_failed' : undefined;
        state.dueAt = result.meet === 'pending' ? this.now() + minute : undefined;
        await data.put('calendarEvents', {
          _id: eventDocId(this.calendarId, state.eventId),
          calendarId: this.calendarId,
          eventId: state.eventId,
          instructorId: current.instructorId,
          sessionId: current._id,
          bookingRevision: current.revision,
          status: 'confirmed',
          transparency: 'opaque',
          allDay: false,
          start: current.start,
          end: current.end,
          timeZone: current.zone,
          summary: purchase.service.name,
          meetUrl: state.joinUrl,
          syncedAt: this.now(),
        });
        if (state.joinUrl && state.joinUrl !== oldUrl) {
          await this.queueMeetNotices(data, purchase, current);
        }
      }
      await data.put('sessions', current);
    });
  }
}

async function deleteOrCancel(data: BookingData, id: string, syncedAt: number) {
  if (data.remove) {
    await data.remove('calendarEvents', id);
    return;
  }
  const existing = await data.get('calendarEvents', id);
  if (existing) {
    await data.put('calendarEvents', { ...existing, status: 'cancelled', syncedAt });
  }
}

function safeJoinUrl(value: string) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && url.hostname === 'meet.google.com' && !url.username && !url.password;
  } catch { return false; }
}
