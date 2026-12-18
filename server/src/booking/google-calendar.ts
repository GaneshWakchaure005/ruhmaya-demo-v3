import { z } from 'zod';
import { day } from './contracts.js';
import type { Calendar, CalendarInput, CalendarListOptions, CalendarResult, CalendarSyncItem, CalendarSyncPage, Interval } from './contracts.js';

const api = 'https://www.googleapis.com/calendar/v3';
export class CalendarApiError extends Error {
  constructor(readonly status: number, readonly code: string, readonly retryable: boolean) {
    super(code);
  }
}

const eventSchema = z.object({
  id: z.string(),
  etag: z.string().optional(),
  status: z.string().optional(),
  summary: z.string().optional(),
  updated: z.string().optional(),
  hangoutLink: z.string().optional(),
  extendedProperties: z.object({ private: z.record(z.string(), z.string()).optional() }).optional(),
  start: z.object({ date: z.iso.date().optional(), dateTime: z.string().optional(), timeZone: z.string().optional() }).optional(),
  end: z.object({ date: z.iso.date().optional(), dateTime: z.string().optional(), timeZone: z.string().optional() }).optional(),
  conferenceData: z.object({
    createRequest: z.object({
      requestId: z.string().optional(),
      status: z.object({ statusCode: z.string().optional() }).optional(),
    }).optional(),
    entryPoints: z.array(z.object({ entryPointType: z.string(), uri: z.string() })).optional(),
  }).optional(),
});
type GoogleEvent = z.infer<typeof eventSchema>;

const eventTime = z.object({ date: z.iso.date().optional(), dateTime: z.string().optional(), timeZone: z.string().optional() });
const eventPage = z.object({
  accessRole: z.enum(['owner', 'writer', 'reader', 'freeBusyReader']).optional(),
  timeZone: z.string(),
  items: z.array(z.object({
    id: z.string(),
    etag: z.string().optional(),
    status: z.string().optional(),
    transparency: z.string().optional(),
    summary: z.string().optional(),
    updated: z.string().optional(),
    hangoutLink: z.string().optional(),
    extendedProperties: z.object({ private: z.record(z.string(), z.string()).optional() }).optional(),
    start: eventTime.optional(),
    end: eventTime.optional(),
    conferenceData: eventSchema.shape.conferenceData,
  })),
  nextPageToken: z.string().optional(),
  nextSyncToken: z.string().optional(),
});
const offsetDateTime = z.iso.datetime({ offset: true });
const localDateTime = z.iso.datetime({ local: true });

function wallClock(zone: string) {
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: zone, calendar: 'iso8601', numberingSystem: 'latn',
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  });
  return (instant: number) => {
    const parts = Object.fromEntries(formatter.formatToParts(instant).map(part => [part.type, part.value]));
    return Date.parse(parts.year + '-' + parts.month + '-' + parts.day + 'T' +
      parts.hour + ':' + parts.minute + ':' + parts.second + '.000Z') + (instant % 1000 + 1000) % 1000;
  };
}

function allDayBoundary(date: string, wallTime: ReturnType<typeof wallClock>) {
  const midnight = Date.parse(date + 'T00:00:00Z');
  let first = midnight - day;
  let last = midnight + day;
  // The date can start after midnight when the clock moves forward.
  while (first < last) {
    const middle = Math.floor((first + last) / 2);
    if (wallTime(middle) < midnight) first = middle + 1;
    else last = middle;
  }
  return first;
}

function timedBoundary(value: string, zone: string | undefined, edge: 'start' | 'end') {
  if (offsetDateTime.safeParse(value).success) return Date.parse(value);
  if (!zone || !localDateTime.safeParse(value).success) throw new Error('Invalid Google Calendar event time');
  const local = Date.parse(value + 'Z');
  const wallTime = wallClock(zone);
  const matches = [local - day, local, local + day].map(time => local - (wallTime(time) - time))
    .filter(time => wallTime(time) === local);
  if (!matches.length) throw new Error('Invalid Google Calendar event time');
  // Cover both occurrences of an ambiguous wall time during a clock change.
  return edge === 'start' ? Math.min(...matches) : Math.max(...matches);
}

function busyInterval(event: z.infer<typeof eventPage>['items'][number], zone: string): Interval {
  if (event.start?.date && event.end?.date) {
    const wallTime = wallClock(zone);
    return { start: allDayBoundary(event.start.date, wallTime), end: allDayBoundary(event.end.date, wallTime) };
  }
  if (event.start?.dateTime && event.end?.dateTime) return {
    start: timedBoundary(event.start.dateTime, event.start.timeZone, 'start'),
    end: timedBoundary(event.end.dateTime, event.end.timeZone, 'end'),
  };
  throw new Error('Google Calendar returned an event without usable times');
}

