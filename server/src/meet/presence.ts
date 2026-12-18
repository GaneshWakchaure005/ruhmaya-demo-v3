import type { ParticipantSession } from './google-meet.js';

type Presence = {
  status: 'not_joined' | 'present' | 'left';
  joinedAt: string | null;
  leftAt: string | null;
  reconnections: number;
};

function participantPresence(sessions: ParticipantSession[]): Presence {
  const sorted = sessions.map(({ startTime, endTime }) => ({
    start: Date.parse(startTime), end: endTime ? Date.parse(endTime) : Infinity
  })).sort((a, b) => a.start - b.start);
  let last;
  let reconnections = 0;
  for (const interval of sorted) {
    // Multiple devices can keep the same person continuously connected.
    if (last && interval.start <= last.end) {
      last.end = Math.max(last.end, interval.end);
      continue;
    }
    if (last) reconnections++;
    last = interval;
  }
  if (!last) return { status: 'not_joined', joinedAt: null, leftAt: null, reconnections };
  const joinedAt = new Date(last.start).toISOString();
  if (last.end === Infinity) return { status: 'present', joinedAt, leftAt: null, reconnections };
  return { status: 'left', joinedAt, leftAt: new Date(last.end).toISOString(), reconnections };
}

export function meetingPresence(sessions?: { client: ParticipantSession[]; instructor: ParticipantSession[] }) {
  if (!sessions) return { conferenceActive: false, bothConnected: false, client: null, instructor: null };
  const client = participantPresence(sessions.client);
  const instructor = participantPresence(sessions.instructor);
  return { conferenceActive: true, bothConnected: client.status === 'present' && instructor.status === 'present', client, instructor };
}
