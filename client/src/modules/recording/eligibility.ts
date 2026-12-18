import type { StorageGrant } from './storage.ts';
export const pollIntervalMs = 2_000;
export const requestTimeoutMs = 5_000;
export const eligibilityMaxAgeMs = 8_000;

type Decision = { status: 'pending' | 'granted' | 'withdrawn'; withdrawnAt: number | null };
export type Eligibility = {
  storage?: StorageGrant;
  sessionId: string;
  conferenceId: string | null;
  client: Decision;
  instructor: Decision;
  clientConnected: boolean | null;
  instructorConnected: boolean | null;
  bothConnected: boolean | null;
  hasUnexpectedParticipant: boolean | null;
  canRecord: boolean;
};
export type StopState = 'stopped' | 'discarded' | 'error';

function validDecision(decision: Decision | undefined) {
  return (decision?.status === 'pending' || decision?.status === 'granted' || decision?.status === 'withdrawn') &&
    (decision.withdrawnAt === null || Number.isFinite(decision.withdrawnAt));
}

function bothGranted(status: Eligibility) {
  return status.client.status === 'granted' && status.instructor.status === 'granted';
}

function readEligibility(status: Eligibility | null) {
  if (!status || typeof status.sessionId !== 'string' || !status.sessionId ||
      !validDecision(status.client) || !validDecision(status.instructor)) {
    throw new Error('Invalid eligibility response.');
  }
  const attendance = [status.clientConnected, status.instructorConnected, status.hasUnexpectedParticipant];
  const rosterKnown = attendance.every(value => typeof value === 'boolean');
  const hasConference = typeof status.conferenceId === 'string' && status.conferenceId.length > 0;
  const eligible = bothGranted(status) && status.bothConnected === true && status.hasUnexpectedParticipant === false;
  if ((!rosterKnown && !attendance.every(value => value === null)) ||
      (status.conferenceId !== null && (!hasConference || !rosterKnown)) ||
      (!hasConference && attendance.some(value => value === true)) ||
      status.bothConnected !== (rosterKnown ? status.clientConnected && status.instructorConnected : null) ||
      status.canRecord !== eligible) {
    throw new Error('Invalid eligibility response.');
  }
  return status;
}

function withdrew(before: Decision, after: Decision) {
  return before.withdrawnAt !== after.withdrawnAt || (before.status !== 'withdrawn' && after.status === 'withdrawn');
}

function waitingMessage(status: Eligibility) {
  if (status.hasUnexpectedParticipant) return 'An unexpected participant is present. Waiting for only the configured instructor and client Google accounts.';
  if (!bothGranted(status)) {
    const clientGranted = status.client.status === 'granted';
    const instructorGranted = status.instructor.status === 'granted';
    const roles = clientGranted ? 'the instructor’s' : instructorGranted ? 'the client’s' : 'both participants’';
    const consent = `Waiting for ${roles} recording consent.`;
    if (!status.clientConnected) return consent + ' The client is absent.';
    if (!status.instructorConnected) return consent + ' The instructor is absent.';
    return consent;
  }
  if (!status.conferenceId) return 'Waiting for the Meet call to start.';
  const role = status.clientConnected ? 'instructor' : 'client';
  return `Waiting for the ${role} to join with their configured Google account.`;
}

function expired(since: number, limit: number) {
  const age = Date.now() - since;
  return age < 0 || age >= limit;
}

