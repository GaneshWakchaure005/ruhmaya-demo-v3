import { GoogleAccountLink } from './GoogleAccountLink.js';
import { useEffect, useState } from 'react';
import { api, ApiError } from './api.js';
import { localURL, useNavigation } from './navigation.js';
import type { Service } from './public-pages.js';
import { paths } from './routes.js';
import type { PageProps } from './routes.js';
import { useSessions } from './session.js';
import { Action, ActionLink, Field, Notice, Page, Panel, RequestError, formatStatus, issue, useFormAction, useResource } from './ui.js';

export const clientIdPattern = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

export function SignInPage({ search }: PageProps) {
  const navigation = useNavigation();
  const { staff, signIn } = useSessions();
  const action = useFormAction();
  const requested = search.get('returnTo');
  const expired = staff.status === 'expired' || search.get('reason') === 'expired';

  useEffect(() => {
    if (staff.status !== 'ready') return;
    const destination = requested && localURL(requested);
    const target = destination && navigation.staffDestination(destination.pathname, staff.account.role) ? requested : paths.staff;
    navigation.navigate(target || paths.staff, true);
  }, [staff, requested, navigation]);

  const checking = staff.status === 'loading' || staff.status === 'ready';
  return <div className="rm-staff-signin">
    <Page title="Staff sign-in" intro={checking ? undefined : 'Use your RUHMAYA staff account to open the workspace.'} narrow>
      {checking ? <Notice>Checking staff session…</Notice> :
        <form className="rm-form" onSubmit={event => {
          const fields = new FormData(event.currentTarget);
          void action.perform(async signal => {
            await signIn(String(fields.get('username')), String(fields.get('password')), signal);
          }, { event });
        }}>
          {expired && <Notice>Your session expired. Sign in again to continue.</Notice>}
          {action.error instanceof ApiError && action.error.status === 401 ? <Notice tone="error">The username or password was incorrect.</Notice>
            : action.error instanceof ApiError && action.error.status === 429 ? <Notice tone="error">Too many attempts. Try signing in again later.</Notice>
              : <RequestError error={action.error}/>}
          <Field label="Username" error={issue(action.error, 'username')}>
            {props => <input {...props} name="username" autoComplete="username" autoCapitalize="none" required maxLength={254}/>}
          </Field>
          <Field label="Password" error={issue(action.error, 'password')}>
            {props => <input {...props} name="password" type="password" autoComplete="current-password" required maxLength={512}/>}
          </Field>
          <div className="rm-actions"><Action type="submit" disabled={action.pending}>{action.pending ? 'Signing in…' : 'Sign in'}</Action></div>
        </form>}
    </Page>
  </div>;
}

export function StaffPage() {
  const { staff } = useSessions();
  const navigation = useNavigation();
  const [error, setError] = useState<string>();
  if (staff.status !== 'ready') return null;
  return <Page title="Staff workspace">
    <div className="rm-stack">
      {staff.account.role === 'instructor' && <GoogleAccountLink audience="owner"/>}
      {staff.account.role === 'owner' && <Panel title="Manage RUHMAYA"><div className="rm-actions">
        <ActionLink href={paths.ownerServices} tone="secondary">Services</ActionLink>
        <ActionLink href={paths.ownerIntakes} tone="secondary">Intakes</ActionLink>
        <ActionLink href={paths.ownerEnquiries} tone="secondary">Enquiries</ActionLink>
        {navigation.available(paths.ownerBookings) && <ActionLink href={paths.ownerBookings} tone="secondary">Bookings</ActionLink>}
        {navigation.available(paths.ownerSchedule) && <ActionLink href={paths.ownerSchedule} tone="secondary">Schedule</ActionLink>}
        <ActionLink href={paths.brainer} tone="secondary">Brainer console</ActionLink>
      </div></Panel>}
      {staff.account.role === 'instructor' && navigation.available(paths.ownerBookings) && <Panel title="Appointments">
        <ActionLink href={paths.ownerBookings}>View bookings</ActionLink>
      </Panel>}
      <Panel title="Open client history">
        <form className="rm-form" onSubmit={event => {
          event.preventDefault();
          const value = String(new FormData(event.currentTarget).get('clientId')).trim();
          if (!clientIdPattern.test(value)) {
            setError('Enter the client reference from the authorised record.');
            event.currentTarget.querySelector('input')?.focus();
            return;
          }
          navigation.navigate(paths.staffHistory(value.toLowerCase()));
        }}>
          <Field label="Client reference" error={error}>
            {props => <input {...props} name="clientId" required maxLength={36} autoComplete="off" spellCheck={false}/>}
          </Field>
          <div className="rm-actions"><Action type="submit">Open history</Action></div>
        </form>
      </Panel>
    </div>
  </Page>;
}

