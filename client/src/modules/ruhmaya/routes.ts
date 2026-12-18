import type { ComponentType } from 'react';

export type Audience = 'public' | 'staff' | 'owner' | 'client';
export type PageProps = { params: Record<string, string>; search: URLSearchParams };
export type AppRoute = {
  path: string;
  title: string;
  audience: Audience;
  Component: ComponentType<PageProps>;
};

const segment = encodeURIComponent;

export const paths = {
  home: '/',
  services: '/services',
  enquiry: '/enquiry',
  intake: (serviceId: string) => '/intake/' + segment(serviceId),
  signIn: '/staff/sign-in',
  staff: '/staff',
  ownerServices: '/owner/services',
  ownerIntakes: '/owner/intakes',
  ownerEnquiries: '/owner/enquiries',
  ownerIntake: (id: string) => '/owner/intakes/' + segment(id),
  ownerEnquiry: (id: string) => '/owner/enquiries/' + segment(id),
  staffHistory: (clientId: string) => '/owner/clients/' + segment(clientId) + '/history',
  clientHistory: '/client/history',
  book: (serviceId: string) => '/book/' + segment(serviceId),
  bookingResult: (id: string) => '/booking/result/' + segment(id),
  ownerBookings: '/owner/bookings',
  ownerBooking: (id: string) => '/owner/bookings/' + segment(id),
  ownerSchedule: '/owner/schedule',
  reflect: '/reflect',
  visitorAssistant: '/assistant',
  clientAssistant: '/client/assistant',
  thread: (clientId: string, threadId: string, audience: 'owner' | 'client') =>
    '/' + audience + '/clients/' + segment(clientId) + '/chat/' + segment(threadId),
  sessionTools: (sessionId: string) => '/owner/sessions/' + segment(sessionId),
  brainer: '/brainer/'
} as const;

export function matchPath(pattern: string, pathname: string) {
  const parts = pattern.replace(/\/$/, '').split('/');
  const values = pathname.replace(/\/$/, '').split('/');
  if (parts.length !== values.length) return;
  const params: PageProps['params'] = {};
  for (const [index, part] of parts.entries()) {
    const value = values[index];
    if (!part.startsWith(':')) {
      if (part !== value) return;
      continue;
    }
    if (!value) return;
    try {
      params[part.slice(1)] = decodeURIComponent(value);
    } catch {
      return;
    }
  }
  return params;
}
