import { useState } from 'react';
import { Eye, EyeOff } from 'lucide-react';
import { api, ApiError } from './api.js';
import { localURL } from './navigation.js';
import type { PageProps } from './routes.js';
import { clientSignIn } from './session.js';
import type { ClientAccess } from './session.js';
import { Action, ActionLink, Field, Notice, Page, RequestError, useFormAction, useResource } from './ui.js';

function accountError(error: unknown) {
  if (error instanceof ApiError) {
    if (error.status === 401) return 'The email or password was incorrect.';
    if (error.status === 409) return 'An account with this email already exists. Please sign in.';
    if (error.status === 429) return 'Too many attempts. Please try again later.';
    if (error.status === 400) return 'Check your email and password and try again.';
  }
  return 'Could not reach the account service. Please try again.';
}

export function ClientAccount({ search }: PageProps) {
  const [register, setRegister] = useState(false);
  const [visible, setVisible] = useState(false);
  const action = useFormAction();
  const access = useResource(signal => api<ClientAccess | null>('/api/public/client-access', { signal }), 'client-access');
  const destination = localURL(search.get('returnTo') ?? '/services');
  const returnTo = destination && /^\/(book|intake|onboarding|booking|client|services)(\/|$)/.test(destination.pathname)
    && destination.pathname !== '/client/sign-in' ? destination.href : '/services';
  const landing = new URL(returnTo, window.location.origin);
  const providerSignIn = access.data && access.data.signInPath !== '/client/sign-in' &&
    clientSignIn(access.data, landing.pathname + landing.search);
  if (access.loading || access.error || providerSignIn) return <div className="rm-staff-signin rm-client-account">
    <Page title="Sign in" narrow intro="Welcome back to Ruhmaya.">
      {access.loading ? <Notice>Checking client access…</Notice> : access.error ? <RequestError error={access.error}/>
        : providerSignIn && <ActionLink href={providerSignIn}>Sign in</ActionLink>}
    </Page>
  </div>;
  return <div className="rm-staff-signin rm-client-account">
    <Page title={register ? 'Create account' : 'Sign in'} narrow
      intro={register ? 'Create your Ruhmaya client account.' : 'Welcome back to Ruhmaya.'}>
      <form className="rm-form" onSubmit={event => {
        const fields = new FormData(event.currentTarget);
        void action.perform(async signal => {
          await api(register ? '/api/public/accounts/register' : '/api/public/accounts/login', {
            method: 'POST', signal, body: Object.fromEntries(fields)
          });
          window.location.replace(returnTo);
        }, { event });
      }}>
        {action.error ? <Notice tone="error">{accountError(action.error)}</Notice> : null}
        <Field label="Email address">
          {props => <input {...props} name="email" type="email" autoComplete="username" required maxLength={254}/>}
        </Field>
        <Field label="Password" hint={register ? 'Use at least 12 characters.' : undefined}>
          {props => <div className="rm-password">
            <input {...props} key={String(register)} name="password" type={visible ? 'text' : 'password'}
              autoComplete={register ? 'new-password' : 'current-password'} required minLength={register ? 12 : 1} maxLength={512}/>
            <button type="button" aria-label={visible ? 'Hide password' : 'Show password'} onClick={() => setVisible(!visible)}>
              {visible ? <EyeOff size={19}/> : <Eye size={19}/>}
            </button>
          </div>}
        </Field>
        <Action type="submit" disabled={action.pending}>
          {action.pending ? 'Please wait…' : register ? 'Create account' : 'Sign in'}
        </Action>
      </form>
      <p className="rm-account-switch">
        {register ? 'Already have an account?' : 'New to Ruhmaya?'}{' '}
        <button type="button" disabled={action.pending} onClick={() => {
          action.setError(undefined);
          setVisible(false);
          setRegister(!register);
        }}>{register ? 'Sign in' : 'Create account'}</button>
      </p>
    </Page>
  </div>;
}
