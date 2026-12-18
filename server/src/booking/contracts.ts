import type { IncomingHttpHeaders } from 'node:http';

export class BookingError extends Error {
  constructor(readonly status: number, readonly code: string, readonly details?: unknown) {
    super(code);
  }
}

export const minute = 60_000;
export const day = 1440 * minute;
export type Interval = { start: number; end: number };
export type Schedule = {
  zone: string;
  stepMinutes: number;
  noticeMinutes: number;
  horizonDays: number;
  hours: { weekday: number; startMinute: number; endMinute: number }[];
};

export type Service = {
  id: string;
  programme?: string;
  name: string;
  amountMinor: number;
  currency: string;
  durationMinutes: number;
  sessionCount: 1 | 4;
  requiresIntake: boolean;
  online: boolean;
};

export type Buyer = { ownerId: string; clientId?: string; email: string };
export type Target = {
  purchaseId?: string;
  sessionId?: string;
  ownerId?: string;
  clientId?: string;
  instructorId?: string;
  serviceId?: string;
  source?: MailSource;
};
export type Action =
  | 'availability' | 'purchase:create' | 'purchase:read' | 'checkout'
  | 'client:bookings' | 'session:read' | 'session:reschedule' | 'session:cancel' | 'meet:read'
  | 'staff:list' | 'staff:read' | 'staff:schedule' | 'instructor:schedule' | 'staff:resolve'
  | 'staff:payment' | 'staff:calendar' | 'email:submit' | 'email:read';

export type Access<P> = {
  buyer(principal: P): Promise<Buyer | undefined>;
  allows(principal: P, action: Action, target: Target): Promise<boolean>;
  acceptedIntake(input: { reference: string; buyer: Buyer; serviceId: string; programme?: string; receiptToken?: string }): Promise<boolean>;
  hasAcceptedIntake?(clientId: string): Promise<boolean>;
  instructor?(clientId: string): Promise<string | undefined>;
  isInstructor?(instructorId: string): boolean;
  approvedEmail?(principal: P, source: MailSource, draft: Draft, target: Target): Promise<boolean>;
  staffLinks?(principal: P, target: Target & { intakeId?: string }): Promise<unknown>;
};

export type AppointmentStatus = 'awaiting_payment' | 'confirmation_pending' | 'unavailable' | 'confirmed' | 'cancelled' | 'expired';
export type Purchase = {
  _id: string;
  requestKey: string;
  requestHash: string;
  buyer: Buyer;
  instructorId?: string;
  service: Service;
  intakeId?: string;
  sessionIds: string[];
  createdAt: number;
  expiresAt: number;
  holdsSlot?: true;
  holdUntil?: number;
  unpaidClosedAt?: number;
  attemptIds: string[];
  paidAttemptId?: string;
  confirmAt?: number;
  attention: ('slot_unavailable' | 'paid_after_expiry_or_cancellation' | 'multiple_payments' | 'provider_mismatch' | 'refund' | 'calendar_unavailable' | 'receipt_to_verify')[];
};

export type CalendarState = {
  eventId: string;
  conferenceRequestId: string;
  event: 'not_requested' | 'pending' | 'ready' | 'failed' | 'cancelled';
  meet: 'not_requested' | 'pending' | 'ready' | 'failed' | 'cancelled';
  appliedRevision?: number;
  joinUrl?: string;
  failure?: 'calendar_sync_failed' | 'conference_failed';
  dueAt?: number;
  lease?: { id: string; expiresAt: number };
};

export type Appointment = Interval & {
  _id: string;
  purchaseId: string;
  clientId?: string;
  instructorId?: string;
  zone: string;
  status: AppointmentStatus;
  revision: number;
  calendar: CalendarState;
};

export type AppointmentView = {
  sessionId: string;
  start: string;
  end: string;
  zone: string;
  status: AppointmentStatus;
  eventStatus: CalendarState['event'];
  meetStatus: CalendarState['meet'];
  instructorId?: string;
};

export type Amount = { amountMinor: number; currency: string };
export type Checkout = Amount & {
  attemptId: string;
  purchaseId: string;
  serviceId: string;
};
export type PaymentStatus = 'pending' | 'successful' | 'failed' | 'cancelled';
export type ReceiptContentType = 'image/jpeg' | 'image/png' | 'image/webp' | 'application/pdf';
export type PaymentObservation = Checkout & {
  eventId: string;
  providerAttemptId: string;
  status: PaymentStatus;
  refundedMinor?: number;
};
export type PaymentAttempt = Checkout & {
  _id: string;
  status: PaymentStatus;
  refundedMinor: number;
  createdAt: number;
  updatedAt: number;
  providerAttemptId?: string;
  checkoutUrl?: string;
  verificationIssue?: 'provider_mismatch';
  method?: 'gateway' | 'manual_upi';
  reference?: string;
  receipt?: {
    fileId: string;
    uploadedAt: number;
    contentType: ReceiptContentType;
    size: number;
    sha256: string;
    utr?: string;
  };
  review?: { decision: 'approve' | 'reject'; by: string; at: number; reason?: string };
};

