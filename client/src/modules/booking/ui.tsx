import { Action, Notice } from '../ruhmaya/ui.js';
import type { ReactNode } from 'react';
import { localTime, safeHttps, stateLabel } from './support.js';

export function BookingSurface({ children, className = '' }: { children: ReactNode; className?: string }) {
  return <div className={`ruhmaya-booking ${className}`}><div className="booking-wrap">{children}</div></div>;
}

export function PageHeading({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  return <header className="booking-heading">
    <div><h1>{title}</h1>{children && <p>{children}</p>}</div>{action}
  </header>;
}

export function Status({ value }: { value: string }) {
  return <span className="booking-status" data-state={value}>{stateLabel(value)}</span>;
}

export function TimeRange({ start, end, zone }: { start: string; end: string; zone: string }) {
  const time = new Intl.DateTimeFormat('en-IN', { timeZone: zone, hour: 'numeric', minute: '2-digit', timeZoneName: 'shortOffset' });
  return <span><time dateTime={start}>{localTime(start, zone)}</time> – <time dateTime={end}>{time.format(new Date(end))}</time> <small>({zone})</small></span>;
}

export function MeetLink({ url }: { url?: string }) {
  const safeUrl = safeHttps(url);
  return safeUrl ? <a className="rm-action rm-action--secondary" href={safeUrl} target="_blank" rel="noreferrer">Join Google Meet</a> : null;
}

export function ReadFeedback({ loading, error, retry, label }: { loading: boolean; error?: string; retry: () => void; label: string }) {
  if (error) return <div className="booking-stack"><Banner error={error}/><div><Action tone="secondary" onClick={retry}>Try again</Action></div></div>;
  return loading ? <p role="status">Loading {label}…</p> : null;
}

export function Banner({ error, notice }: { error?: string; notice?: string }) {
  if (error) return <Notice tone="error">{error}</Notice>;
  if (notice) return <Notice tone="success">{notice}</Notice>;
  return null;
}
