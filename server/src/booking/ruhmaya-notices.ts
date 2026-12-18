import { sessionFlow } from './session-flow.js';
import type { Draft, Notice, PaymentNotice } from './contracts.js';

const timeZone = 'Asia/Kolkata';
const dateTime = new Intl.DateTimeFormat('en-IN', { timeZone, dateStyle: 'long', timeStyle: 'short' });
const clock = new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const workingTime = new Intl.DateTimeFormat('en-GB', { timeZone, weekday: 'short', hour: 'numeric', hourCycle: 'h23' });
const meetToFollow = 'Your Google Meet link will follow in a separate email.';

const appointmentClock = new Intl.DateTimeFormat('en-IN', { timeZone, timeStyle: 'short' });

function preparationReminder(time: string) {
  return `Hello,

Reminder for our appointment at ${time} IST tomorrow :

1. A pen and a paper will be good to keep by your side.
2. Please ensure no one disturbs or distracts you for those 45 mins.
3. Please use hands free or earphones and sit comfortably.
4. Please refresh your WiFi router by switching it off for a minute before the session to ensure there is no WiFi glitch from your end.`;
}

function sessionTime(start: number) {
  return `${dateTime.format(start)} IST`;
}

function inWorkingHours(uploadedAt: number) {
  const parts = workingTime.formatToParts(uploadedAt);
  const weekday = parts.find(part => part.type === 'weekday')?.value;
  const hour = Number(parts.find(part => part.type === 'hour')?.value);
  return weekday !== 'Sat' && weekday !== 'Sun' && hour >= 12 && hour < 17;
}

function escapeHtml(text: string) {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;').replaceAll("'", '&#39;');
}

function render(subject: string, content: (string | URL)[]): Pick<Draft, 'subject' | 'text' | 'html'> {
  const paragraphs = [...content, 'Team RUHMAYA'];
  return {
    subject,
    text: paragraphs.join('\n\n'),
    html: paragraphs.map(paragraph => {
      const text = escapeHtml(paragraph.toString());
      return paragraph instanceof URL ? `<p><a href="${text}">${text}</a></p>` : `<p>${text}</p>`;
    }).join('\n'),
  };
}

function reminderHtml(message: string, details: string) {
  const blocks = message.split('\n\n').map((block, index) => {
    const lines = block.split('\n').map(escapeHtml);
    const heading = index === 0 || message === sessionFlow ? lines.shift() : undefined;
    const title = heading
      ? `<p style="margin:0 0 10px;color:#f1cf88;font-size:${index ? 18 : 24}px"><strong>${heading}</strong></p>`
      : '';
    const body = lines.map(line => `<p style="margin:0 0 8px">${line}</p>`).join('');
    return `<div style="margin-bottom:22px">${title}${body}</div>`;
  });
  return `<div style="max-width:600px;margin:auto;padding:24px;background:#091321;color:#edf2fa;border-top:3px solid #dfbb6f;font:16px/1.65 Arial,sans-serif">
    ${blocks.join('')}
  </div>
  <div style="max-width:600px;margin:auto;padding:12px 24px;background:#f8f5ed;color:#16263b;font:16px/1.5 Arial,sans-serif;overflow-wrap:anywhere">
    ${details}
  </div>`;
}

function formatName(online: boolean) {
  return online ? 'Online' : 'In-Person';
}

