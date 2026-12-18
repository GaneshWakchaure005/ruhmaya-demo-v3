import { z } from 'zod';
import { Problem } from '../ruhmaya/http.js';

export const googleUserId = z.string().regex(/^users\/[A-Za-z0-9_-]+$/);
const conferenceName = z.string().regex(/^conferenceRecords\/[A-Za-z0-9_-]+$/);
const participantName = z.string().regex(/^conferenceRecords\/[A-Za-z0-9_-]+\/participants\/[A-Za-z0-9_-]+$/);
const timestamp = z.iso.datetime({ offset: true });
const space = z.object({
  name: z.string().regex(/^spaces\/[A-Za-z0-9_-]+$/),
  activeConference: z.object({ conferenceRecord: conferenceName }).optional()
});
const participant = z.object({ name: participantName, signedinUser: z.object({ user: googleUserId }).optional() });
const session = z.object({ startTime: timestamp, endTime: timestamp.optional() })
  .refine(value => !value.endTime || Date.parse(value.endTime) >= Date.parse(value.startTime));
const participantPage = z.object({ participants: z.array(participant).optional(), nextPageToken: z.string().optional() })
  .transform(({ participants, nextPageToken }) => ({ items: participants, nextPageToken }));
const sessionPage = z.object({ participantSessions: z.array(session).optional(), nextPageToken: z.string().optional() })
  .transform(({ participantSessions, nextPageToken }) => ({ items: participantSessions, nextPageToken }));
const tokenResponse = z.object({
  access_token: z.string().regex(/^[\x21-\x7e]+$/),
  expires_in: z.number().int().positive().max(Number.MAX_SAFE_INTEGER / 1000)
});

export type MeetCredentials = { clientId: string; clientSecret: string; refreshToken: string };
export type ParticipantSession = z.infer<typeof session>;
export type ExpectedParticipants = { client: string; instructor: string };
export type RecordingRoster = { bothConnected: boolean; hasUnexpectedParticipant: boolean };
export type RecordingConferenceRoster = RecordingRoster & {
  conferenceId: string | null;
  clientConnected: boolean;
  instructorConnected: boolean;
};

type Token = { value: string; expiresAt: number };
const api = 'https://meet.googleapis.com/v2/';
const timeoutMs = 10_000;

export function meetingCode(link: string) {
  const url = URL.parse(link);
  if (url?.origin === 'https://meet.google.com' && !url.username && !url.password) {
    const code = /^\/([a-z]{3}-[a-z]{4}-[a-z]{3})\/?$/i.exec(url.pathname)?.[1];
    if (code) return code.toLowerCase();
  }
}

const providerError = () => new Problem(502, 'MEET_API_ERROR', 'Google Meet could not verify participant presence.');
const providerUnavailable = () => new Problem(503, 'MEET_API_UNAVAILABLE', 'Google Meet is temporarily unavailable.');

function discard(response: Response) {
  void response.body?.cancel().catch(() => {});
}

function checkResponse(response: Response, failure: () => Problem) {
  if (response.ok) return;
  discard(response);
  if (response.status === 429 || response.status >= 500) throw providerUnavailable();
  throw failure();
}

async function parse<T>(response: Response, schema: z.ZodType<T>, failure: () => Problem) {
  try {
    return schema.parse(await response.json());
  } catch (error) {
    if (error instanceof Error && ['AbortError', 'TimeoutError'].includes(error.name)) throw providerUnavailable();
    throw failure();
  }
}

