// Local preview only. Use the application clock and the same booking engine as production.
import { readFile } from 'node:fs/promises';
import { parseEnv } from 'node:util';
import { createResendMail } from '../src/booking/resend-mail.ts';
import { memoryStore } from '../test/fixtures/booking.ts';
import { bookingPolicy, businessSchedule } from '../test/fixtures/ruhmaya-deployment.mjs';
import { clientAccounts } from './client-accounts.mjs';

export async function configureRuhmaya(env) {
  if (env.BRAINER_MODE !== 'memory') throw new Error('Local booking requires memory mode');
  const envFile = await readFile(new URL('../../.env', import.meta.url), 'utf8').catch(error => {
    if (error.code !== 'ENOENT') throw error;
    return '';
  });
  const settings = parseEnv(envFile);
  const apiKey = (env.RUHMAYA_RESEND_API_KEY ?? settings.RUHMAYA_RESEND_API_KEY)?.trim();
  const from = (env.RUHMAYA_MAIL_FROM ?? settings.RUHMAYA_MAIL_FROM)?.trim();
  const store = memoryStore();
  await store.put('schedule', { _id: 'business', revision: 1, ...businessSchedule });
  const { clientEmail, ...accounts } = clientAccounts();
  return {
    ...accounts,
    booking: {
      clientEmail,
      mail: apiKey && from ? createResendMail(apiKey, from) : undefined,
      store,
      demoManualPayment: true,
      policy: {
        ...bookingPolicy,
        ownerEmail: settings.RUHMAYA_OWNER_EMAIL?.trim(),
        change: ({ session, starts, now }) => (!session || session.start > now) && starts.every(start => start > now),
      },
      calendar: {
        syncEnabled: false,
        async busy() { return []; },
        async sync() { throw new Error('Calendar sync is disabled in local preview'); },
        async cancel() { throw new Error('Calendar sync is disabled in local preview'); }
      }
    }
  };
}
