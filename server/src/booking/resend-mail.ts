import { z } from 'zod';
import type { MailProvider } from './contracts.js';

const sendResult = z.object({ id: z.string().min(1).max(256) });

export function createResendMail(apiKey: string, from: string): MailProvider {
  return {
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
      return { providerMessageId: sendResult.parse(await response.json()).id };
    },
  };
}
