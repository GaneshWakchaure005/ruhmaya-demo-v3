import { createResendMail } from '../../booking/resend-mail.js';
import { DeploymentConfigurationError } from '../deployment.js';
import type { ConfigureRuhmaya } from '../deployment.js';
import { createClientIdentity } from './identity.js';

function required(env: Readonly<NodeJS.ProcessEnv>, name: string) {
  const value = env[name]?.trim();
  if (!value) throw new DeploymentConfigurationError('Set ' + name);
  return value;
}

function httpsUrl(env: Readonly<NodeJS.ProcessEnv>, name: string) {
  const url = URL.parse(required(env, name));
  if (!url || url.protocol !== 'https:' || url.username || url.password || url.search || url.hash ||
    (name === 'RUHMAYA_ORIGIN' && url.pathname !== '/')) {
    throw new DeploymentConfigurationError(name === 'RUHMAYA_ORIGIN'
      ? 'Set RUHMAYA_ORIGIN to the public HTTPS origin without a path'
      : 'Set RUHMAYA_OIDC_ISSUER to an HTTPS issuer URL');
  }
  return url;
}

export const configureRuhmaya: ConfigureRuhmaya = env => {
  required(env, 'MONGODB_URI');
  if (env.BRAINER_MODE === 'memory') {
    throw new DeploymentConfigurationError('Set BRAINER_MODE to production for staging MongoDB persistence');
  }
  const origin = httpsUrl(env, 'RUHMAYA_ORIGIN').origin;
  const apiKey = required(env, 'RUHMAYA_RESEND_API_KEY');
  const from = required(env, 'RUHMAYA_MAIL_FROM');
  const identity = createClientIdentity({
    origin,
    issuer: httpsUrl(env, 'RUHMAYA_OIDC_ISSUER'),
    clientId: required(env, 'RUHMAYA_OIDC_CLIENT_ID'),
    clientSecret: required(env, 'RUHMAYA_OIDC_CLIENT_SECRET'),
  });
  const week = 7 * 24 * 60 * 60 * 1000;
  return {
    clients: identity.clients,
    features: identity.features,
    booking: {
      clientEmail: identity.verifiedEmail,
      mail: createResendMail(apiKey, from),
      // Use local booking availability for this rollout. Restore the host's
      // Google Calendar adapter for external conflict checks, event sync and Meet links.
      calendar: {
        syncEnabled: false,
        async busy() { return []; },
        async sync() { throw new Error('Calendar sync is disabled for this rollout'); },
        async cancel() { throw new Error('Calendar sync is disabled for this rollout'); },
      },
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
