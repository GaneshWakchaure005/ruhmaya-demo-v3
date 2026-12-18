import { z } from 'zod';
import { DeploymentConfigurationError } from '../ruhmaya/deployment.js';

export type CalendarCredentials = {
  clientId: string;
  clientSecret: string;
  refreshToken: string;
};

export type CalendarConfig = {
  calendarId: string;
  credentials: CalendarCredentials;
};

const tokenResponse = z.object({
  access_token: z.string().regex(/^[\x21-\x7e]+$/),
  expires_in: z.number().int().positive().max(Number.MAX_SAFE_INTEGER / 1000),
});

type CachedToken = { value: string; expiresAt: number };
const tokenEndpoint = 'https://oauth2.googleapis.com/token';
const timeoutMs = 10_000;

export function loadCalendarConfig(env: NodeJS.ProcessEnv): CalendarConfig | undefined {
  const clientId = env.RUHMAYA_CALENDAR_CLIENT_ID?.trim();
  const clientSecret = env.RUHMAYA_CALENDAR_CLIENT_SECRET?.trim();
  const refreshToken = env.RUHMAYA_CALENDAR_REFRESH_TOKEN?.trim();
  const rawCalendarId = env.RUHMAYA_CALENDAR_ID?.trim();

  if (![clientId, clientSecret, refreshToken, rawCalendarId].some(Boolean)) return;
  if (!clientId || !clientSecret || !refreshToken) {
    throw new DeploymentConfigurationError('Set RUHMAYA_CALENDAR_CLIENT_ID RUHMAYA_CALENDAR_CLIENT_SECRET and RUHMAYA_CALENDAR_REFRESH_TOKEN together');
  }
  if (clientId === env.RUHMAYA_GOOGLE_LINK_CLIENT_ID?.trim()) {
    throw new DeploymentConfigurationError('Use a separate OAuth client for RUHMAYA_CALENDAR_CLIENT_ID and RUHMAYA_GOOGLE_LINK_CLIENT_ID');
  }
  const calendarId = rawCalendarId || 'primary';
  if (/[\s/\\?#\x00-\x1f\x7f]/.test(calendarId) || calendarId.length > 320) {
    throw new DeploymentConfigurationError('Invalid RUHMAYA_CALENDAR_ID');
  }
  return { calendarId, credentials: { clientId, clientSecret, refreshToken } };
}

export function createCalendarTokenProvider(
  credentials: CalendarCredentials,
  transport: typeof fetch = fetch,
  now: () => number = Date.now,
) {
  let cached: CachedToken | undefined;
  let refreshInProgress: Promise<CachedToken> | undefined;

  async function refresh(signal: AbortSignal): Promise<CachedToken> {
    const startedAt = now();
    const requestSignal = AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]);
    let response: Response;
    try {
      response = await transport(tokenEndpoint, {
        method: 'POST',
        signal: requestSignal,
        redirect: 'error',
        body: new URLSearchParams({
          client_id: credentials.clientId,
          client_secret: credentials.clientSecret,
          refresh_token: credentials.refreshToken,
          grant_type: 'refresh_token',
        }),
      });
    } catch (error) {
      throw new Error('Google Calendar OAuth request failed', { cause: error });
    }
    if (!response.ok) {
      void response.body?.cancel().catch(() => {});
      throw new Error('Google Calendar OAuth authorization failed');
    }
    let payload: z.infer<typeof tokenResponse>;
    try {
      payload = tokenResponse.parse(await response.json());
    } catch (error) {
      throw new Error('Google Calendar OAuth response invalid', { cause: error });
    }
    const lifetime = payload.expires_in * 1000;
    cached = {
      value: payload.access_token,
      expiresAt: startedAt + lifetime - Math.min(30_000, lifetime / 2),
    };
    return cached;
  }

  return async function accessToken(signal: AbortSignal, rejectedToken?: string): Promise<string> {
    if (rejectedToken && cached?.value === rejectedToken) {
      cached = undefined;
    }
    if (cached && now() < cached.expiresAt) {
      return cached.value;
    }
    const pending = refreshInProgress ??= refresh(signal).finally(() => {
      refreshInProgress = undefined;
    });
    const token = await pending;
    return token.value;
  };
}
