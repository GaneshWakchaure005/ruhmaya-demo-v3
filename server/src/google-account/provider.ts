import { createRemoteJWKSet, jwtVerify } from 'jose';
import type { JWTVerifyGetKey } from 'jose';
import { z } from 'zod';
import { googleUserId } from '../meet/google-meet.js';

export type LinkConfig = { clientId: string; clientSecret: string; origin: string };
export type Audience = 'owner' | 'client';
export const callbackPath = (audience: Audience) => '/api/callbacks/google-account/' + (audience === 'owner' ? 'instructor' : 'client');

export function loadLinkConfig(env: NodeJS.ProcessEnv): LinkConfig | undefined {
  const clientId = env.RUHMAYA_GOOGLE_LINK_CLIENT_ID?.trim();
  const clientSecret = env.RUHMAYA_GOOGLE_LINK_CLIENT_SECRET?.trim();
  if (!clientId && !clientSecret) return;
  const url = URL.parse(env.RUHMAYA_ORIGIN ?? '');
  const local = env.NODE_ENV !== 'production' && url?.protocol === 'http:' &&
    ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (!clientId || !clientSecret || !url || (!local && url.protocol !== 'https:') ||
      url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new Error('Google account linking requires both linking credentials and a valid RUHMAYA_ORIGIN.');
  }
  if (clientId === env.RUHMAYA_MEET_CLIENT_ID?.trim()) throw new Error('Use a separate OAuth client for participant linking.');
  return { clientId, clientSecret, origin: url.origin };
}

export function authorizationUrl(config: LinkConfig, audience: Audience, state: string, nonce: string, challenge: string) {
  const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  url.search = new URLSearchParams({
    client_id: config.clientId, redirect_uri: config.origin + callbackPath(audience), response_type: 'code',
    scope: 'openid profile', prompt: 'select_account', access_type: 'online',
    state, nonce, code_challenge: challenge, code_challenge_method: 'S256'
  }).toString();
  return url.href;
}

const tokenResponse = z.object({ access_token: z.string().min(1), token_type: z.literal('Bearer'), id_token: z.string().min(1) });
const profileResponse = z.object({ resourceName: z.string(), metadata: z.object({
  sources: z.array(z.object({ type: z.string(), id: z.string().optional() }))
}) });

export function googleIdentityVerifier(config: LinkConfig, transport = fetch,
  keys: JWTVerifyGetKey = createRemoteJWKSet(
    new URL('https://www.googleapis.com/oauth2/v3/certs'), { timeoutDuration: 5000 }
  )) {
  return async (audience: Audience, code: string, verifier: string, nonce: string) => {
    const request = { redirect: 'error' as const, signal: AbortSignal.timeout(12000) };
    const token = await transport('https://oauth2.googleapis.com/token', {
      ...request, method: 'POST', body: new URLSearchParams({
        grant_type: 'authorization_code', client_id: config.clientId, client_secret: config.clientSecret,
        redirect_uri: config.origin + callbackPath(audience), code, code_verifier: verifier
      })
    });
    if (!token.ok) throw new Error('Google authorization failed');
    const tokens = tokenResponse.parse(await token.json());
    const { payload } = await jwtVerify(tokens.id_token, keys, {
      algorithms: ['RS256'], issuer: ['accounts.google.com', 'https://accounts.google.com'],
      audience: config.clientId, requiredClaims: ['exp', 'iat', 'sub', 'nonce'], maxTokenAge: '10m'
    });
    if (payload.nonce !== nonce || payload.aud !== config.clientId ||
        (payload.azp !== undefined && payload.azp !== config.clientId)) throw new Error('Invalid Google identity');
    const person = await transport('https://people.googleapis.com/v1/people/me?personFields=metadata&sources=READ_SOURCE_TYPE_PROFILE', {
      ...request, headers: { Authorization: 'Bearer ' + tokens.access_token }
    });
    if (!person.ok) throw new Error('Google profile unavailable');
    const profile = profileResponse.parse(await person.json());
    if (profile.resourceName !== 'people/' + payload.sub ||
        !profile.metadata.sources.some(source => source.type === 'PROFILE' && source.id === payload.sub)) {
      throw new Error('Google profile did not match the signed identity');
    }
    return googleUserId.parse('users/' + payload.sub);
  };
}
