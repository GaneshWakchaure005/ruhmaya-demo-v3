import { api, ApiError } from './api.js';
import { useNavigation } from './navigation.js';
import { Action, Notice, Panel, RequestError, useFormAction, useResource } from './ui.js';

const messages = new Map([
  ['expired', 'The Google linking request expired or belongs to another session. Start again.'],
  ['cancelled', 'Google account linking was cancelled.'],
  ['unverified', 'RUHMAYA could not verify the Google account. Try linking again.'],
  ['conflict', 'This account could not be linked because a mapping already exists.']
]);

export function GoogleAccountLink({ audience }: { audience: 'client' | 'owner' }) {
  const endpoint = '/api/' + audience + '/google-account';
  const status = useResource(signal => api<{ linked: boolean }>(endpoint, { signal }), endpoint);
  const action = useFormAction();
  const notice = messages.get(useNavigation().search.get('googleLink') ?? '');
  if (status.loading || (status.error instanceof ApiError && status.error.status === 404)) return null;
  return <Panel title="Google Meet account">
    {status.error ? <RequestError error={status.error}/> : status.data?.linked ?
      <p role="status">Google account linked and verified.</p> : <div className="rm-stack">
        <p>Choose the Google account you use to join your appointments. Recording consent is requested separately.</p>
        {notice && <Notice>{notice}</Notice>}
        {action.error ? <RequestError error={action.error}/> : null}
        <div className="rm-actions"><Action disabled={action.pending} onClick={() => void action.perform(async signal => {
          const { url } = await api<{ url: string }>(endpoint + '/start', { method: 'POST', signal });
          const destination = new URL(url);
          if (destination.origin !== 'https://accounts.google.com' || destination.pathname !== '/o/oauth2/v2/auth') {
            throw new Error('Invalid Google authorization URL.');
          }
          window.location.assign(destination.href);
        })}>Link Google Account</Action></div>
      </div>}
  </Panel>;
}
