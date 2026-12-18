import type { ReactNode } from 'react';
import { AlertCircle, Check, Database, LoaderCircle } from 'lucide-react';
import { titleCase } from '../lib/format.js';

export function Banner({ error, notice }: { error?: string; notice?: string }) {
  if (!error && !notice) return null;
  return <div className={'banner ' + (error ? 'error' : 'success')} role={error ? 'alert' : 'status'}>{error ? <AlertCircle size={18}/> : <Check size={18}/>}<span>{error ?? notice}</span></div>;
}
export function Pending({ loading, error }: { loading?: boolean; error?: string }) {
  return error ? <Banner error={error}/> : loading ? <div className="empty" role="status"><LoaderCircle size={22} className="spin"/> Loading…</div> : null;
}
export function Empty({ children }: { children: ReactNode }) {
  return <div className="empty"><Database size={22}/><span>{children}</span></div>;
}

export function Badge({ value }: { value: string }) {
  const tone = ['success', 'stored', 'enabled', 'ok', 'allowed', 'configured', 'complete'].includes(value) ? 'green'
    : ['error', 'failed', 'rejected', 'unavailable', 'denied'].includes(value) ? 'red'
    : ['pending', 'running'].includes(value) ? 'amber' : 'neutral';
  return <span className={'badge ' + tone}>{titleCase(value)}</span>;
}