export function monitorEligibility(endpoint: string, { onEligible, onWaiting, onStop }: {
  onEligible: () => void;
  onWaiting: (message: string, status: Eligibility) => void;
  onStop: (message: string, state: StopState) => void;
}) {
  const booked = endpoint.endsWith('/recorder');
  let previous: Eligibility | undefined;
  let checkedSince: number | undefined;
  let request: AbortController | undefined;
  let pollTimer: ReturnType<typeof setTimeout> | undefined;
  let requestTimer: ReturnType<typeof setTimeout> | undefined;
  let expiryTimer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;

  function stop() {
    stopped = true;
    clearTimeout(pollTimer);
    clearTimeout(requestTimer);
    clearTimeout(expiryTimer);
    request?.abort();
  }

  function end(message: string, state: StopState = 'error') {
    if (stopped) return;
    stop();
    onStop(message, state);
  }

  function expire() {
    end('Recording eligibility expired.');
  }

  function checkExpiry() {
    if (checkedSince !== undefined && expired(checkedSince, eligibilityMaxAgeMs)) expire();
    return !stopped;
  }

  function verify(status: Eligibility) {
    if (previous && previous.sessionId !== status.sessionId) {
      end(booked ? 'The appointment changed.' : 'The development test session changed.');
    } else if (previous && (withdrew(previous.client, status.client) || withdrew(previous.instructor, status.instructor) ||
        (previous.canRecord && !bothGranted(status)))) {
      end('Recording consent was withdrawn.', 'discarded');
    } else if (status.bothConnected === null) {
      end('Meet participant eligibility could not be verified.');
    } else if (previous?.canRecord && status.hasUnexpectedParticipant) {
      end('An unexpected participant joined the Meet call.', 'discarded');
    } else if (!status.conferenceId) {
      if (booked && !previous?.conferenceId) return;
      end(previous ? 'The Meet call ended. Capture stopped.' : 'No active test Meet call. Join the configured Meet call before enabling capture.', 'stopped');
    } else if (previous?.conferenceId && previous.conferenceId !== status.conferenceId) {
      end('The active Meet conference changed.', 'discarded');
    } else if (!status.clientConnected && !status.instructorConnected && !status.hasUnexpectedParticipant) {
      if (booked && !previous?.clientConnected && !previous?.instructorConnected) return;
      end('No one is connected to the Meet call. Capture stopped.', 'stopped');
    } else if (previous?.canRecord && !status.canRecord) {
      const role = status.clientConnected ? 'instructor' : 'client';
      end(`The ${role} left the Meet call.`, 'stopped');
    }
  }

  async function poll() {
    if (!checkExpiry()) return;
    // Bound the age of the lookup from when it began, including Google and network latency.
    const sentAt = Date.now();
    request = new AbortController();
    const timeout = () => end('The eligibility check timed out.');
    requestTimer = setTimeout(timeout, requestTimeoutMs);

    try {
      const response = await fetch(endpoint, { cache: 'no-store', credentials: 'same-origin', headers: { 'X-Recording-Ticket': previous?.storage?.ticket ?? 'new' }, redirect: 'error', signal: request.signal });
      if (response.status === 401 || response.status === 403) {
        end(endpoint.endsWith('/test') ? 'Sign in as the development test owner to verify eligibility.' : 'Sign in as the assigned instructor to verify eligibility.');
        return;
      }
      if (response.status === 404) return end('Recording is unavailable for this session. Check the recording configuration.');
      if (!response.ok) throw new Error('Eligibility request failed.');
      const status = readEligibility(await response.json());
      if (!checkExpiry()) return;
      if (expired(sentAt, requestTimeoutMs)) return timeout();
      verify(status);
      if (stopped) return;

      if (booked && status.canRecord && !status.storage?.ticket) return end('Private recording storage could not authorize this take.');
      if (previous?.storage?.ticket && status.storage?.ticket !== previous.storage.ticket) return end('Server recording eligibility expired.');
      const wasEligible = previous?.canRecord;
      previous = status;
      checkedSince = sentAt;
      clearTimeout(expiryTimer);
      expiryTimer = setTimeout(expire, sentAt + eligibilityMaxAgeMs - Date.now());
      if (!status.canRecord) onWaiting(waitingMessage(status), status);
      else if (!wasEligible) onEligible();
      if (!stopped) pollTimer = setTimeout(poll, pollIntervalMs);
    } catch {
      end('Recording eligibility could not be verified.');
    } finally {
      clearTimeout(requestTimer);
      request = undefined;
    }
  }

  queueMicrotask(() => { void poll(); });
  return { stop, checkExpiry, grant: () => previous?.storage, canRecord: () => checkExpiry() && previous?.canRecord === true };
}