export function clientRejectionReason(attempt?: PaymentAttempt) {
  const review = attempt?.review;
  if (review?.decision !== 'reject' || !review.reason) return;
  return review.reason.replace(/(?<!\d)\d{12}(?!\d)/g, '[removed]');
}

export type Webhook = { headers: IncomingHttpHeaders; body: Buffer };
export interface Gateway {
  /** Must reuse the same provider attempt on replay of attemptId, including after a timeout. */
  createCheckout(quote: Checkout): Promise<{ providerAttemptId: string; url: string }>;
  /** Authenticate the raw message and verify any required server-to-server payment data. */
  verify(message: Webhook): Promise<PaymentObservation | undefined>;
  /** Authenticated provider read for staff reconciliation. */
  inspect(attempt: Checkout & { providerAttemptId: string }): Promise<PaymentObservation | undefined>;
}

export type CalendarInput = Interval & {
  sessionId: string;
  eventId: string;
  conferenceRequestId: string;
  zone: string;
  serviceName: string;
  online: boolean;
  revision: number;
};
export type CalendarResult =
  | { meet: 'not_requested' | 'pending' | 'failed' }
  | { meet: 'ready'; joinUrl: string };
export type CalendarSyncItem = {
  eventId: string;
  status: 'confirmed' | 'tentative' | 'cancelled';
  transparency: 'opaque' | 'transparent';
  allDay: boolean;
  start?: number;
  end?: number;
  timeZone: string;
  summary?: string;
  meetUrl?: string;
  etag?: string;
  updatedAt?: number;
  sessionId?: string;
  bookingRevision?: number;
};
export type CalendarSyncPage = {
  calendarId: string;
  timeZone: string;
  items: CalendarSyncItem[];
  nextPageToken?: string;
  nextSyncToken?: string;
};
export type CalendarListOptions = {
  timeMin?: number;
  timeMax?: number;
  syncToken?: string;
  pageToken?: string;
  singleEvents?: boolean;
  showDeleted?: boolean;
};
export type ExternalCalendarEvent = {
  _id: string;
  calendarId: string;
  eventId: string;
  instructorId?: string;
  sessionId?: string;
  bookingRevision?: number;
  status: 'confirmed' | 'tentative' | 'cancelled';
  transparency: 'opaque' | 'transparent';
  allDay: boolean;
  start: number;
  end: number;
  timeZone: string;
  summary?: string;
  meetUrl?: string;
  etag?: string;
  updatedAt?: number;
  syncedAt: number;
};
export type CalendarSyncState = {
  _id: string;
  calendarId: string;
  instructorId?: string;
  timeZone?: string;
  status: 'idle' | 'ok' | 'failed';
  syncToken?: string;
  windowStart?: number;
  windowEnd?: number;
  lastAttemptAt?: number;
  lastSyncedAt?: number;
  lastError?: string;
  eventCount: number;
};
export type InstructorSchedule = {
  _id: string;
  instructorId: string;
  active: boolean;
  zone?: string;
  hours?: { weekday: number; startMinute: number; endMinute: number }[];
  blocked: { start: number; end: number; reason?: string }[];
  revision: number;
  updatedAt: number;
};
export type InstructorScheduleInput = Omit<InstructorSchedule, '_id' | 'instructorId' | 'revision' | 'updatedAt'>;
export interface Calendar {
  calendarId?: string;
  /** An availability-only adapter does not provision or update Calendar events or Meet links. */
  syncEnabled?: boolean;
  busy(interval: Interval, excludeEventId?: string): Promise<Interval[]>;
  sync(input: CalendarInput): Promise<CalendarResult>;
  cancel(input: CalendarInput): Promise<void>;
  listEvents?(options: CalendarListOptions): Promise<CalendarSyncPage>;
}

