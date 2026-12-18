import { useState } from 'react';
import { api } from '../ruhmaya/api.js';
import { useNavigation } from '../ruhmaya/navigation.js';
import { IntakeFields } from '../ruhmaya/public-pages.js';
import { paths } from '../ruhmaya/routes.js';
import type { AppRoute, PageProps } from '../ruhmaya/routes.js';
import { clientSignIn, useSessions } from '../ruhmaya/session.js';
import type { ClientAccess } from '../ruhmaya/session.js';
import { useResource } from '../ruhmaya/ui.js';
import { BookPage } from './BookPage.js';
import type { BookingIntegration } from './contracts.js';
import { ResultPage } from './ResultPage.js';
import { SchedulePage } from './SchedulePage.js';
import { bookingReturnParam } from './sign-in-handoff.js';
import { StaffBookings } from './StaffBookings.js';
import { BookingSurface } from './ui.js';
import './booking.css';

function BookRoute({ params, search }: PageProps) {
  const { client, restoreClient } = useSessions();
  const navigation = useNavigation();
  const [revision, refresh] = useState(0);
  const access = useResource(signal => api<ClientAccess | null>('/api/public/client-access', { signal }), 'client-access', revision);
  const identity: BookingIntegration['client'] = access.error || client.status === 'error' ? { state: 'error' } :
    access.loading || (access.data && client.status === 'loading') ? { state: 'loading' } :
      !access.data || client.status === 'unconfigured' ? { state: 'unconfigured' } :
        client.status === 'ready' ? { state: 'authenticated', id: client.account.id } : { state: 'anonymous' };
  return <BookPage serviceId={params.serviceId} signInReturn={search.get(bookingReturnParam) ?? undefined} integration={{
    client: identity,
    clientSignIn: returnTo => access.data ? clientSignIn(access.data, returnTo) : undefined,
    retryIdentity: () => { refresh(value => value + 1); void restoreClient(); },
    navigate: navigation.navigate, enquiryPath: paths.enquiry,
  }}/>;
}

function ResultRoute({ params, search }: PageProps) {
  const { client } = useSessions();
  const purchaseId = params.purchaseId ?? search.get('purchase');
  if (!purchaseId) return <BookRoute params={{}} search={search}/>;
  return client.status === 'ready' ? <ResultPage purchaseId={purchaseId}
    integration={{ client: { state: 'authenticated', id: client.account.id }, enquiryPath: paths.enquiry, Intake: IntakeFields }}/> : null;
}

function StaffRoute({ params, search, schedule }: PageProps & { schedule?: boolean }) {
  const { staff } = useSessions();
  const navigation = useNavigation();
  if (staff.status !== 'ready') return null;
  const integration: BookingIntegration = {
    staff: staff.account,
    intakePath: staff.account.role === 'owner' ? paths.ownerIntake : undefined,
    historyPath: paths.staffHistory,
    sessionToolsPath: navigation.available(paths.sessionTools('session')) ? paths.sessionTools : undefined,
  };
  return <BookingSurface>{schedule ? <SchedulePage integration={integration}/> :
    <StaffBookings purchaseId={params.purchaseId ?? search.get('purchase') ?? undefined} integration={integration}/>}
  </BookingSurface>;
}

export const routes: AppRoute[] = [
  { path: '/intake/:serviceId', title: 'Book an appointment', audience: 'public', Component: BookRoute },
  { path: '/book', title: 'Book an appointment', audience: 'public', Component: BookRoute },
  { path: '/book/:serviceId', title: 'Book an appointment', audience: 'public', Component: BookRoute },
  { path: '/booking/result/:purchaseId', title: 'Booking result', audience: 'client', Component: ResultRoute },
  { path: '/onboarding/:serviceId', title: 'Client intake', audience: 'client', Component: ResultRoute },
  { path: paths.ownerBookings, title: 'Bookings', audience: 'staff', Component: StaffRoute },
  { path: '/owner/bookings/:purchaseId', title: 'Booking details', audience: 'staff', Component: StaffRoute },
  { path: paths.ownerSchedule, title: 'Working hours', audience: 'owner', Component: props => <StaffRoute {...props} schedule/> },
];
