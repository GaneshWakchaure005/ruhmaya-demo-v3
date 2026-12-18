import express from 'express';
import type { Request, RequestHandler, Router } from 'express';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { logger } from '../brainer/observe.js';
import { createBrainerManagement } from '../brainer/embed.js';
import type { BrainerManagement } from '../brainer/embed.js';
import { Access } from './access.js';
import type { Action, Client, DirectPrincipal, Principal } from './access.js';
import { bookingConfirmationSource, bookingFollowUpEmail, bookingSessionAccess, createRuhmayaAladinFeature } from '../aladin/index.js';
import type { BookingFollowUpEmail } from '../aladin/index.js';
import { createRuhmayaBookingFeature } from '../booking/ruhmaya.js';
import type { RuhmayaBookingOptions } from '../booking/ruhmaya.js';
import { createCalendarTokenProvider, loadCalendarConfig } from '../booking/calendar-config.js';
import { createGoogleCalendar } from '../booking/google-calendar.js';
import { loadLinkConfig } from '../google-account/provider.js';
import { openGoogleAccounts } from '../google-account/routes.js';
import { loadMeetConfig } from '../meet/config.js';
import { createMeetPresenceFeature } from '../meet/routes.js';
import { openRecordingStorage } from '../recordings/storage.js';
import { createManualRecordingConsentFeature, createRecordingConsentFeature } from '../recording-consent/routes.js';
import { RecordingConsentStore } from '../recording-consent/store.js';
import { Catalogue, offerId, offerOf, programmeId, programmeOf } from './catalogue.js';
import { BusinessSettingsStore, paymentQrUrl, qrLimit } from './business-settings.js';
import type { BusinessSettings } from './business-settings.js';
import { Chat } from './chat.js';
import { UserContext } from './history.js';
import type { HistorySources } from './history.js';
import { checkOrigin, forbidden, handleError, id, missing, Problem, unauthenticated, uuid } from './http.js';
import { Records } from './records.js';
import { loadStaffAccounts, StaffSessions } from './staff.js';
import { loadSubmissionPolicy, Submissions } from './submissions.js';
import type { SubmissionEmail } from './submissions.js';

type ClientAction = Extract<Action, 'history:read' | 'preference:write' | 'chat:read' | 'chat:send' | 'booking:read' | 'booking:change' | 'summary:read' | 'followup:read'>;
export interface ApprovedClientAccess {
  authenticate(req: Request): Promise<Client | undefined>;
  actions: readonly ClientAction[];
  browser?: { signInPath: string; signInBeforeIntake?: boolean; signOutPath?: string };
}

export interface FeatureServices {
  db: BrainerManagement['database'];
  brainer: BrainerManagement['brainer'];
  access: Access;
  catalogue: Catalogue;
  submissions: Submissions;
  context: UserContext;
  chat: Chat;
  businessSettings?(): Promise<BusinessSettings>;
  principal(req: Request): Principal;
}

type FeatureMount = { path: string; router: Router };
export interface RuhmayaFeature {
  public?: FeatureMount;
  callbacks?: FeatureMount;
  owner?: FeatureMount;
  client?: FeatureMount;
  email?: SubmissionEmail;
  history?: HistorySources;
  close?(): Promise<void>;
}

export interface RuhmayaOptions {
  env?: NodeJS.ProcessEnv;
  assetsDirectory?: string;
  applicationDirectory?: string;
  clients?: ApprovedClientAccess;
  booking?: RuhmayaBookingOptions;
  aladin?: Omit<Parameters<typeof createRuhmayaAladinFeature>[1], 'access' | 'booking' | 'confirmations'> & {
    bookingFollowUpEmail?: BookingFollowUpEmail;
  };
  email?: SubmissionEmail;
  history?: HistorySources;
  features?: (services: FeatureServices) => Promise<RuhmayaFeature[]> | RuhmayaFeature[];
}

const json = express.json({ limit: '256kb', strict: true });
const intakeJson = express.json({ limit: '3mb', strict: true });
const qrBody = express.raw({ type: () => true, limit: qrLimit, inflate: false });
const privateResponse: RequestHandler = (_req, res, next) => {
  res.set('Cache-Control', 'private, no-store');
  res.vary('Cookie');
  next();
};
const notFound: RequestHandler = () => { throw missing(); };
const applicationPaths = /^\/(?:$|(?:about|our-story|why-ruhmaya|how-we-work|faq|services|enquiry|contact|intake|onboarding|staff|owner|client|book|booking|reflect|assistant)(?:\/|$))/;
const bundledApplicationDirectory = import.meta.url.endsWith('.ts') ? '../../dist/ruhmaya-client/' : '../ruhmaya-client/';