export type MailSource = { type: 'intake' | 'enquiry' | 'follow_up' | 'booking' | 'payment'; id: string };
export type FollowUpGuard = { sessionId: string; revision: number };
export type Draft = { to: string; subject: string; text: string; html?: string };
export type BookingNoticeKind = 'confirmation' | 'rescheduled' | 'cancelled' | 'reminder' | 'meet_ready';
export type PaymentNoticeKind = 'receipt_received' | 'receipt_to_verify' | 'payment_rejected';
export type NoticeKind = BookingNoticeKind | PaymentNoticeKind;
export type Notice = {
  kind: BookingNoticeKind;
  serviceName: string;
  programme: string;
  online: boolean;
  start: string;
  end: string;
  zone: string;
  purchaseId: string;
  sessionId: string;
  sessionNumber: number;
  sessionCount: number;
  programmeSessions?: readonly { number: number; start: string; zone: string; status: AppointmentStatus }[];
  visitorEmail: string;
  localStart: string;
  localEnd: string;
  joinUrl?: string;
  reminderBeforeMinutes?: number;
  onboardingFormPending?: boolean;
};
export type PaymentNotice = { purchaseId: string; serviceName: string; online: boolean; visitorEmail: string } & Amount & (
  | { kind: 'receipt_received'; reference: string; firstSessionStart: number; uploadedAt: number }
  | { kind: 'receipt_to_verify'; reference: string }
  | { kind: 'payment_rejected'; reason: string; heldUntil?: number }
);
export type MailDelivery = 'queued' | 'sending' | 'accepted' | 'delivered' | 'failed' | 'cancelled';
export type MailReceipt = { eventId: string; mailId: string; providerMessageId: string; status: 'delivered' | 'failed' };
export interface MailProvider {
  /** Honour the deadline and deduplicate on id across retries, including ambiguous timeouts. */
  send(input: Draft & { id: string }, signal: AbortSignal, firstAttemptAt: number): Promise<{ providerMessageId: string }>;
  verify?(message: Webhook): Promise<MailReceipt | undefined>;
}
export type MailRecord = Draft & {
  _id: string;
  source: MailSource;
  status: MailDelivery;
  dueAt: number;
  createdAt: number;
  providerMessageId?: string;
  booking?: {
    purchaseId: string; sessionId: string; revision: number; kind: BookingNoticeKind | 'follow_up';
    includesJoiningDetails?: boolean; reminderBeforeMinutes?: number;
  };
  attempts: { startedAt: number; endedAt?: number; status: 'sending' | 'accepted' | 'failed'; failure?: string }[];
  lease?: { id: string; expiresAt: number };
  failure?: string;
};

export type BookingPolicy = {
  flow: 'pay_before_confirmation_without_hold';
  unpaidMinutes: number;
  maxPaymentAttempts: number;
  reviewWindowMinutes?: number;
  reminderBeforeMinutes?: number[];
  ownerEmail?: string;
  eligible?(buyer: Buyer, service: Service): Promise<boolean>;
  /** Required for programmes. Use the business zone and the full proposed schedule. */
  programme?(input: {
    operation: 'create' | 'resolve' | 'reschedule' | 'cancel';
    service: Service;
    previous: readonly Appointment[];
    proposed: readonly Appointment[];
  }): boolean;
  change(input: {
    operation: 'reschedule' | 'cancel' | 'resolve';
    purchase: Purchase;
    session?: Appointment;
    starts: readonly number[];
    now: number;
  }): boolean;
  /** The configured sender is owned by MailProvider. Return approved recipients and copy. */
  notices?(notice: Notice): readonly { recipientKey: string; draft: Draft }[] | Promise<readonly { recipientKey: string; draft: Draft }[]>;
  paymentNotice?(notice: PaymentNotice): Pick<Draft, 'subject' | 'text' | 'html'>;
};

export type BookingDependencies<P> = {
  access: Access<P>;
  catalogue(serviceId: string): Promise<Service | undefined>;
  policy: BookingPolicy;
  calendar: Calendar;
  calendarSyncIntervalMs?: number;
  gateway?: Gateway;
  demoManualPayment?: boolean;
  paymentSettings?: () => Promise<{ upiId?: string; payeeName?: string; qrFileId?: string; inPersonAddress?: string }>;
  staffActorId?(principal: P): string | undefined;
  mail?: MailProvider;
  publishConfirmations?: boolean;
  now?: () => number;
  onWorkQueued?: () => void;
};

export interface BookingConfirmation {
  _id: string;
  sessionId: string;
  clientId: string;
  revision: number;
  occurredAt: number;
  published: boolean;
}

export const purchaseTarget = (purchase: Purchase, sessionId?: string): Target => ({
  purchaseId: purchase._id,
  sessionId,
  ownerId: purchase.buyer.ownerId,
  clientId: purchase.buyer.clientId,
  serviceId: purchase.service.id,
});

export async function isOnboardingFormPending<P>(purchase: Purchase, access: Access<P>) {
  if (!purchase.service.requiresIntake || purchase.intakeId) return false;
  const clientId = purchase.buyer.clientId;
  return !clientId || !await access.hasAcceptedIntake?.(clientId);
}

export async function requireAccess<P>(access: Access<P>, principal: P, action: Action, target: Target = {}) {
  if (!await access.allows(principal, action, target)) throw new BookingError(403, 'forbidden');
}
