import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { Router } from 'express';
import type { CookieOptions, Request } from 'express';
import type { Db } from 'mongodb';
import * as oidc from 'openid-client';
import type { ApprovedClientAccess, FeatureServices } from '../app.js';
import type { Client } from '../access.js';
import { email, Problem } from '../http.js';

const signInPath = '/api/public/client-sign-in';
const callbackPath = '/api/callbacks/client-sign-in';
const sessionCookie = '__Host-ruhmaya-client';
const challengeCookie = '__Host-ruhmaya-client-oidc';
const cookieOptions: CookieOptions = { secure: true, httpOnly: true, sameSite: 'lax', path: '/' };
const challengeLifetime = 10 * 60 * 1000;
const sessionLifetime = 7 * 24 * 60 * 60 * 1000;
const tokenPattern = /^[\w-]{43}$/;

type Challenge = {
  _id: string; browser: string; verifier: string; nonce: string; returnTo: string; expiresAt: Date;
};
type Account = { _id: string; clientId: string; verifiedEmail: string };
type Session = { _id: string; clientId: string; expiresAt: Date };

function collections(db: Db) {
  return {
    challenges: db.collection<Challenge>('ruhmaya_client_oidc_challenges'),
    accounts: db.collection<Account>('ruhmaya_client_oidc_accounts'),
    sessions: db.collection<Session>('ruhmaya_client_sessions'),
  };
}

const digest = (value: string) => createHash('sha256').update(value).digest('hex');
const token = () => randomBytes(32).toString('base64url');
const signInFailed = () => new Problem(401, 'CLIENT_SIGN_IN_FAILED', 'Client sign-in could not be completed.');

function readCookie(req: Request, name: string) {
  const entry = req.headers.cookie?.split(';').map(part => part.trim()).find(part => part.startsWith(name + '='));
  const value = entry?.slice(name.length + 1);
  return value && tokenPattern.test(value) ? value : undefined;
}

function destination(value: unknown, origin: string) {
  if (typeof value !== 'string' || !value.startsWith('/') || value.startsWith('//') ||
    /[\\\x00-\x20\x7f]/.test(value)) return '/services';
  const url = URL.parse(value, origin);
  // Keep the trusted origin even if URL normalization would yield a path starting with //.
  return url?.origin === origin ? url.href : '/services';
}

export function createClientIdentity(settings: { origin: string; issuer: URL; clientId: string; clientSecret: string }) {
  const { origin, issuer, clientId, clientSecret } = settings;
  const redirectUri = origin + callbackPath;
  let records: ReturnType<typeof collections> | undefined;
  let configuration: Promise<oidc.Configuration> | undefined;
  const provider = () => configuration ??= oidc.discovery(issuer, clientId, clientSecret, undefined, {
    execute: [oidc.enableNonRepudiationChecks],
  }).catch(error => {
    configuration = undefined;
    throw error;
  });

  const clients: ApprovedClientAccess = {
    actions: ['booking:read', 'booking:change', 'history:read'],
    browser: { signInPath, signOutPath: '/api/public/accounts/logout' },
    async authenticate(req) {
      const value = readCookie(req, sessionCookie);
      if (!value) return;
      const session = await records?.sessions.findOne({ _id: digest(value), expiresAt: { $gt: new Date() } });
      if (session) return { kind: 'client', id: session.clientId };
    },
  };

  async function verifiedEmail(client: Client) {
    return (await records?.accounts.findOne({ clientId: client.id }))?.verifiedEmail;
  }

  async function features({ db }: FeatureServices) {
    if (!db) throw new Error('Staging client identity requires MongoDB');
    const { challenges, accounts, sessions } = records = collections(db);
    await Promise.all([
      challenges.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),
      accounts.createIndex({ clientId: 1 }, { unique: true }),
      sessions.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),
    ]);

    const start = Router();
    start.get('/', async (req, res) => {
      const config = await provider();
      const state = oidc.randomState();
      const nonce = oidc.randomNonce();
      const verifier = oidc.randomPKCECodeVerifier();
      const browser = token();
      const authorization = oidc.buildAuthorizationUrl(config, {
        redirect_uri: redirectUri, scope: 'openid email', state, nonce,
        code_challenge_method: 'S256', code_challenge: await oidc.calculatePKCECodeChallenge(verifier),
      });
      await challenges.insertOne({
        _id: state, browser: digest(browser), verifier, nonce,
        returnTo: destination(req.query.returnTo, origin), expiresAt: new Date(Date.now() + challengeLifetime),
      });
      res.cookie(challengeCookie, browser, { ...cookieOptions, maxAge: challengeLifetime }).redirect(authorization.href);
    });

    const callback = Router();
    callback.get('/', async (req, res) => {
      res.set('Cache-Control', 'no-store');
      const browser = readCookie(req, challengeCookie);
      const { state } = req.query;
      if (!browser || typeof state !== 'string' || !tokenPattern.test(state)) throw signInFailed();
      const challenge = await challenges.findOneAndDelete({
        _id: state, browser: digest(browser), expiresAt: { $gt: new Date() },
      });
      if (!challenge) throw signInFailed();
      res.clearCookie(challengeCookie, cookieOptions);

      const url = new URL(redirectUri);
      url.search = new URL(req.originalUrl, origin).search;
      const identity = await (async () => {
        const config = await provider();
        const tokens = await oidc.authorizationCodeGrant(config, url, {
          expectedState: state, expectedNonce: challenge.nonce, pkceCodeVerifier: challenge.verifier,
        });
        const claims = tokens.claims();
        if (!claims) throw signInFailed();
        const info = claims.email === undefined || claims.email_verified === undefined
          ? await oidc.fetchUserInfo(config, tokens.access_token, claims.sub) : claims;
        const verified = email.safeParse(info.email);
        if (info.email_verified !== true || !verified.success) throw signInFailed();
        return { key: digest(JSON.stringify([claims.iss, claims.sub])), email: verified.data };
      })().catch(() => { throw signInFailed(); });

      const account = await accounts.findOneAndUpdate({ _id: identity.key }, {
        $setOnInsert: { clientId: randomUUID() },
        $set: { verifiedEmail: identity.email },
      }, { upsert: true, returnDocument: 'after' });
      if (!account) throw signInFailed();
      const previous = readCookie(req, sessionCookie);
      if (previous) await sessions.deleteOne({ _id: digest(previous) });
      const value = token();
      await sessions.insertOne({
        _id: digest(value), clientId: account.clientId, expiresAt: new Date(Date.now() + sessionLifetime),
      });
      res.cookie(sessionCookie, value, { ...cookieOptions, maxAge: sessionLifetime }).redirect(challenge.returnTo);
    });

    const account = Router();
    account.post('/logout', async (req, res) => {
      const value = readCookie(req, sessionCookie);
      if (value) await sessions.deleteOne({ _id: digest(value) });
      res.clearCookie(sessionCookie, cookieOptions).sendStatus(204);
    });
    return [
      { public: { path: '/client-sign-in', router: start }, callbacks: { path: '/client-sign-in', router: callback } },
      { public: { path: '/accounts', router: account } },
    ];
  }

  return { clients, features, verifiedEmail };
}