export function loadRuhmayaServerConfig(env: NodeJS.ProcessEnv) {
  const secure = env.BRAINER_MODE !== 'memory';
  const originSetting = env.RUHMAYA_ORIGIN?.trim();
  if (secure && !originSetting) throw new Error('Set RUHMAYA_ORIGIN to the public application origin');
  if (secure && !env.MONGODB_URI?.trim()) throw new Error('Set MONGODB_URI for the application database');
  const publicUrl = originSetting ? URL.parse(originSetting) : undefined;
  if (originSetting && publicUrl?.protocol !== 'https:' && publicUrl?.protocol !== 'http:') {
    throw new Error('Set RUHMAYA_ORIGIN to a valid HTTP or HTTPS origin');
  }
  return { secure, origin: publicUrl?.origin };
}

export async function createRuhmayaApp(options: RuhmayaOptions = {}) {
  const env = options.env ?? process.env;
  const { secure, origin } = loadRuhmayaServerConfig(env);
  if (secure && options.booking && typeof options.booking.mail?.send !== 'function') {
    throw new Error('Configure a mail provider for RUHMAYA booking notices');
  }
  const accounts = loadStaffAccounts(env.RUHMAYA_STAFF_ACCOUNTS);
  const policy = loadSubmissionPolicy(env.RUHMAYA_SUBMISSION_POLICY);
  const meet = loadMeetConfig(env);
  const calendarConfig = options.booking?.calendar ? undefined : loadCalendarConfig(env);
  const linkConfig = loadLinkConfig(env);
  const clientBrowser = options.clients?.browser;
  const browserPaths = [clientBrowser?.signInPath, clientBrowser?.signOutPath];
  if (browserPaths.some(path => path !== undefined &&
      (!path.startsWith('/') || path.startsWith('//') || /[\\\x00-\x20\x7f#]/.test(path)))) {
    throw new Error('Invalid RUHMAYA client session path');
  }
  const applicationDirectory = resolve(options.applicationDirectory ?? fileURLToPath(new URL(bundledApplicationDirectory, import.meta.url)));
  async function authenticateClient(req: Request) {
    const principal = await options.clients?.authenticate(req);
    return principal?.kind === 'client' && uuid.safeParse(principal.id).success ? principal : undefined;
  }
  const management = await createBrainerManagement({
    env, assetsDirectory: options.assetsDirectory, actorId: res => res.locals.ruhmayaStaffId
  });
  const features: RuhmayaFeature[] = [];
  const closeResources = async () => {
    try {
      const results = await Promise.allSettled(features.map(async feature => feature.close?.()));
      if (results.some(result => result.status === 'rejected')) logger.error({ event: 'ruhmaya_feature_shutdown_failed' });
    } finally {
      await management.close();
    }
  };

  try {
    const records = new Records(management.database);
    const principals = new WeakMap<Request, DirectPrincipal>();
    const access = new Access(records, options.clients?.actions);
    const staff = new StaffSessions(records, accounts, secure);
    const catalogue = new Catalogue(records, access);
    const business = new BusinessSettingsStore(records, access);
    let email = options.email;
    const historySources = { ...options.history };
    const submissions = new Submissions(records, access, policy, () => email);
    const chat = new Chat(records, access, !!options.clients?.actions.includes('chat:read') && options.clients.actions.includes('chat:send'));
    const context = new UserContext(records, access, submissions, chat, historySources);
    const services: FeatureServices = {
      db: records.db, brainer: management.brainer, access, catalogue, submissions, context, chat,
      businessSettings: () => business.businessSettings(),
      principal(req) {
        const principal = principals.get(req);
        if (!principal) throw unauthenticated();
        return principal;
      }
    };
    try {
      await records.ready();
      await Promise.all([catalogue.initialize(), submissions.initialize(), business.initialize()]);
    } catch (error) {
      throw new Error('Could not initialize RUHMAYA records', { cause: error });
    }
    const googleAccounts = linkConfig || (meet && options.booking)
      ? await openGoogleAccounts(services, linkConfig, env) : undefined;
    if (googleAccounts) features.push(googleAccounts);
    const bookingCalendar = options.booking && (options.booking.calendar ?? (calendarConfig && createGoogleCalendar({
      calendarId: calendarConfig.calendarId,
      accessToken: createCalendarTokenProvider(calendarConfig.credentials),
    })));
    const ownerEmail = (env.RUHMAYA_OWNER_EMAIL ?? options.booking?.policy.ownerEmail)?.trim() || undefined;
    const booking = options.booking && await createRuhmayaBookingFeature(services, {
      ...options.booking,
      demoManualPayment: !secure && options.booking.demoManualPayment,
      policy: { ...options.booking.policy, ownerEmail },
      calendar: bookingCalendar,
      isInstructor: options.booking.isInstructor ?? (id => staff.isInstructor(id)),
      publishConfirmations: options.aladin?.runFollowUps === true
    }, origin);
    if (booking) {
      features.push(booking.feature);
      if (secure && !ownerEmail) {
        logger.warn({ event: 'ruhmaya_owner_email_missing', reason: 'Set RUHMAYA_OWNER_EMAIL to receive owner booking notices' });
      }
    }
    const meetPresence = meet && createMeetPresenceFeature(services, meet, booking?.booking, googleAccounts?.readParticipants);
    if (meetPresence) features.push(meetPresence);
    const local = meetPresence && (booking || (env.NODE_ENV === 'development' && meetPresence.readManualRecordingRoster))
      ? await openRecordingStorage(env, [applicationDirectory, ...(options.assetsDirectory ? [options.assetsDirectory] : [])])
        .catch(() => { logger.error({ event: 'private_recording_storage_unavailable' }); return undefined; }) : undefined;
    if (local) features.push({ close: local.close });
    if (env.NODE_ENV === 'development' && env.BRAINER_MODE === 'memory' && meetPresence?.readManualRecordingRoster) {
      features.push(createManualRecordingConsentFeature(services, meetPresence.readManualRecordingRoster, local?.storage));
    }
    if (booking) {
      features.push(createRecordingConsentFeature(services, booking.booking, new RecordingConsentStore(records), meetPresence?.readRecordingRoster, local?.storage));
    }
    if (options.aladin) {
      const checks = {
        'context:read': 'history:read', 'follow-up:draft': 'history:read', 'booking:change': 'booking:change',
        'summary:read': 'summary:read', 'summary:generate': 'summary:write', 'summary:correct': 'summary:write',
        'follow-up:read': 'followup:read', 'follow-up:override': 'followup:write'
      } as const;
      const aladin = await createRuhmayaAladinFeature(services, {
        ...options.aladin,
        confirmations: booking && bookingConfirmationSource(booking.booking),
        followUpDependencies: {
          ...options.aladin.followUpDependencies,
          owners: {
            ...options.aladin.followUpDependencies.owners,
            ...(booking && options.aladin.bookingFollowUpEmail && {
              email: bookingFollowUpEmail(booking.email, options.aladin.bookingFollowUpEmail)
            })
          }
        },
        access: booking
          ? bookingSessionAccess(booking.booking, (caller, target, permission) => access.can(caller, checks[permission], target))
          : { async session() { return undefined; } },
        booking: booking ? booking.aladinBooking : { async change() { return { status: 'rejected', code: 'booking_unavailable' }; } }
      });
      features.push(aladin);
    }
    features.push(...(await options.features?.(services) ?? []));
    for (const feature of features) {
      if (feature.email) {
        if (email) throw new Error('Multiple RUHMAYA submission email providers');
        email = feature.email;
      }
      if (Object.keys(feature.history ?? {}).some(key => key in historySources)) {
        throw new Error('Multiple RUHMAYA history providers for the same source');
      }
      Object.assign(historySources, feature.history);
    }

    const app = express();
    app.disable('x-powered-by').disable('etag');
    app.use((_req, res, next) => {
      res.set({ 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'DENY' });
      next();
    });
    const sameOrigin: RequestHandler = (req, _res, next) => {
      checkOrigin(req, origin, secure);
      next();
    };
    const staffOnly: RequestHandler = async (req, _res, next) => {
      const principal = await staff.authenticate(req);
      if (!principal) throw unauthenticated();
      principals.set(req, principal);
      next();
    };
    const ownerApiAccess: RequestHandler = async (req, _res, next) => {
      const principal = await staff.authenticate(req);
      if (principal) {
        principals.set(req, principal);
        return next();
      }
      if (await authenticateClient(req)) throw forbidden();
      throw unauthenticated();
    };
    const clientOnly: RequestHandler = async (req, _res, next) => {
      if (!options.clients) throw missing();
      const principal = await authenticateClient(req);
      if (!principal) throw unauthenticated();
      principals.set(req, principal);
      next();
    };

    app.get('/healthz', async (_req, res) => {
      res.set('Cache-Control', 'no-store');
      try {
        await management.ping();
        res.json({ status: 'ok' });
      } catch {
        res.status(503).json({ status: 'unavailable' });
      }
    });

    const sessions = express.Router();
    sessions.use(privateResponse, sameOrigin);
    sessions.post('/', json, async (req, res) => res.json(await staff.signIn(req, res)));
    sessions.get('/', staffOnly, (req, res) => res.json(services.principal(req)));
    sessions.delete('/', async (req, res) => {
      await staff.signOut(req, res);
      res.sendStatus(204);
    });
    sessions.use(notFound);
    app.use('/api/staff/session', sessions);

    app.get('/api/ruhmaya/payment-settings', async (_req, res) => {
      res.set('Cache-Control', 'no-store').json(await business.publicSettings());
    });
    app.get(paymentQrUrl, async (req, res) => {
      const { version } = req.query;
      if (version !== undefined && typeof version !== 'string') throw missing();
      const qr = await business.readQr(version);
      res.set({ 'Cache-Control': version === undefined ? 'public, max-age=300' : 'no-store', 'Content-Type': qr.contentType }).send(qr.bytes);
    });

    const paymentSettings = express.Router();
    paymentSettings.use(privateResponse, sameOrigin, ownerApiAccess);
    paymentSettings.get('/', async (req, res) => res.json(await business.staffSettings(services.principal(req))));
    paymentSettings.put('/', json, async (req, res) => res.json(await business.update(services.principal(req), req.body)));
    paymentSettings.put('/qr', async (req, _res, next) => {
      await access.require(services.principal(req), 'service:edit');
      next();
    }, (req, res, next) => qrBody(req, res, error => {
      next(error?.type === 'entity.too.large' ? new Problem(413, 'qr_too_large', 'The QR image must be 2 MB or smaller.') : error);
    }), async (req, res) => {
      res.json(await business.replaceQr(services.principal(req), Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0)));
    });
    app.use('/api/ruhmaya/staff/payment-settings', paymentSettings, notFound);

    const publicApi = express.Router();
    publicApi.use((_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
    publicApi.get('/services', async (_req, res) => res.json(await catalogue.list()));
    publicApi.get('/client-access', (_req, res) => res.json(clientBrowser ? {
      signInPath: clientBrowser.signInPath, signInBeforeIntake: clientBrowser.signInBeforeIntake === true,
      signOutPath: clientBrowser.signOutPath
    } : null));
    publicApi.get('/services/:serviceId', async (req, res) => res.json(await catalogue.get(offerOf(req.params.serviceId) ?? offerId.parse(req.params.serviceId))));
    publicApi.get('/intake/:serviceId', (req, res) =>
      res.json(submissions.form(programmeOf(req.params.serviceId) ?? programmeId.parse(req.params.serviceId))));
    publicApi.post('/intake', sameOrigin, intakeJson, async (req, res) => {
      const client = await authenticateClient(req);
      if (clientBrowser?.signInBeforeIntake && !client) throw unauthenticated();
      res.status(201).json(await submissions.acceptIntake(req.body, client));
    });
    publicApi.post('/enquiries', sameOrigin, json, async (req, res) => res.status(201).json(await submissions.acceptEnquiry(req.body)));

    const owner = express.Router();
    owner.use(privateResponse, sameOrigin, staffOnly);
    owner.get('/services', async (req, res) => {
      await access.require(services.principal(req), 'service:edit');
      res.json(await catalogue.list());
    });
    owner.patch('/services/:serviceId', json, async (req, res) =>
      res.json(await catalogue.edit(services.principal(req), req.params.serviceId, req.body)));
    owner.get('/instructors', async (req, res) => {
      await access.require(services.principal(req), 'assignment:edit');
      res.json(staff.instructors());
    });
    const cursor = uuid.optional();
    for (const [path, kind] of [['/intakes', 'intake'], ['/enquiries', 'enquiry']] as const) {
      owner.get(path, async (req, res) =>
        res.json(await submissions.listForStaff(services.principal(req), kind, cursor.parse(req.query.before))));
      owner.get(path + '/:id', async (req, res) =>
        res.json(await submissions.readForStaff(services.principal(req), kind, uuid.parse(req.params.id))));
      owner.delete(path + '/:id', async (req, res) => {
        await submissions.remove(services.principal(req), kind, uuid.parse(req.params.id));
        res.sendStatus(204);
      });
      owner.post(path + '/:id/retry-delivery', async (req, res) =>
        res.json(await submissions.retry(services.principal(req), kind, uuid.parse(req.params.id))));
    }
    const assignment = z.strictObject({ instructorId: id.nullable() });
    owner.put('/clients/:clientId/assignment', json, async (req, res) => {
      const principal = services.principal(req);
      const clientId = uuid.parse(req.params.clientId);
      await access.require(principal, 'assignment:edit', { clientId });
      const { instructorId } = assignment.parse(req.body);
      if (instructorId && !staff.isInstructor(instructorId)) throw missing();
      const record = await access.assign(principal, clientId, instructorId);
      res.json({ clientId, instructorId: record.instructorId });
    });

    const clientApi = express.Router();
    clientApi.use(privateResponse, sameOrigin, clientOnly);
    clientApi.get('/session', (req, res) => {
      if (!clientBrowser) throw missing();
      res.json(services.principal(req));
    });
    for (const api of [owner, clientApi]) {
      const target = '/clients/:clientId';
      api.get(target + '/history', async (req, res) =>
        res.json(await context.read(services.principal(req), uuid.parse(req.params.clientId))));
      api.put(target + '/preferences', json, async (req, res) =>
        res.json(await context.setPreference(services.principal(req), uuid.parse(req.params.clientId), req.body)));
      api.get(target + '/chat', async (req, res) => {
        const thread = await chat.reference(services.principal(req), uuid.parse(req.params.clientId));
        if (!thread) throw missing();
        res.json(thread);
      });
      api.get(target + '/chat/:threadId/messages', async (req, res) =>
        res.json(await chat.history(services.principal(req), uuid.parse(req.params.clientId), uuid.parse(req.params.threadId), req.query.before)));
      api.post(target + '/chat/:threadId/messages', json, async (req, res) => {
        const body = z.strictObject({ requestId: uuid, text: z.string() }).parse(req.body);
        res.status(201).json(await chat.send(services.principal(req), uuid.parse(req.params.clientId), { ...body, threadId: req.params.threadId }));
      });
    }

    if (booking?.feature.owner) {
      app.use('/api/booking/staff', privateResponse, sameOrigin, ownerApiAccess, booking.feature.owner.router, notFound);
    }
    if (booking?.feature.public) app.use('/api/booking', booking.feature.public.router);
    const callbacks = express.Router();
    for (const feature of features) {
      if (feature.public) publicApi.use(feature.public.path, sameOrigin, feature.public.router);
      if (feature.callbacks) callbacks.use(feature.callbacks.path, feature.callbacks.router);
      if (feature.owner) owner.use(feature.owner.path, feature.owner.router);
      if (feature.client) clientApi.use(feature.client.path, feature.client.router);
    }

    app.use('/api/public', publicApi, notFound);
    app.use('/api/owner', owner, notFound);
    app.use('/api/client', clientApi, notFound);
    app.use('/api/callbacks', callbacks, notFound);
    if (booking?.feature.client) {
      app.use('/api/booking', privateResponse, sameOrigin, clientOnly, booking.feature.client.router, notFound);
    }

    const managementOnly: RequestHandler = async (req, res, next) => {
      const principal = await staff.authenticate(req);
      if (!principal) throw unauthenticated();
      await access.require(principal, 'management');
      res.locals.ruhmayaStaffId = principal.id;
      next();
    };
    app.use('/brainer', privateResponse, managementOnly, sameOrigin, management.app, notFound);
    app.use('/_ruhmaya/assets', express.static(join(applicationDirectory, 'assets'), {
      immutable: true, maxAge: '1y', index: false, redirect: false
    }), notFound);
    app.get(applicationPaths, (_req, res, next) => {
      res.set('Cache-Control', 'no-store');
      res.set('Content-Security-Policy', "default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
      res.sendFile(join(applicationDirectory, 'ruhmaya.html'), error => {
        if (error) next((error as NodeJS.ErrnoException).code === 'ENOENT' ? missing() : error);
      });
    });
    app.use(privateResponse, managementOnly, sameOrigin, management.app, notFound);
    app.use(handleError);
    let closing: Promise<void> | undefined;
    return { app, services, booking, close: () => closing ??= closeResources() };
  } catch (error) {
    await closeResources();
    throw error;
  }
}
