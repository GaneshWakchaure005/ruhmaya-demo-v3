import type { Db } from 'mongodb';
import { logger } from '../brainer/observe.js';
import type { Brainer } from '../brainer/index.js';
import type { FeatureServices, RuhmayaFeature } from '../ruhmaya/app.js';
import { Assistants } from './assistants.js';
import type { Access, Booking, PublicContent, SummarySources, UserContext } from './contracts.js';
import { FollowUps } from './follow-ups.js';
import type { FollowUpDependencies, FollowUp, FollowUpRecords } from './follow-ups.js';
import { createAladinRouter } from './http.js';
import type { ResolveCaller } from './http.js';
import { AladinModel } from './model.js';
import type { InferencePolicy } from './model.js';
import { userContext } from './ruhmaya.js';
import { MongoRecords } from './store.js';
import type { Records } from './store.js';
import { Summaries } from './summaries.js';
import type { SummaryRecord } from './summaries.js';

export { createAladinRouter } from './http.js';
export { bookingConfirmationSource, bookingFollowUpEmail, bookingSessionAccess, catalogueContent, userContext } from './ruhmaya.js';
export type { BookingFollowUpEmail } from './ruhmaya.js';
export type { Access, Booking, PublicContent, SummarySources, UserContext } from './contracts.js';
export type { FollowUpDependencies, Rule, Trigger } from './follow-ups.js';

interface Options {
  brainer: Brainer;
  inferencePolicy: InferencePolicy;
  resolveCaller: ResolveCaller;
  access: Access;
  context: UserContext;
  booking: Booking;
  publicContent: PublicContent;
  sources: SummarySources;
  followUpDependencies: FollowUpDependencies;
}
type Stores = { summaries: Records<SummaryRecord>; followUps: FollowUpRecords };

export function createAladinServices(options: Options, stores: Stores, now = Date.now) {
  const model = new AladinModel(options.brainer, options.inferencePolicy);
  const assistants = new Assistants(model, options.access, options.context, options.booking, options.publicContent);
  const summaries = new Summaries(model, options.access, options.sources, stores.summaries, now);
  const followUps = new FollowUps(model, options.access, stores.followUps, options.followUpDependencies, now);
  const router = createAladinRouter({ assistants, summaries, followUps }, options.resolveCaller);
  return { router, assistants, summaries, followUps };
}

export async function createAladin(database: Db, options: Options, now = Date.now) {
  const summaries = new MongoRecords(database.collection<SummaryRecord>('aladin_summaries'));
  const collection = database.collection<FollowUp>('aladin_follow_ups');
  await Promise.all([
    collection.createIndex({ readyAt: 1 }, { sparse: true }),
    collection.createIndex({ 'trigger.clientId': 1, 'trigger.sessionId': 1, updatedAt: -1 })
  ]);
  const records = new MongoRecords(collection);
  return createAladinServices(options, {
    summaries,
    followUps: {
      get: id => records.get(id),
      save: (row, revision) => records.save(row, revision),
      due: now => collection.find({ readyAt: { $lte: now }, state: { $in: ['pending', 'preparing', 'dispatching'] } })
        .sort({ readyAt: 1 }).limit(25).toArray(),
      forSession: (clientId, sessionId) => collection.find({ 'trigger.clientId': clientId, 'trigger.sessionId': sessionId })
        .sort({ updatedAt: -1 }).limit(100).toArray()
    }
  }, now);
}

type ConfirmationSource = (followUps: FollowUps) => Promise<void>;

export function startFollowUpWorker(followUps: FollowUps, intervalMs = 30_000, confirmations?: ConfirmationSource) {
  let active: Promise<unknown> | undefined;
  const tick = () => {
    active ??= Promise.resolve().then(() => confirmations?.(followUps)).catch(() => {
      logger.warn({ event: 'aladin_booking_confirmation_retry_pending' });
    }).then(() => followUps.runDue()).then(results => {
      if (results.some(result => result.status === 'rejected')) logger.warn({ event: 'aladin_follow_up_retry_pending' });
    }).catch(() => logger.warn({ event: 'aladin_follow_up_worker_failed' })).finally(() => { active = undefined; });
  };
  const timer = setInterval(tick, intervalMs);
  timer.unref();
  tick();
  return async () => {
    clearInterval(timer);
    await active;
  };
}

export function aladinFeature(options: {
  aladin: ReturnType<typeof createAladinServices>; resolveCaller: ResolveCaller; runFollowUps?: boolean;
  confirmations?: ConfirmationSource; pollMs?: number;
}): RuhmayaFeature {
  const { aladin, resolveCaller } = options;
  return {
    public: { path: '/aladin', router: createAladinRouter(aladin, resolveCaller, 'public') },
    client: { path: '/aladin', router: createAladinRouter(aladin, resolveCaller, 'client') },
    owner: { path: '/aladin', router: createAladinRouter(aladin, resolveCaller, 'owner') },
    history: {
      summaries: aladin.summaries.forHistory.bind(aladin.summaries),
      followUps: aladin.followUps.forHistory.bind(aladin.followUps)
    },
    close: options.runFollowUps ? startFollowUpWorker(aladin.followUps, options.pollMs, options.confirmations) : undefined
  };
}

export async function createRuhmayaAladinFeature(
  services: FeatureServices,
  options: Omit<Options, 'brainer' | 'resolveCaller' | 'context'> & {
    runFollowUps?: boolean; confirmations?: ConfirmationSource; pollMs?: number; now?: () => number;
  }
): Promise<RuhmayaFeature> {
  if (!services.db) throw new Error('Aladin requires the application MongoDB database');
  const resolveCaller: ResolveCaller = req => {
    const principal = services.principal(req);
    return principal.kind === 'delegated' ? undefined : principal;
  };
  const aladin = await createAladin(services.db, {
    ...options, brainer: services.brainer, resolveCaller, context: userContext(services.context, services.catalogue)
  }, options.now);
  return aladinFeature({ ...options, aladin, resolveCaller });
}
