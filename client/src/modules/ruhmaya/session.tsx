import { createContext, useContext, useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { api, ApiError, identityEvents, resetPrivateRequests } from './api.js';
import type { ApiAudience } from './api.js';
import { useIntakeReceipts } from './intake-receipts.js';
import { localURL } from './navigation.js';

export type Staff = { kind: 'staff'; id: string; role: 'owner' | 'instructor' };
export type Client = { kind: 'client'; id: string };
export type ClientAccess = { signInPath: string; signInBeforeIntake: boolean; signOutPath?: string };
type Identity = Staff | Client;
type Session<T> =
  | { status: 'loading' | 'signed-out' | 'expired' | 'unconfigured' }
  | { status: 'error'; error: unknown }
  | { status: 'ready'; account: T };

function sameIdentity(first: Identity, second: Identity) {
  return first.id === second.id && first.kind === second.kind &&
    (first.kind !== 'staff' || second.kind !== 'staff' || first.role === second.role);
}

function useSession<T extends Identity>(audience: ApiAudience, active: boolean) {
  const { clear } = useIntakeReceipts();
  const [state, setState] = useState<Session<T>>({ status: 'loading' });
  const current = useRef(state);
  const pending = useRef<AbortController | null>(null);
  const changing = useRef(false);
  const channel = useRef<BroadcastChannel | null>(null);
  const path = audience === 'staff' ? '/api/staff/session' : '/api/client/session';

  function update(next: Session<T>) {
    const previous = current.current;
    if (previous.status === 'ready' && (next.status !== 'ready' || !sameIdentity(previous.account, next.account))) {
      resetPrivateRequests(audience);
      clear();
    }
    current.current = next;
    setState(next);
  }

  async function restore() {
    if (changing.current) return;
    pending.current?.abort();
    const request = new AbortController();
    pending.current = request;
    try {
      const account = await api<T>(path, { signal: request.signal, audience, handleExpiry: false });
      if (!request.signal.aborted) update({ status: 'ready', account });
    } catch (error) {
      if (request.signal.aborted) return;
      if (error instanceof ApiError && error.status === 401) {
        update({ status: ['ready', 'expired'].includes(current.current.status) ? 'expired' : 'signed-out' });
      } else if (audience === 'client' && error instanceof ApiError && error.status === 404) {
        update({ status: 'unconfigured' });
      } else {
        update({ status: 'error', error });
      }
    } finally {
      if (pending.current === request) pending.current = null;
    }
  }

  useEffect(() => {
    if (!active) return;
    void restore();
    const onResume = () => { if (document.visibilityState === 'visible') void restore(); };
    const onExpired = (event: Event) => {
      if ((event as CustomEvent<ApiAudience>).detail !== audience || changing.current) return;
      pending.current?.abort();
      clear();
      update({ status: 'expired' });
    };
    if (typeof BroadcastChannel !== 'undefined') {
      channel.current = new BroadcastChannel('ruhmaya-' + audience + '-session');
      channel.current.onmessage = () => {
        if (changing.current) return;
        update({ status: 'loading' });
        void restore();
      };
    }
    window.addEventListener('focus', onResume);
    window.addEventListener('pageshow', onResume);
    identityEvents.addEventListener('expired', onExpired);
    return () => {
      pending.current?.abort();
      channel.current?.close();
      channel.current = null;
      window.removeEventListener('focus', onResume);
      window.removeEventListener('pageshow', onResume);
      identityEvents.removeEventListener('expired', onExpired);
    };
  }, [active, audience]);

  return {
    state, restore,
    beginSignOut() {
      changing.current = true;
      pending.current?.abort();
      update({ status: 'loading' });
    },
    change(next: Session<T>) {
      changing.current = false;
      pending.current?.abort();
      update(next);
      channel.current?.postMessage('session-changed');
    },
    async recover() {
      changing.current = false;
      await restore();
    }
  };
}

type Sessions = {
  staff: Session<Staff>;
  client: Session<Client>;
  restoreStaff: () => Promise<void>;
  restoreClient: () => Promise<void>;
  signIn: (username: string, password: string, signal: AbortSignal) => Promise<Staff>;
  signOut: (signal: AbortSignal) => Promise<void>;
};

const SessionContext = createContext<Sessions | null>(null);

export function SessionProvider({ children, staffActive, clientActive }: {
  children: ReactNode; staffActive: boolean; clientActive: boolean;
}) {
  const staff = useSession<Staff>('staff', staffActive);
  const client = useSession<Client>('client', clientActive);
  const receipts = useIntakeReceipts();
  return <SessionContext.Provider value={{
    staff: staff.state, client: client.state, restoreStaff: staff.restore, restoreClient: client.restore,
    async signIn(username, password, signal) {
      const account = await api<Staff>('/api/staff/session', { method: 'POST', body: { username, password }, signal });
      staff.change({ status: 'ready', account });
      return account;
    },
    async signOut(signal) {
      staff.beginSignOut();
      receipts.clear();
      try {
        await api('/api/staff/session', { method: 'DELETE', signal });
        staff.change({ status: 'signed-out' });
      } catch (error) {
        await staff.recover();
        throw error;
      }
    }
  }}>{children}</SessionContext.Provider>;
}

export function useSessions() {
  const sessions = useContext(SessionContext);
  if (!sessions) throw new Error('Identity requires the RUHMAYA shell.');
  return sessions;
}

export function clientSignIn(access: ClientAccess, returnTo: string) {
  const url = localURL(access.signInPath);
  const destination = localURL(returnTo);
  if (!url || !destination) return;
  url.searchParams.set('returnTo', destination.pathname + destination.search);
  return url.pathname + url.search;
}

export type { Session };
