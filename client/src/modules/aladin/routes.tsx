import { invalidateBookingReads } from '../booking/support.js';
import { paths } from '../ruhmaya/routes.js';
import type { AppRoute } from '../ruhmaya/routes.js';
import { useSessions } from '../ruhmaya/session.js';
import { ClientAssistant, VisitorAssistant } from './Assistants.js';
import { PrivateThread } from './PrivateThread.js';
import { ReflectionRoute } from './ReflectionRoom.js';
import { StaffSessionTools } from './StaffSessionTools.js';

export const routes: AppRoute[] = [
  { path: paths.reflect, title: 'Reflection Room', audience: 'public', Component: ReflectionRoute },
  { path: paths.visitorAssistant, title: 'Visitor assistant', audience: 'public', Component: () =>
    <div className="st-route"><VisitorAssistant/></div> },
  { path: paths.clientAssistant, title: 'Client assistant', audience: 'client', Component: ({ search }) => {
    const { client } = useSessions();
    return client.status === 'ready'
      ? <div className="st-route"><ClientAssistant identityKey={client.account.id} sessionId={search.get('sessionId') || undefined}/></div>
      : null;
  } },
  { path: '/client/clients/:clientId/chat/:threadId', title: 'Private conversation', audience: 'client', Component: ({ params }) => {
    const { client } = useSessions();
    if (client.status !== 'ready') return null;
    if (client.account.id !== params.clientId) return <p role="alert">This conversation is unavailable to your account.</p>;
    return <div className="st-route"><PrivateThread audience="client" identityKey={client.account.id}
      clientId={client.account.id} threadId={params.threadId}/></div>;
  } },
  { path: '/owner/clients/:clientId/chat/:threadId', title: 'Private conversation', audience: 'staff', Component: ({ params }) => {
    const { staff } = useSessions();
    return staff.status === 'ready'
      ? <div className="st-route"><PrivateThread audience="owner" identityKey={staff.account.id}
        clientId={params.clientId} threadId={params.threadId}/></div>
      : null;
  } },
  { path: '/owner/sessions/:sessionId', title: 'Staff session tools', audience: 'staff', Component: ({ params }) => {
    const { staff } = useSessions();
    return staff.status === 'ready'
      ? <div className="st-route"><StaffSessionTools identityKey={staff.account.id} sessionId={params.sessionId}
        onBookingRefresh={() => invalidateBookingReads()}/></div>
      : null;
  } }
];
