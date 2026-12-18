import { mountRecordingRoutes } from '../recordings/routes.js';
import type { RecordingStorage } from '../recordings/storage.js';
import { randomUUID } from 'node:crypto';
import express from 'express';
import { z } from 'zod';
import { BookingError } from '../booking/contracts.js';
import type { Booking } from '../booking/booking.js';
import type { RecordingConferenceRoster, RecordingRoster } from '../meet/google-meet.js';
import type { ReadRecordingRoster } from '../meet/routes.js';
import type { DirectPrincipal, Principal } from '../ruhmaya/access.js';
import type { FeatureServices, RuhmayaFeature } from '../ruhmaya/app.js';
import { forbidden, missing, Problem, uuid } from '../ruhmaya/http.js';
import { Records } from '../ruhmaya/records.js';
import type { ConsentScope } from './store.js';
import { RecordingConsentStore } from './store.js';

type Host = Pick<FeatureServices, 'access' | 'principal'>;
type BookingReader = Pick<Booking<Principal | undefined>, 'session'>;
type ConsentRecord = Awaited<ReturnType<RecordingConsentStore['read']>>;

const consentInput = z.strictObject({ consent: z.boolean() });
const json = express.json({ limit: '16kb', strict: true });
const pending = { status: 'pending', grantedAt: null, withdrawnAt: null } as const;
const bothGranted = (record: ConsentRecord) => record?.client?.status === 'granted' && record.instructor?.status === 'granted';

function statusView(sessionId: string, record: ConsentRecord, roster: RecordingRoster | null) {
  return {
    sessionId,
    client: record?.client ?? pending,
    instructor: record?.instructor ?? pending,
    bothConnected: roster?.bothConnected ?? null,
    hasUnexpectedParticipant: roster?.hasUnexpectedParticipant ?? null,
    canRecord: roster?.bothConnected === true && !roster.hasUnexpectedParticipant && bothGranted(record)
  };
}

async function availableRoster<T extends RecordingRoster>(read: () => Promise<T>) {
  try {
    return await read();
  } catch (error) {
    if (!(error instanceof Problem) || ![404, 409, 502, 503].includes(error.status)) throw error;
    return null;
  }
}

export function createManualRecordingConsentFeature(host: Host, readRoster: () => Promise<RecordingConferenceRoster>, storage?: RecordingStorage): RuhmayaFeature {
  const scope: ConsentScope = {
    sessionId: randomUUID(), clientId: randomUUID(), instructorId: randomUUID(), assignmentId: randomUUID()
  };
  const store = new RecordingConsentStore(new Records());
  const role = z.enum(['client', 'instructor']);
  const router = express.Router();

  async function status(alwaysCheckRoster: boolean) {
    let record = await store.read(scope);
    let roster: RecordingConferenceRoster | null = null;
    if (alwaysCheckRoster || bothGranted(record)) {
      roster = await availableRoster(readRoster);
      record = await store.read(scope);
    }
    return {
      ...statusView(scope.sessionId, record, roster),
      conferenceId: roster?.conferenceId ?? null,
      clientConnected: roster?.clientConnected ?? null,
      instructorConnected: roster?.instructorConnected ?? null
    };
  }

  mountRecordingRoutes(router, '/test', storage, async req => {
    const p = host.principal(req);
    await host.access.require(p, 'management');
    if (p.kind !== 'staff' || p.role !== 'owner') throw forbidden();
    return { actor: p.id, scope };
  }, () => status(true), true);
  router.put('/test/:role', json, async (req, res) => {
    await host.access.require(host.principal(req), 'management');
    const boundSession = req.get('X-Recording-Consent-Session');
    if (boundSession !== undefined && boundSession !== scope.sessionId) throw new Problem(409, 'SESSION_CHANGED', 'The manual test session changed.');
    const { consent } = consentInput.parse(req.body);
    await store.set(scope, role.parse(req.params.role), consent, boundSession !== undefined && consent);
    res.json(await status(false));
  });
  return { owner: { path: '/recording-consent', router } };
}

