import { useState } from 'react';
import { api } from './api.js';
import { Link, useNavigation } from './navigation.js';
import type { PageProps } from './routes.js';
import { paths } from './routes.js';
import { Action, ActionLink, Facts, Notice, Page, Panel, RequestError, dateTime, formatIntakeAnswer, formatStatus, useFormAction, useResource } from './ui.js';
import type { IntakeAnswer } from './ui.js';

type Kind = 'intakes' | 'enquiries';
type Delivery = { state: 'pending' | 'accepted' | 'delivered' | 'failed' | 'unconfigured'; code?: string };
type RecordBase = { _id: string; createdAt: number; expiresAt?: string; delivery: Delivery; canDelete?: boolean };
type Intake = RecordBase & {
  kind: 'intake'; clientId: string; serviceId: string; formVersion: string;
  consent: { acceptedAt: number; wording: string }; answers: Record<string, IntakeAnswer>;
};
type Enquiry = RecordBase & { kind: 'enquiry'; name: string; email: string; areaOfInterest: string; message: string };
type Submission = Intake | Enquiry;
type SubmissionPage = { items: Submission[]; nextCursor: string | null };

const title = (kind: Kind) => kind === 'intakes' ? 'Intakes' : 'Enquiries';
const listPath = (kind: Kind) => '/owner/' + kind;
function withCursor(path: string, value?: string | null) {
  return value ? path + '?' + new URLSearchParams({ before: value }) : path;
}

const recordName = (record: Submission) => record.kind === 'intake' ? formatStatus(record.serviceId) + ' intake' : record.name;
const recordPath = (record: Submission) => record.kind === 'intake' ? paths.ownerIntake(record._id) : paths.ownerEnquiry(record._id);

function DeliveryStatus({ delivery }: { delivery: Delivery }) {
  return <><span className="rm-status" data-state={delivery.state}>{formatStatus(delivery.state)}</span>
    {delivery.code && <span className="rm-delivery-code">{delivery.code}</span>}</>;
}

function SubmissionList({ kind, search }: PageProps & { kind: Kind }) {
  const [revision, refresh] = useState(0);
  const before = search.get('before');
  const endpoint = withCursor('/api' + listPath(kind), before);
  const result = useResource(signal => api<SubmissionPage>(endpoint, { signal }), endpoint, revision);
  return <Page title={title(kind)} intro={'Review submitted ' + kind + ' and their notification status.'}>
    <div className="rm-panel rm-stack">
      {result.loading ? <Notice>Loading {kind}…</Notice>
        : result.error ? <><RequestError error={result.error}/><Action tone="secondary" onClick={() => refresh(value => value + 1)}>Try again</Action></>
          : !result.data?.items.length ? <Notice>No {kind} on this page.</Notice>
            : <ul className="rm-record-list">{result.data.items.map(record => <li key={record._id}>
              <div><Link href={withCursor(recordPath(record), before)}>{recordName(record)}</Link><p>{record.kind === 'enquiry' ? record.areaOfInterest : record.formVersion}</p></div>
              <time dateTime={new Date(record.createdAt).toISOString()}>{dateTime(record.createdAt)}</time>
              <div><DeliveryStatus delivery={record.delivery}/></div>
            </li>)}</ul>}
      {(before || result.data?.nextCursor) && <nav className="rm-actions" aria-label="Submission pages">
        {before && <ActionLink href={listPath(kind)} tone="secondary">Newest records</ActionLink>}
        {result.data?.nextCursor && <ActionLink href={withCursor(listPath(kind), result.data.nextCursor)} tone="secondary">Older records</ActionLink>}
      </nav>}
    </div>
  </Page>;
}

