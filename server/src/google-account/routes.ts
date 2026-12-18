import { createHash, randomBytes } from 'node:crypto';
import { Router, urlencoded } from 'express';
import { MongoClient, MongoServerError } from 'mongodb';
import type { Db } from 'mongodb';
import type { FeatureServices, RuhmayaFeature } from '../ruhmaya/app.js';
import { forbidden, Problem } from '../ruhmaya/http.js';
import { authorizationUrl, googleIdentityVerifier } from './provider.js';
import type { Audience, LinkConfig } from './provider.js';
import { identityMappings, readVerifiedParticipants } from './identities.js';
import type { Participant } from './identities.js';

const lifetime = 5 * 60_000;
const secret = () => randomBytes(32).toString('base64url');
const hash = (value: string) => createHash('sha256').update(value).digest('base64url');
const validSecret = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value);

type Attempt = { _id: string; stateHash: string; challenge: string; nonce: string; expiresAt: Date };

export async function googleAccountFeature(host: Pick<FeatureServices, 'principal'>, db: Db, config: LinkConfig,
  verify = googleIdentityVerifier(config)): Promise<RuhmayaFeature> {
  const mappings = identityMappings(db);
  const attempts = db.collection<Attempt>('ruhmaya_google_link_attempts');
  await Promise.all([
    mappings.createIndex({ googleUserId: 1 }, { unique: true }),
    attempts.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 })
  ]);

  const callbacks = Router();
  function mount(audience: Audience) {
    const router = Router();
    const secure = config.origin.startsWith('https://');
    const cookie = (secure ? '__Host-' : '') + 'ruhmaya_google_link_' + audience;
    const options = { secure, httpOnly: true, sameSite: 'strict' as const, path: '/' };
    const home = audience === 'client' ? '/client/history' : '/staff';
    router.use((req, res, next) => {
      const actor = host.principal(req);
      let role: Participant['role'];
      if (audience === 'client' && actor.kind === 'client') role = 'client';
      else if (audience === 'owner' && actor.kind === 'staff' && actor.role === 'instructor') role = 'instructor';
      else throw forbidden();
      res.locals.participant = { role, principalId: actor.id } satisfies Participant;
      res.locals.key = role + ':' + actor.id;
      next();
    });
    router.get('/', async (_req, res) => {
      const mapping = await mappings.findOne({ _id: res.locals.key }, { projection: { verifiedAt: 1 } });
      res.json({ linked: !!mapping, verifiedAt: mapping?.verifiedAt ?? null });
    });
    router.post('/start', async (req, res) => {
      if (req.get('origin') !== config.origin) throw forbidden();
      const key = res.locals.key as string;
      if (await mappings.findOne({ _id: key }, { projection: { _id: 1 } })) {
        throw new Problem(409, 'ALREADY_LINKED', 'Your Google account is already linked.');
      }
      const state = secret(), verifier = secret(), nonce = secret();
      const challenge = hash(verifier);
      // Starting again replaces the one pending attempt for this principal.
      await attempts.updateOne({ _id: key }, { $set: {
        stateHash: hash(state), challenge, nonce, expiresAt: new Date(Date.now() + lifetime)
      } }, { upsert: true });
      res.cookie(cookie, verifier, { ...options, maxAge: lifetime });
      res.json({ url: authorizationUrl(config, audience, state, nonce, challenge) });
    });
    // A same-origin document can submit with an existing Strict session cookie after
    // Google redirects back. Only the authenticated POST below can redeem the code.
    callbacks.get(audience === 'client' ? '/client' : '/instructor', (_req, res) => {
      const nonce = secret();
      res.set({
        'Cache-Control': 'no-store', 'Referrer-Policy': 'same-origin',
        'Content-Security-Policy': `default-src 'none'; script-src 'nonce-${nonce}'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'`
      }).type('html').send(`<!doctype html><html lang="en"><meta charset="utf-8"><title>Link Google account</title>
        <form method="post" action="/api/${audience}/google-account/complete"></form>
        <script nonce="${nonce}">
          const params = new URLSearchParams(location.search);
          history.replaceState(null, '', location.pathname);
          for (const name of ['state', 'code', 'error']) {
            for (const value of params.getAll(name)) {
              const field = document.createElement('input');
              field.type = 'hidden';
              field.name = name;
              field.value = value;
              document.forms[0].append(field);
            }
          }
          document.forms[0].submit();
        </script></html>`);
    });
    router.post('/complete', urlencoded({ extended: false, limit: '8kb', parameterLimit: 4 }), async (req, res) => {
      if (req.get('origin') !== config.origin) throw forbidden();
      const { state, code, error } = req.body ?? {};
      const verifier = req.get('cookie')?.split(';').map(v => v.trim()).find(v => v.startsWith(cookie + '='))?.slice(cookie.length + 1);
      const key = res.locals.key as string;
      const invalid = () => res.redirect(303, home + '?googleLink=expired');
      if (!validSecret(state) || !validSecret(verifier)) return invalid();
      const attempt = await attempts.findOneAndDelete({
        _id: key, stateHash: hash(state), challenge: hash(verifier), expiresAt: { $gt: new Date() }
      });
      if (!attempt) return invalid();
      res.clearCookie(cookie, options);
      if (error === 'access_denied') return res.redirect(303, home + '?googleLink=cancelled');
      if (error !== undefined || typeof code !== 'string' || !code || code.length > 4096) return invalid();
      let googleUserId: string;
      try {
        googleUserId = await verify(audience, code, verifier, attempt.nonce);
      } catch {
        return res.redirect(303, home + '?googleLink=unverified');
      }
      try {
        await mappings.insertOne({ _id: key, ...res.locals.participant, googleUserId, verifiedAt: new Date(), version: 1 });
      } catch (error) {
        if (!(error instanceof MongoServerError) || error.code !== 11000) throw error;
        return res.redirect(303, home + '?googleLink=conflict');
      }
      res.redirect(303, home);
    });
    return { router, path: '/google-account' };
  }
  return { owner: mount('owner'), client: mount('client'), callbacks: { router: callbacks, path: '/google-account' } };
}

// Memory-mode deployments may keep verified links in application MongoDB even when
// booking and consent use memory. Both the writer and the roster reader use this DB.
export async function openGoogleAccounts(host: FeatureServices, config: LinkConfig | undefined, env: NodeJS.ProcessEnv) {
  const client = !host.db && env.MONGODB_URI ? new MongoClient(env.MONGODB_URI, { serverSelectionTimeoutMS: 5000 }) : undefined;
  const db = host.db ?? client?.db(env.MONGODB_DATABASE || undefined);
  if (config && !db) throw new Error('Google account linking requires application MongoDB.');
  try {
    const routes = config && db ? await googleAccountFeature(host, db, config) : {};
    const readParticipants = db && ((clientId: string, instructorId: string) => readVerifiedParticipants(db, clientId, instructorId));
    return { ...routes, readParticipants, async close() { await client?.close(); } };
  } catch {
    await client?.close();
    throw new Error('Could not initialize Google account linking in application MongoDB.');
  }
}