export type GoogleCalendarOptions = {
  calendarId: string;
  /** Provide a refreshable OAuth access token authorised for the business calendar. */
  accessToken(signal: AbortSignal, rejectedToken?: string): Promise<string>;
  fetch?: typeof fetch;
  retryDelay?(ms: number, signal: AbortSignal): Promise<void>;
};

function discard(response: Response) {
  void response.body?.cancel().catch(() => {});
}

function defaultWait(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    if (signal.aborted) { reject(signal.reason); return; }
    const onAbort = () => { clearTimeout(timer); reject(signal.reason); };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

function retryDelayMs(response: Response, attempt: number) {
  const header = response.headers.get('retry-after')?.trim();
  if (header && /^\d+$/.test(header)) {
    return Math.min(3_000, Math.max(50, Number(header) * 1000));
  }
  return Math.min(2_000, 200 * 2 ** attempt);
}

async function isRateLimited403(response: Response) {
  try {
    const body = await response.clone().json() as { error?: { errors?: { reason?: string }[] } };
    const reasons = body?.error?.errors?.map(entry => entry.reason) ?? [];
    return reasons.some(reason => reason === 'rateLimitExceeded' || reason === 'userRateLimitExceeded');
  } catch {
    return false;
  }
}

export function createGoogleCalendar(options: GoogleCalendarOptions): Calendar {
  if (!options.calendarId.trim()) throw new Error('Google Calendar ID is required');
  const transport = options.fetch ?? fetch;
  const wait = options.retryDelay ?? defaultWait;
  const events = '/calendars/' + encodeURIComponent(options.calendarId) + '/events';
  const conferenceVersion = '?conferenceDataVersion=1';

  async function sendOnce(path: string, method: string, signal: AbortSignal, token: string, body?: unknown, etag?: string) {
    return transport(api + path, {
      method, signal, redirect: 'error',
      headers: {
        Authorization: 'Bearer ' + token,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...(etag ? { 'If-Match': etag } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  }

  async function request(path: string, method: string, signal: AbortSignal, body?: unknown, etag?: string) {
    let token = await options.accessToken(signal);
    if (!token) throw new CalendarApiError(401, 'calendar_token_unavailable', false);

    let refreshedOn401 = false;
    const isReadRequest = method === 'GET' || path === '/freeBusy';
    for (let attempt = 0; attempt < 3; attempt++) {
      let response: Response;
      try {
        response = await sendOnce(path, method, signal, token, body, etag);
      } catch (error) {
        if (!isReadRequest || signal.aborted || attempt === 2) throw error;
        await wait(200 * 2 ** attempt, signal);
        continue;
      }

      if (response.status === 401 && !refreshedOn401) {
        discard(response);
        refreshedOn401 = true;
        token = await options.accessToken(signal, token);
        if (!token) throw new CalendarApiError(401, 'calendar_token_unavailable', false);
        continue;
      }

      const transient = response.status === 429 || response.status >= 500 ||
        (response.status === 403 && await isRateLimited403(response));
      if (transient) {
        const delay = retryDelayMs(response, attempt);
        discard(response);
        if (attempt < 2) {
          await wait(delay, signal);
          continue;
        }
        throw new CalendarApiError(response.status, response.status === 429 ? 'calendar_rate_limited' : 'calendar_unavailable', true);
      }

      return response;
    }
    throw new CalendarApiError(503, 'calendar_unavailable', true);
  }

  async function lookup(input: CalendarInput, signal: AbortSignal, allowCancelledOwned = false) {
    const response = await request(events + '/' + encodeURIComponent(input.eventId), 'GET', signal);
    if (response.status === 404 || response.status === 410) {
      discard(response);
      return;
    }
    const event = eventSchema.parse(await json(response));
    const properties = event.extendedProperties?.private;
    if (event.status === 'cancelled') {
      if (allowCancelledOwned && event.id === input.eventId && properties?.ruhmayaSessionId === input.sessionId && event.etag) {
        return event;
      }
      return;
    }
    if (event.id !== input.eventId || properties?.ruhmayaSessionId !== input.sessionId || !event.etag) {
      throw new Error('Google Calendar event ownership could not be verified');
    }
    return event;
  }

  return {
    calendarId: options.calendarId,

    async busy(range, excludeEventId) {
      const signal = AbortSignal.timeout(12_000);
      const bounds = { timeMin: new Date(range.start).toISOString(), timeMax: new Date(range.end).toISOString() };
      if (excludeEventId) {
        // FreeBusy does not identify events. Expand recurring events and omit only this session's own event.
        const intervals: Interval[] = [];
        let pageToken: string | undefined;
        const visited = new Set<string>();
        do {
          const query = new URLSearchParams({ ...bounds, singleEvents: 'true', showDeleted: 'false', maxResults: '250' });
          if (pageToken) query.set('pageToken', pageToken);
          const response = await request(events + '?' + query.toString(), 'GET', signal);
          const page = eventPage.parse(await json(response));
          if (page.accessRole && !['owner', 'writer'].includes(page.accessRole)) {
            throw new CalendarApiError(403, 'calendar_write_access_required', false);
          }
          for (const event of page.items) {
            if (event.id === excludeEventId || event.status === 'cancelled' || event.transparency === 'transparent') continue;
            const interval = busyInterval(event, page.timeZone);
            if (interval.end <= interval.start) throw new Error('Google Calendar returned an invalid busy interval');
            intervals.push(interval);
          }
          pageToken = page.nextPageToken;
          if (pageToken && visited.has(pageToken)) throw new Error('Repeated Google Calendar page');
          if (pageToken) visited.add(pageToken);
        } while (pageToken);
        return intervals;
      }

      const response = await request('/freeBusy', 'POST', signal, { ...bounds, items: [{ id: options.calendarId }] });
      const calendars = z.object({
        calendars: z.record(z.string(), z.object({
          busy: z.array(z.object({ start: z.iso.datetime({ offset: true }), end: z.iso.datetime({ offset: true }) })).optional(),
          errors: z.array(z.unknown()).optional(),
        })),
      }).parse(await json(response));
      const calendar = calendars.calendars[options.calendarId];
      if (!calendar?.busy || calendar.errors?.length) throw new Error('Google Calendar availability unavailable');
      return calendar.busy.map(item => ({ start: Date.parse(item.start), end: Date.parse(item.end) }));
    },

    async listEvents(listOptions: CalendarListOptions): Promise<CalendarSyncPage> {
      const signal = AbortSignal.timeout(15_000);
      const query = new URLSearchParams({ maxResults: '250' });
      if (listOptions.syncToken) {
        query.set('syncToken', listOptions.syncToken);
      } else {
        if (listOptions.singleEvents ?? true) query.set('singleEvents', 'true');
        query.set('showDeleted', listOptions.showDeleted === false ? 'false' : 'true');
        if (listOptions.timeMin !== undefined) query.set('timeMin', new Date(listOptions.timeMin).toISOString());
        if (listOptions.timeMax !== undefined) query.set('timeMax', new Date(listOptions.timeMax).toISOString());
      }
      if (listOptions.pageToken) query.set('pageToken', listOptions.pageToken);
      const response = await request(events + '?' + query.toString(), 'GET', signal);
      if (response.status === 410) {
        discard(response);
        throw new CalendarApiError(410, 'calendar_sync_token_expired', false);
      }
      const page = eventPage.parse(await json(response));
      const items: CalendarSyncItem[] = [];
      for (const item of page.items) {
        const status = item.status === 'cancelled' ? 'cancelled' : item.status === 'tentative' ? 'tentative' : 'confirmed';
        const transparency = item.transparency === 'transparent' ? 'transparent' : 'opaque';
        const allDay = Boolean(item.start?.date && item.end?.date);
        let interval: Interval | undefined;
        if (item.start?.date && item.end?.date || item.start?.dateTime && item.end?.dateTime) {
          interval = busyInterval(item, page.timeZone);
        } else if (status !== 'cancelled') {
          throw new Error('Google Calendar returned an event without usable times');
        }
        const revisionRaw = item.extendedProperties?.private?.bookingRevision;
        const bookingRevision = revisionRaw !== undefined && /^\d+$/.test(revisionRaw) ? Number(revisionRaw) : undefined;
        const updatedAt = item.updated ? Date.parse(item.updated) : undefined;
        items.push({
          eventId: item.id,
          status,
          transparency,
          allDay,
          start: interval?.start,
          end: interval?.end,
          timeZone: item.start?.timeZone ?? page.timeZone,
          summary: item.summary,
          meetUrl: conferenceLink(item),
          etag: item.etag,
          updatedAt: Number.isFinite(updatedAt) ? updatedAt : undefined,
          sessionId: item.extendedProperties?.private?.ruhmayaSessionId,
          bookingRevision,
        });
      }
      return {
        calendarId: options.calendarId,
        timeZone: page.timeZone,
        items,
        nextPageToken: page.nextPageToken,
        nextSyncToken: page.nextSyncToken,
      };
    },

    async sync(input) {
      const signal = AbortSignal.timeout(15_000);
      let event = await lookup(input, signal, true);
      const body = {
        summary: input.serviceName, visibility: 'private', transparency: 'opaque', status: 'confirmed',
        start: { dateTime: new Date(input.start).toISOString(), timeZone: input.zone },
        end: { dateTime: new Date(input.end).toISOString(), timeZone: input.zone },
        extendedProperties: { private: { ruhmayaSessionId: input.sessionId, bookingRevision: String(input.revision) } },
      };
      const conferenceData = input.online ? {
        createRequest: {
          requestId: input.conferenceRequestId, conferenceSolutionKey: { type: 'hangoutsMeet' },
        },
      } : undefined;
      if (!event) {
        const response = await request(events + conferenceVersion, 'POST', signal, { ...body, id: input.eventId, conferenceData });
        if (response.status !== 409) return meeting(eventSchema.parse(await json(response)), input);
        discard(response);
        event = await lookup(input, signal, true);
        if (!event) throw new Error('Google Calendar event not yet visible');
      }
      const patchEvent = async (target: GoogleEvent): Promise<GoogleEvent> => {
        const revision = Number(target.extendedProperties?.private?.bookingRevision);
        if (!Number.isSafeInteger(revision) || revision > input.revision) throw new Error('Google Calendar revision superseded');
        const oldRequest = target.conferenceData?.createRequest?.requestId;
        const needsConference = input.online && oldRequest !== input.conferenceRequestId &&
          (oldRequest !== undefined || !conferenceLink(target));
        if (target.status === 'cancelled' || revision < input.revision || needsConference ||
          Date.parse(target.start?.dateTime ?? '') !== input.start ||
          Date.parse(target.end?.dateTime ?? '') !== input.end || target.start?.timeZone !== input.zone ||
          target.end?.timeZone !== input.zone) {
          const response = await request(events + '/' + encodeURIComponent(input.eventId) + conferenceVersion, 'PATCH', signal,
            needsConference ? { ...body, conferenceData } : body, target.etag);
          if (response.status === 412) {
            discard(response);
            const refreshed = await lookup(input, signal, true);
            if (!refreshed) throw new CalendarApiError(412, 'calendar_etag_conflict', true);
            const retryResponse = await request(events + '/' + encodeURIComponent(input.eventId) + conferenceVersion, 'PATCH', signal,
              needsConference ? { ...body, conferenceData } : body, refreshed.etag);
            return eventSchema.parse(await json(retryResponse));
          }
          return eventSchema.parse(await json(response));
        }
        return target;
      };
      event = await patchEvent(event);
      return meeting(event, input);
    },

    async cancel(input) {
      const signal = AbortSignal.timeout(15_000);
      const event = await lookup(input, signal);
      if (!event) return;
      const response = await request(events + '/' + encodeURIComponent(input.eventId), 'DELETE', signal, undefined, event.etag);
      if (!response.ok && response.status !== 404 && response.status !== 410) {
        discard(response);
        throw new CalendarApiError(response.status, 'calendar_cancellation_failed', response.status >= 500 || response.status === 429);
      }
      discard(response);
    },
  };
}

function safeMeetLink(uri?: string) {
  if (!uri) return undefined;
  try {
    const parsed = new URL(uri);
    if (parsed.protocol === 'https:' && parsed.hostname === 'meet.google.com' && !parsed.username && !parsed.password) {
      return parsed.href;
    }
  } catch {
    return undefined;
  }
}

function conferenceLink(event: GoogleEvent) {
  const entry = event.conferenceData?.entryPoints?.find(point => point.entryPointType === 'video');
  return safeMeetLink(entry?.uri) ?? safeMeetLink(event.hangoutLink);
}

function meeting(event: GoogleEvent, input: CalendarInput): CalendarResult {
  if (event.id !== input.eventId) throw new Error('Google Calendar returned an unexpected event');
  if (!input.online) return { meet: 'not_requested' };
  const joinUrl = conferenceLink(event);
  if (joinUrl) return { meet: 'ready', joinUrl };
  return { meet: event.conferenceData?.createRequest?.status?.statusCode === 'failure' ? 'failed' : 'pending' };
}

async function json(response: Response): Promise<unknown> {
  if (!response.ok) {
    discard(response);
    throw new CalendarApiError(response.status, 'calendar_request_failed', response.status === 429 || response.status >= 500);
  }
  return response.json();
}