function SubmissionDetail({ kind, params, search }: PageProps & { kind: Kind }) {
  const navigation = useNavigation();
  const before = search.get('before');
  const back = withCursor(listPath(kind), before);
  const endpoint = '/api' + listPath(kind) + '/' + encodeURIComponent(params.id);
  const [revision, refresh] = useState(0);
  const [confirm, setConfirm] = useState(false);
  const [updated, setUpdated] = useState(false);
  const action = useFormAction();
  const result = useResource(signal => api<Submission>(endpoint, { signal }), endpoint, revision);
  const record = result.data;

  return <Page title={record ? recordName(record) : kind === 'intakes' ? 'Intake record' : 'Enquiry record'} back={{ href: back, label: title(kind) }}>
    <div className="rm-stack">
      {result.loading ? <Notice>Loading record…</Notice> : result.error ? <div className="rm-stack">
        <RequestError error={result.error}/><div className="rm-actions"><Action tone="secondary" onClick={() => refresh(value => value + 1)}>Try again</Action></div>
      </div> : record && <>
        <Panel title="Submission details">
          <Facts items={[
            ['Reference', record._id], ['Received', dateTime(record.createdAt)],
            ...(record.expiresAt ? [['Retention ends', dateTime(record.expiresAt)] as [string, string]] : []),
            ...(record.kind === 'enquiry' ? [
              ['Email', record.email], ['Area of interest', record.areaOfInterest], ['Message', record.message]
            ] as [string, string][] : [
              ['Service', formatStatus(record.serviceId)], ['Form version', record.formVersion], ['Consent', record.consent.wording],
              ['Consent recorded', dateTime(record.consent.acceptedAt)]
            ] as [string, string][])
          ]}/>
          {record.kind === 'intake' && <div className="rm-actions"><ActionLink href={paths.staffHistory(record.clientId)} tone="secondary">Open client history</ActionLink></div>}
        </Panel>
        {record.kind === 'intake' && <Panel title="Intake answers">
          {Object.keys(record.answers).length ? <Facts items={Object.entries(record.answers).map(([key, value]) =>
            [key, formatIntakeAnswer(value)])}/> : <p>No answers were supplied.</p>}
        </Panel>}
        <Panel title="Email notification">
          <Facts items={[[ 'Delivery state', <DeliveryStatus delivery={record.delivery}/> ]]}/>
          {updated && <Notice>Delivery state refreshed.</Notice>}
          <RequestError error={!confirm && action.error}/>
          <div className="rm-actions">
            {['pending', 'failed', 'unconfigured'].includes(record.delivery.state) && <Action tone="secondary" disabled={action.pending} onClick={() => {
              setUpdated(false);
              void action.perform(async signal => {
                await api(endpoint + '/retry-delivery', { method: 'POST', signal });
                setUpdated(true);
                refresh(value => value + 1);
              });
            }}>{action.pending && !confirm ? 'Retrying…' : 'Retry delivery'}</Action>}
            <Action tone="secondary" disabled={action.pending} onClick={() => refresh(value => value + 1)}>Refresh status</Action>
          </div>
        </Panel>
        {record.canDelete && <Panel title="Delete submission">
          {confirm && <><p>Delete {recordName(record)} with reference {record._id}? This permanently removes the submission.</p>
            <RequestError error={action.error}/></>}
          <div className="rm-actions">
            {confirm ? <>
              <Action tone="danger" disabled={action.pending} onClick={() => void action.perform(async signal => {
                await api(endpoint, { method: 'DELETE', signal });
                navigation.navigate(back, true);
              })}>{action.pending ? 'Deleting…' : 'Confirm deletion'}</Action>
              <Action tone="secondary" disabled={action.pending} onClick={() => { setConfirm(false); action.setError(undefined); }}>Keep submission</Action>
            </> : <Action tone="danger" disabled={action.pending} onClick={() => { setConfirm(true); action.setError(undefined); }}>Delete submission</Action>}
          </div>
        </Panel>}
      </>}
    </div>
  </Page>;
}

export const IntakesPage = (props: PageProps) => <SubmissionList {...props} kind="intakes"/>;
export const EnquiriesPage = (props: PageProps) => <SubmissionList {...props} kind="enquiries"/>;
export const IntakeRecordPage = (props: PageProps) => <SubmissionDetail {...props} kind="intakes"/>;
export const EnquiryRecordPage = (props: PageProps) => <SubmissionDetail {...props} kind="enquiries"/>;
