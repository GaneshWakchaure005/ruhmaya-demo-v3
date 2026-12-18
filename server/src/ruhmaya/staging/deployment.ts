import { z } from 'zod';
import { loadCalendarConfig } from '../../booking/calendar-config.js';
import type { MailProvider } from '../../booking/contracts.js';
import type { ConfigureRuhmaya } from '../deployment.js';
import { createClientIdentity } from './identity.js';

function required(env: Readonly<NodeJS.ProcessEnv>, name: string) {
  const value = env[name]?.trim();
  if (!value) throw new Error('Set ' + name);
  return value;
}

function httpsUrl(value: string, name: string) {
  const url = URL.parse(value);
  if (!url || url.protocol !== 'https:' || url.username || url.password || url.search || url.hash ||
    (name === 'RUHMAYA_ORIGIN' && url.pathname !== '/')) {
    throw new Error('Set ' + name + ' to an HTTPS URL');
  }
  return url;
}

export const configureRuhmaya: ConfigureRuhmaya = env => {
  if (!env.MONGODB_URI?.trim() || env.BRAINER_MODE === 'memory') throw new Error('Staging requires MongoDB persistence');
  const origin = httpsUrl(required(env, 'RUHMAYA_ORIGIN'), 'RUHMAYA_ORIGIN').origin;
  const issuer = httpsUrl(required(env, 'RUHMAYA_OIDC_ISSUER'), 'RUHMAYA_OIDC_ISSUER');
  const clientId = required(env, 'RUHMAYA_OIDC_CLIENT_ID');
  const clientSecret = required(env, 'RUHMAYA_OIDC_CLIENT_SECRET');
  const apiKey = required(env, 'RUHMAYA_RESEND_API_KEY');
  const from = required(env, 'RUHMAYA_MAIL_FROM');
  const calendar = loadCalendarConfig(env);
  if (!calendar) throw new Error('Set RUHMAYA_CALENDAR_CLIENT_ID RUHMAYA_CALENDAR_CLIENT_SECRET and RUHMAYA_CALENDAR_REFRESH_TOKEN');
  if (clientId === calendar.credentials.clientId) throw new Error('Use a separate OAuth client for client sign-in');

  const identity = createClientIdentity({ origin, issuer, clientId, clientSecret });
  const mail: MailProvider = {
    async send({ id, to, subject, text, html }, signal, firstAttemptAt) {
      // Resend retains the idempotency key for 24 hours. Leave a margin for clock skew.
      if (Date.now() - firstAttemptAt >= 23 * 60 * 60 * 1000) {
        throw new Error('Booking email retry is outside the provider idempotency window');
      }
      const response = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        redirect: 'error',
        signal,
        headers: {
          Authorization: 'Bearer ' + apiKey,
          'Content-Type': 'application/json',
          'Idempotency-Key': id,
        },
        body: JSON.stringify({ from, to: [to], subject, text, html }),
      });
      if (!response.ok) {
        await response.body?.cancel().catch(() => {});
        throw new Error('Resend did not accept the booking email');
      }
      const sent = z.object({ id: z.string().min(1).max(256) }).parse(await response.json());
      return { providerMessageId: sent.id };
    },
  };

  const week = 7 * 24 * 60 * 60 * 1000;
  return {
    clients: identity.clients,
    features: identity.features,
    booking: {
      clientEmail: identity.verifiedEmail,
      mail,
      // The host supplies the Google Calendar adapter from its organizer credentials.
      policy: {
        flow: 'pay_before_confirmation_without_hold',
        unpaidMinutes: 30,
        maxPaymentAttempts: 3,
        reviewWindowMinutes: 1440,
        reminderBeforeMinutes: [1440, 120, 60],
        programme: ({ operation, proposed }) => operation !== 'create' ||
          proposed.every((session, index) => session.start - proposed[0].start === index * week),
        change: ({ session, starts, now }) => (!session || session.start > now) && starts.every(start => start > now),
      },
    },
  };
};
