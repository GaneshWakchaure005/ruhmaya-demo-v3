// Local preview only. Use the application clock and the same booking engine as production.
import { memoryStore } from '../test/fixtures/booking.ts';
import { bookingPolicy, businessSchedule } from '../test/fixtures/ruhmaya-deployment.mjs';
import { clientAccounts } from './client-accounts.mjs';

export async function configureRuhmaya(env) {
  if (env.BRAINER_MODE !== 'memory') throw new Error('Local booking requires memory mode');
  const store = memoryStore();
  await store.put('schedule', { _id: 'business', revision: 1, ...businessSchedule });
  const { clientEmail, ...accounts } = clientAccounts();
  return {
    ...accounts,
    booking: {
      clientEmail,
      store,
      demoManualPayment: true,
      policy: bookingPolicy,
      calendar: {
        syncEnabled: false,
        async busy() { return []; },
        async sync() { throw new Error('Calendar sync is disabled in local preview'); },
        async cancel() { throw new Error('Calendar sync is disabled in local preview'); }
      }
    }
  };
}