export function ruhmayaNotices(config: { origin: string; ownerEmail: string; address?: () => Promise<string | undefined> }) {
  async function notices(notice: Notice) {
    const { kind, online } = notice;
    const when = sessionTime(Date.parse(notice.start));
    const join = online && notice.joinUrl ? URL.parse(notice.joinUrl) : null;
    const meet = join?.protocol === 'https:' ? join : undefined;
    if (kind === 'meet_ready' && !meet) return [];

    const subjects = {
      confirmation: 'Your RUHMAYA session is confirmed',
      rescheduled: 'Your RUHMAYA session has moved',
      cancelled: 'Your RUHMAYA session will not take place',
      reminder: notice.reminderBeforeMinutes === 1440 ? 'Reminder: your RUHMAYA session is tomorrow' :
        notice.reminderBeforeMinutes === 120 ? 'Reminder: your RUHMAYA session starts in 2 hours' :
        notice.reminderBeforeMinutes === 60 ? 'Reminder: your RUHMAYA session starts in 1 hour' : 'Reminder: your upcoming RUHMAYA session',
      meet_ready: 'Your Google Meet link for RUHMAYA',
    };
    const content: (string | URL)[] = [
      notice.sessionCount > 1 ? `${notice.serviceName} (session ${notice.sessionNumber} of ${notice.sessionCount})` : notice.serviceName,
      formatName(online),
      when,
    ];
    if (kind === 'cancelled') {
      content.push('This session will not take place.');
    } else {
      if (online) {
        if (meet) content.push('Join on Google Meet:', meet);
        else content.push(meetToFollow);
      } else {
        const address = await config.address?.();
        if (address) content.push(`Address: ${address}`);
      }
      if (notice.onboardingFormPending && kind !== 'meet_ready') {
        const link = new URL(`/onboarding/${encodeURIComponent(notice.programme)}`, config.origin);
        link.searchParams.set('purchase', notice.purchaseId);
        content.push('Please fill your Client Onboarding Form before your first session:', link);
      }
    }

    const message = kind === 'reminder' && notice.reminderBeforeMinutes === 1440
      ? preparationReminder(appointmentClock.format(Date.parse(notice.start)))
      : kind === 'reminder' && notice.reminderBeforeMinutes === 120 ? sessionFlow : undefined;
    const draft = render(subjects[kind], content);
    if (message) {
      draft.text = message + '\n\n' + draft.text;
      draft.html = reminderHtml(message, draft.html!);
    }
    const recipients = [{ recipientKey: 'visitor', draft: { to: notice.visitorEmail, ...draft } }];
    if (config.ownerEmail && kind !== 'reminder') {
      const subject = kind === 'confirmation' ? `Session confirmed – ${notice.visitorEmail}, ${when}` : draft.subject;
      recipients.push({ recipientKey: 'owner', draft: {
        to: config.ownerEmail, ...render(subject, [`Client: ${notice.visitorEmail}`, ...content]),
      } });
    }
    return recipients;
  }

  function paymentNotice(notice: PaymentNotice) {
    const amount = new Intl.NumberFormat('en-IN', { style: 'currency', currency: notice.currency }).format(notice.amountMinor / 100);
    const details = [notice.serviceName, formatName(notice.online)];
    switch (notice.kind) {
      case 'receipt_received':
        return render("We've received your payment receipt", [
          ...details, `First session: ${sessionTime(notice.firstSessionStart)}`, `Amount: ${amount}`, `Reference: ${notice.reference}`,
          'Your session will be confirmed in the next 1–2 hours.',
          ...(inWorkingHours(notice.uploadedAt) ? [] : ['Our working hours are Monday to Friday, 12 pm to 5 pm.']),
        ]);
      case 'receipt_to_verify':
        return render(`Payment receipt to verify – ${notice.reference}`, [
          `Client: ${notice.visitorEmail}`, ...details, `Amount: ${amount}`, `Reference: ${notice.reference}`,
          'View this booking in the Owner Area:', new URL(`/owner/bookings/${encodeURIComponent(notice.purchaseId)}`, config.origin),
        ]);
      case 'payment_rejected':
        return render('Action needed for your RUHMAYA booking', [
          `Reason: ${notice.reason}`, 'Please upload your receipt again:',
          new URL(`/booking/result/${encodeURIComponent(notice.purchaseId)}`, config.origin),
          ...(notice.heldUntil === undefined ? [] : [`Your slot is held until ${clock.format(notice.heldUntil)}.`]),
        ]);
    }
  }

  return { notices, paymentNotice };
}
