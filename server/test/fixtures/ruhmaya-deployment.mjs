// Deterministic adapters for the startup smoke test, and the approved booking configuration example.

const week = 7 * 24 * 60 * 60 * 1000;

// Session hours (stage plan §6.9): Monday to Friday, sessions start 12:00, 13:00, 14:00, 15:00 and 16:00 IST.
// This is stored data, not code: an owner sends it with PUT /api/owner/booking/schedule.
// `weekday` 0 is Sunday; 720 is 12:00 and 1020 is 17:00. Keep the deployment's current noticeMinutes and horizonDays.
export const businessSchedule = {
  zone: 'Asia/Kolkata', stepMinutes: 60, noticeMinutes: 30, horizonDays: 45,
  hours: [1, 2, 3, 4, 5].map(weekday => ({ weekday, startMinute: 720, endMinute: 1020 }))
};

export const bookingPolicy = {
  flow: 'pay_before_confirmation_without_hold',
  unpaidMinutes: 30,
  maxPaymentAttempts: 3,
  // Self Discovery: four sessions, each exactly one week after the previous one.
  programme: ({ operation, proposed }) => operation !== 'create' ||
    proposed.every((session, index) => session.start - proposed[0].start === index * week),
  change: () => false
};

export async function configureRuhmaya(env) {
  const disabledOwner = {
    async outcome() { return undefined; },
    async dispatch() { return { status: 'rejected', code: 'fixture_disabled' }; }
  };
  return {
    booking: {
      now: () => Date.parse('2027-01-04T01:00:00Z'),
      calendar: {
        async busy() { return []; },
        async sync() { return { meet: 'not_requested' }; },
        async cancel() {}
      },
      mail: {
        async send(draft) { return { providerMessageId: draft.id }; }
      },
      policy: { ...bookingPolicy, notices: () => [] }
    },
    aladin: {
      inferencePolicy: () => undefined,
      publicContent: {
        enquiryPath: '/contact',
        answers: [{ questions: ['How should I get in touch?'], answer: env.RUHMAYA_DEPLOYMENT_TEST_ANSWER }],
        offeringQuestions: [],
        async catalogue() { return []; }
      },
      sources: { async resolve() { return undefined; } },
      followUpDependencies: {
        rules: () => [],
        eligible: async () => false,
        draftContext: async () => { throw new Error('Fixture has no enabled workflow'); },
        owners: { booking: disabledOwner, email: disabledOwner, 'user-context': disabledOwner }
      }
    }
  };
}