export function createGoogleMeet(credentials: MeetCredentials, transport = fetch, now = Date.now) {
  let cachedToken: Token | undefined;
  let refreshInProgress: Promise<Token> | undefined;

  async function send(url: string, init: RequestInit) {
    try {
      return await transport(url, { ...init, redirect: 'error' });
    } catch {
      throw providerUnavailable();
    }
  }

  async function refresh() {
    const failure = () => new Problem(502, 'MEET_OAUTH_ERROR', 'Google Meet authorization needs attention.');
    const startedAt = now();
    const response = await send('https://oauth2.googleapis.com/token', {
      method: 'POST', signal: AbortSignal.timeout(timeoutMs),
      body: new URLSearchParams({
        client_id: credentials.clientId,
        client_secret: credentials.clientSecret,
        refresh_token: credentials.refreshToken,
        grant_type: 'refresh_token'
      })
    });
    checkResponse(response, failure);
    const data = await parse(response, tokenResponse, failure);
    const lifetime = data.expires_in * 1000;
    return cachedToken = { value: data.access_token, expiresAt: startedAt + lifetime - Math.min(30_000, lifetime / 2) };
  }

  async function accessToken(rejected?: Token) {
    if (rejected && cachedToken === rejected) cachedToken = undefined;
    if (cachedToken && now() < cachedToken.expiresAt) return cachedToken;
    return refreshInProgress ??= refresh().finally(() => { refreshInProgress = undefined; });
  }

  async function get<T>(path: string, schema: z.ZodType<T>, signal: AbortSignal, spaceLookup = false) {
    const request = (token: Token) => send(api + path, { signal, headers: { Authorization: 'Bearer ' + token.value } });
    const token = await accessToken();
    let response = await request(token);
    if (response.status === 401) {
      discard(response);
      const replacement = await accessToken(token);
      response = await request(replacement);
      if (response.status === 401 && cachedToken === replacement) cachedToken = undefined;
    }
    if (spaceLookup && response.status === 404) {
      discard(response);
      throw new Problem(404, 'MEET_SPACE_NOT_FOUND', 'Google Meet could not find the meeting.');
    }
    checkResponse(response, providerError);
    return parse(response, schema, providerError);
  }

  async function list<T>(
    path: string, schema: z.ZodType<{ items?: T[]; nextPageToken?: string }>, signal: AbortSignal, filter?: string
  ) {
    const items: T[] = [];
    const seen = new Set<string>();
    const query = new URLSearchParams();
    if (filter) query.set('filter', filter);
    let pageToken: string | undefined;
    do {
      if (pageToken) query.set('pageToken', pageToken);
      const page = await get(path + (query.size ? '?' + query : ''), schema, signal);
      items.push(...(page.items ?? []));
      pageToken = page.nextPageToken;
      if (pageToken && seen.has(pageToken)) throw providerError();
      if (pageToken) seen.add(pageToken);
    } while (pageToken);
    return items;
  }

  async function activeConference(link: string, signal: AbortSignal) {
    const code = meetingCode(link);
    if (!code) throw new Problem(409, 'MEET_LINK_INVALID', 'This session needs a valid Google Meet link.');
    const meeting = await get('spaces/' + code, space, signal, true);
    return meeting.activeConference?.conferenceRecord;
  }

  return {
    async participantSessions(link: string, expected: ExpectedParticipants) {
      const signal = AbortSignal.timeout(timeoutMs);
      const conference = await activeConference(link, signal);
      if (!conference) return;

      const participants = await list(conference + '/participants', participantPage, signal);
      async function sessions(user: string) {
        const matches = participants.filter(value => value.signedinUser?.user === user);
        const results = await Promise.all(matches.map(value => {
          if (!value.name.startsWith(conference + '/participants/')) throw providerError();
          return list(value.name + '/participantSessions', sessionPage, signal);
        }));
        return results.flat();
      }
      const [client, instructor] = await Promise.all([sessions(expected.client), sessions(expected.instructor)]);
      return { client, instructor };
    },

    async recordingRoster(link: string, expected: ExpectedParticipants): Promise<RecordingConferenceRoster> {
      const signal = AbortSignal.timeout(timeoutMs);
      const conference = await activeConference(link, signal);
      if (!conference) {
        return { conferenceId: null, clientConnected: false, instructorConnected: false, bothConnected: false, hasUnexpectedParticipant: false };
      }

      const path = conference + '/participants';
      const participants = await list(path, participantPage, signal, 'latest_end_time IS NULL');
      const users = new Set(participants.map(value => {
        if (!value.name.startsWith(path + '/')) throw providerError();
        return value.signedinUser?.user;
      }));
      const clientConnected = users.has(expected.client);
      const instructorConnected = users.has(expected.instructor);
      return {
        conferenceId: conference,
        clientConnected,
        instructorConnected,
        bothConnected: clientConnected && instructorConnected,
        hasUnexpectedParticipant: [...users].some(user => user !== expected.client && user !== expected.instructor)
      };
    }
  };
}