function parseRupees(value: string) {
  if (!/^\d{1,7}(?:\.\d{1,2})?$/.test(value)) return;
  const [whole, fraction = ''] = value.split('.');
  const paise = Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
  if (paise > 0 && paise <= 999_999_999) return paise;
}

function ServiceEditor({ initial }: { initial: Service }) {
  const [service, setService] = useState(initial);
  const [description, setDescription] = useState(initial.description ?? '');
  const [price, setPrice] = useState((initial.amountMinor / 100).toFixed(2));
  const [savedNotice, setSaved] = useState(false);
  const action = useFormAction();
  const amountMinor = parseRupees(price.trim());
  const wording = description.trim() || null;
  const changed = wording !== service.description || amountMinor !== service.amountMinor;
  const termLabels: Record<string, string> = { sessionDuration: 'session duration', sessionCount: 'session count', intakeRequirement: 'intake requirement', priceBasis: 'price basis' };

  return <Panel title={service.name}>
    <form className="rm-form" noValidate onSubmit={event => {
      if (!changed) { event.preventDefault(); return; }
      setSaved(false);
      void action.perform(async signal => {
        if (!amountMinor) throw new ApiError(400, 'VALIDATION', 'Check the price.', undefined, [
          { path: 'amountMinor', code: 'invalid_price', message: 'Enter a positive amount in rupees with up to two decimal places.' }
        ]);
        const saved = await api<Service>('/api/owner/services/' + encodeURIComponent(service.id), {
          method: 'PATCH', signal,
          body: { ...(wording !== service.description && { description: wording }), ...(amountMinor !== service.amountMinor && { amountMinor }) }
        });
        setService(saved);
        setDescription(saved.description ?? '');
        setPrice((saved.amountMinor / 100).toFixed(2));
        setSaved(true);
      }, { event });
    }}>
      {savedNotice && <Notice tone="success">Service updated.</Notice>}
      <RequestError error={action.error}/>
      {service.pendingTerms.length > 0 && <p className="rm-muted">Pending terms · {service.pendingTerms.map(term => termLabels[term] ?? formatStatus(term)).join(', ')}</p>}
      <Field label="Description" error={issue(action.error, 'description')}>
        {props => <textarea {...props} rows={3} maxLength={4000} disabled={action.pending} value={description}
          onChange={event => { setDescription(event.target.value); setSaved(false); }}/>}
      </Field>
      <Field label="Price (INR)" error={issue(action.error, 'amountMinor')}>
        {props => <input {...props} inputMode="decimal" disabled={action.pending} value={price}
          onChange={event => { setPrice(event.target.value); setSaved(false); }}/>}
      </Field>
      <div className="rm-actions"><Action type="submit" disabled={action.pending || !changed}>{action.pending ? 'Saving…' : 'Save service'}</Action></div>
    </form>
  </Panel>;
}

export function OwnerServicesPage() {
  const [revision, refresh] = useState(0);
  const result = useResource(signal => api<Service[]>('/api/owner/services', { signal }), 'owner-services', revision);
  return <Page title="Edit services" intro="Manage the descriptions and prices used in the public catalogue and new quotes.">
    <div className="rm-stack">
      {result.loading ? <Notice>Loading services…</Notice>
        : result.error ? <><RequestError error={result.error}/><Action tone="secondary" onClick={() => refresh(value => value + 1)}>Try again</Action></>
          : result.data?.length ? result.data.map(service => <ServiceEditor key={service.id} initial={service}/>)
            : <Notice>There are no services to edit.</Notice>}
    </div>
  </Page>;
}
