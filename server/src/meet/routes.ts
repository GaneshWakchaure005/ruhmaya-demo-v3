import { Router } from 'express';
import { BookingError } from '../booking/contracts.js';
import type { Booking } from '../booking/booking.js';
import type { Principal } from '../ruhmaya/access.js';
import type { FeatureServices, RuhmayaFeature } from '../ruhmaya/app.js';
import { forbidden, missing, Problem, uuid } from '../ruhmaya/http.js';
import type { MeetConfig } from './config.js';
import { createGoogleMeet } from './google-meet.js';
import type { ExpectedParticipants, RecordingConferenceRoster, RecordingRoster } from './google-meet.js';
import { meetingPresence } from './presence.js';

type BookingReader = Pick<Booking<Principal | undefined>, 'meeting'>;
export type ReadRecordingRoster = (principal: Principal, sessionId: string) => Promise<RecordingRoster & Partial<RecordingConferenceRoster>>;

export function createMeetPresenceFeature(
  host: Pick<FeatureServices, 'access' | 'principal'>,
  config: MeetConfig,
  booking?: BookingReader,
  readParticipants?: (clientId: string, instructorId: string) => Promise<ExpectedParticipants | undefined>
): RuhmayaFeature & { readRecordingRoster?: ReadRecordingRoster; readManualRecordingRoster?: () => Promise<RecordingConferenceRoster> } {
  const google = createGoogleMeet(config.credentials);
  const router = Router();
  const { manual } = config;
  if (manual) {
    router.get('/test/presence', async (req, res) => {
      await host.access.require(host.principal(req), 'management');
      res.json(meetingPresence(await google.participantSessions(manual.link, manual.expected)));
    });
  }

  let readRecordingRoster: ReadRecordingRoster | undefined;
  if (booking) {
    const readTarget = async (principal: Principal, sessionId: string) => {
      let meeting;
      try {
        meeting = await booking.meeting(principal, sessionId);
      } catch (error) {
        if (error instanceof BookingError && error.status === 404) throw missing();
        if (error instanceof BookingError && error.status === 403) throw forbidden();
        throw error;
      }
      if (!meeting.clientId || !meeting.joinUrl) {
        throw new Problem(409, 'MEET_SESSION_NOT_READY', 'This appointment needs a client and a ready Meet link.');
      }
      const { record } = await host.access.require(principal, 'booking:read', { clientId: meeting.clientId, sessionId });
      const expected = record?.assignmentId && record.instructorId && readParticipants
        ? await readParticipants(meeting.clientId, record.instructorId).catch(() => {
          throw new Problem(503, 'MEET_IDENTITIES_UNAVAILABLE', 'Verified Google accounts are temporarily unavailable.');
        }) : undefined;
      if (!record?.assignmentId || !expected) {
        throw new Problem(409, 'MEET_IDENTITIES_UNAVAILABLE', 'Verify the Google accounts for the client and assigned instructor.');
      }
      return { link: meeting.joinUrl, assignmentId: record.assignmentId, expected };
    };

    const read = async <T>(principal: Principal, sessionId: string, lookup: (link: string, expected: ExpectedParticipants) => Promise<T>) => {
      const target = await readTarget(principal, sessionId);
      const result = await lookup(target.link, target.expected);
      const current = await readTarget(principal, sessionId);
      if (target.link !== current.link || target.assignmentId !== current.assignmentId ||
          target.expected.client !== current.expected.client || target.expected.instructor !== current.expected.instructor) {
        throw new Problem(409, 'MEET_SESSION_CHANGED', 'The meeting, assignment or verified participants changed. Check presence again.');
      }
      return result;
    };
    readRecordingRoster = (principal, sessionId) => read(principal, sessionId, google.recordingRoster);
    router.get('/sessions/:sessionId/presence', async (req, res) => {
      const sessions = await read(host.principal(req), uuid.parse(req.params.sessionId), google.participantSessions);
      res.json(meetingPresence(sessions));
    });
  }
  return {
    owner: { path: '/meet', router },
    readRecordingRoster,
    readManualRecordingRoster: manual && (() => google.recordingRoster(manual.link, manual.expected))
  };
}
