import type { ComponentType } from 'react';
import type { api } from '../ruhmaya/api.js';

export type ApiRequest = typeof api;

export interface Amount { amountMinor: number; currency: string }
export type ManualPaymentAttempt = Amount & { attemptId: string; reference: string } & (
  { demo: true } | { demo?: false; payeeName: string; upiId: string; qrUrl: string }
);
export interface Service extends Amount {
  programme?: string;
  format?: 'online' | 'in_person';
  id: string;
  name: string;
  description: string | null;
  durationMinutes: number | null;
  sessionCount: number | null;
  programmeWeeks: number | null;
  priceBasis: 'programme' | 'session' | null;
  intakeRequired: boolean | null;
  schedulingEligible: boolean;
  pendingTerms: readonly string[];
}

export interface Slot { start: string; end: string }
export interface Availability { zone: string; slots: Slot[] }
export type AppointmentStatus = 'awaiting_payment' | 'confirmation_pending' | 'confirmed' | 'unavailable' | 'cancelled' | 'expired';
type CalendarStatus = 'not_requested' | 'pending' | 'ready' | 'failed' | 'cancelled';
type DeliveryStatus = 'not_requested' | 'queued' | 'sending' | 'accepted' | 'delivered' | 'failed' | 'cancelled';
type PaymentStatus = 'not_started' | 'pending' | 'successful' | 'failed' | 'cancelled';

export interface Appointment extends Slot {
  sessionId: string;
  zone: string;
  status: AppointmentStatus;
  eventStatus: CalendarStatus;
  meetStatus: CalendarStatus;
  instructorId?: string;
  joinUrl?: string;
  email?: { appointmentNotice: DeliveryStatus; joiningInstructions: DeliveryStatus };
}

export type NextAction = 'upload_receipt' | 'awaiting_verification' | 'checkout' | 'resume_checkout' | 'retry_payment' | 'wait_for_payment' |
  'fill_onboarding_form' | 'wait_for_confirmation' | 'view_appointment' | 'contact_staff';

export interface PurchaseResult {
  purchaseId: string;
  service: { id: string; name: string; sessionCount: number };
  payment: Amount & { status: PaymentStatus; refundedMinor: number; rejectionReason?: string };
  sessions: Appointment[];
  holdUntil?: string;
  expiresAt: string;
  nextAction: NextAction;
}
export interface BookingPage {
  items: (PurchaseResult & { attention: string[] })[];
  next?: string;
}
interface EmailDelivery {
  id: string;
  status: DeliveryStatus;
  dueAt: number;
  failure?: string;
  booking?: { kind: string; revision: number };
  attempts: { startedAt: number; endedAt?: number; status: string; failure?: string }[];
}
interface StaffAppointment extends Omit<Appointment, 'email'> {
  revision: number;
  calendar: { joinUrl?: string; eventId?: string; conferenceRequestId?: string; failure?: string; nextCheck?: number };
  links?: { intake?: { _id: string }; extra?: unknown };
  email?: EmailDelivery[];
}
export interface StaffPurchase {
  purchaseId: string;
  service: { id: string; name: string; sessionCount: number };
  clientId?: string;
  instructorId?: string;
  expiresAt: string;
  paidAttemptId?: string;
  attention: string[];
  payment: (Amount & {
    attemptId: string;
    status: PaymentStatus;
    refundedMinor: number;
    createdAt: number;
    updatedAt: number;
    method?: 'manual_upi' | 'gateway';
    receipt?: { duplicateOf?: string[] };
    reference?: string;
    providerAttemptId?: string;
    verificationIssue?: string;
  })[];
  sessions: StaffAppointment[];
}

export interface SyncedCalendarEvent {
  eventId: string;
  start: string;
  end: string;
  timeZone: string;
  status: 'confirmed' | 'tentative' | 'cancelled';
  transparency: 'opaque' | 'transparent';
  allDay: boolean;
  summary?: string;
  meetUrl?: string;
  isBooking: boolean;
  sessionId?: string;
  syncedAt: string;
}

export interface CalendarSyncView {
  connected: boolean;
  calendarId: string;
  sync: {
    calendarId: string;
    timeZone?: string;
    status: 'idle' | 'ok' | 'failed';
    lastAttemptAt?: number;
    lastSyncedAt?: number;
    lastError?: string;
    eventCount: number;
  };
  events: SyncedCalendarEvent[];
}

export interface InstructorScheduleView {
  instructorId: string;
  configured: boolean;
  active: boolean;
  zone?: string;
  hours?: { weekday: number; startMinute: number; endMinute: number }[];
  blocked: { start: number; end: number; reason?: string }[];
}

export interface Schedule {
  zone: string;
  stepMinutes: number;
  noticeMinutes: number;
  horizonDays: number;
  hours: { weekday: number; startMinute: number; endMinute: number }[];
}

export type StaffIdentity = { kind: 'staff'; id: string; role: 'owner' | 'instructor' };
export interface AcceptedIntake { serviceId: string; intakeId: string; receiptToken?: string }
export interface IntakeProps {
  serviceId: string;
  onAccepted: (receipt: AcceptedIntake) => void;
}
export interface BookingIntegration {
  request?: ApiRequest;
  client?: { state: 'loading' | 'anonymous' | 'unconfigured' | 'error' } | { state: 'authenticated'; id: string };
  clientSignIn?: (returnTo: string) => string | undefined;
  retryIdentity?: () => void;
  navigate?: (href: string) => void;
  clearIntake?: (serviceId: string) => void;
  staff?: StaffIdentity;
  Intake?: ComponentType<IntakeProps>;
  acceptedIntake?: AcceptedIntake;
  intakePath?: (intakeId: string) => string;
  historyPath?: (clientId: string) => string;
  sessionToolsPath?: (sessionId: string) => string;
  enquiryPath?: string;
}
