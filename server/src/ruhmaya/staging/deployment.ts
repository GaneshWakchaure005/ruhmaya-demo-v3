import { createResendMail } from '../../booking/resend-mail.js';
import { DeploymentConfigurationError } from '../deployment.js';
import type { ConfigureRuhmaya } from '../deployment.js';

function required(env: Readonly<NodeJS.ProcessEnv>, name: string) {
  const value = env[name]?.trim();
  if (!value) throw new DeploymentConfigurationError('Set ' + name);
  return value;
}

function validateOrigin(env: Readonly<NodeJS.ProcessEnv>) {
  const url = URL.parse(required(env, 'RUHMAYA_ORIGIN'));
  if (!url || url.protocol !== 'https:' || url.username || url.password || url.search || url.hash ||
    url.pathname !== '/') {
    throw new DeploymentConfigurationError('Set RUHMAYA_ORIGIN to the public HTTPS origin without a path');
  }
}

export const configureRuhmaya: ConfigureRuhmaya = env => {
  required(env, 'MONGODB_URI');
  if (env.BRAINER_MODE === 'memory') {
    throw new DeploymentConfigurationError('Set BRAINER_MODE to production for staging MongoDB persistence');
  }
  validateOrigin(env);
  const apiKey = required(env, 'RUHMAYA_RESEND_API_KEY');
  const from = required(env, 'RUHMAYA_MAIL_FROM');
  const week = 7 * 24 * 60 * 60 * 1000;
  // This rollout enables booking email only. Restore createClientIdentity from identity.ts
  // for customer sign-in and verified email lookup before reopening customer checkout.
  return {
    booking: {
      mail: createResendMail(apiKey, from),
      // Use local booking availability during the email rollout. Restore the host's
      // Google Calendar adapter for external conflict checks, event sync and Meet links.
      calendar: {
        syncEnabled: false,
        async busy() { return []; },
        async sync() { throw new Error('Calendar sync is disabled for the email rollout'); },
        async cancel() { throw new Error('Calendar sync is disabled for the email rollout'); },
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