export function createRecordingConsentFeature(
  host: Host, booking: BookingReader, store: RecordingConsentStore, readRecordingRoster?: ReadRecordingRoster, storage?: RecordingStorage
): RuhmayaFeature {
  async function target(principal: Principal, sessionId: string) {
    if (principal.kind === 'delegated') throw forbidden();
    let session;
    try {
      session = await booking.session(principal, sessionId);
    } catch (error) {
      if (error instanceof BookingError && error.status === 404) throw missing();
      if (error instanceof BookingError && error.status === 403) throw forbidden();
      throw error;
    }
    if (!session.clientId) throw missing();
    const access = await host.access.require(principal, 'booking:read', { clientId: session.clientId, sessionId });
    if (!access.record) throw missing();
    const { instructorId, assignmentId } = access.record;
    const scope: ConsentScope | undefined = instructorId && assignmentId
      ? { clientId: session.clientId, sessionId, instructorId, assignmentId } : undefined;
    return { scope, session, principal };
  }

  function recorderContext({ principal, scope, session }: Awaited<ReturnType<typeof target>>) {
    if (scope && session.status === 'confirmed' && principal.kind === 'staff' &&
        principal.role === 'instructor' && principal.id === scope.instructorId) return { actor: principal.id, scope };
  }

  async function consentStatus(current: Awaited<ReturnType<typeof target>>) {
    const { principal, scope, session } = current;
    let record = scope ? await store.read(scope) : null;
    if (!scope || !bothGranted(record) || session.status !== 'confirmed' || !readRecordingRoster) {
      return { ...statusView(session.sessionId, record, null), recorderAvailable: !!storage && !!readRecordingRoster && !!recorderContext(current) };
    }

    let roster = await availableRoster(() => readRecordingRoster(principal, session.sessionId));

    // Consent or the appointment may have changed during the Google request.
    const latest = await target(principal, session.sessionId);
    record = latest.scope ? await store.read(latest.scope) : null;
    if (latest.scope?.assignmentId !== scope.assignmentId || latest.session.revision !== session.revision ||
      latest.session.status !== 'confirmed') roster = null;
    return { ...statusView(session.sessionId, record, roster), recorderAvailable: !!storage && !!recorderContext(latest) };
  }

  function consentRole(principal: DirectPrincipal, scope: ConsentScope) {
    if (principal.kind === 'client' && principal.id === scope.clientId) return 'client';
    if (principal.kind === 'staff' && principal.role === 'instructor' && principal.id === scope.instructorId) return 'instructor';
    throw forbidden();
  }

  const router = express.Router();
  const path = '/sessions/:sessionId';
  router.get(path, async (req, res) => {
    res.json(await consentStatus(await target(host.principal(req), uuid.parse(req.params.sessionId))));
  });
  router.put(path, json, async (req, res) => {
    const { consent } = consentInput.parse(req.body);
    const { principal, scope, session } = await target(host.principal(req), uuid.parse(req.params.sessionId));
    if (principal.kind === 'staff' && principal.role === 'owner') throw forbidden();
    if (!scope || (consent && session.status !== 'confirmed')) {
      throw new Problem(409, 'CONSENT_SESSION_NOT_READY', 'Recording consent requires a confirmed appointment and an assigned instructor.');
    }
    await store.set(scope, consentRole(principal, scope), consent);
    res.json(await consentStatus(await target(principal, session.sessionId)));
  });
  if (storage && readRecordingRoster) {
    mountRecordingRoutes(router, path + '/recorder', storage, async req => {
      const context = recorderContext(await target(host.principal(req), uuid.parse(req.params.sessionId)));
      if (!context) throw forbidden();
      return context;
    }, async (req, { scope }) => {
      const principal = host.principal(req);
      const before = await target(principal, scope.sessionId);
      let roster = await availableRoster(() => readRecordingRoster(principal, scope.sessionId));
      const current = await target(principal, scope.sessionId);
      if (current.scope?.assignmentId !== scope.assignmentId || current.session.status !== 'confirmed' ||
          current.session.revision !== before.session.revision) roster = null;
      return { ...statusView(scope.sessionId, await store.read(scope), roster),
        conferenceId: roster?.conferenceId ?? null, clientConnected: roster?.clientConnected ?? null,
        instructorConnected: roster?.instructorConnected ?? null };
    });
  }
  const mount = { path: '/recording-consent', router };
  return { owner: mount, client: mount };
}
