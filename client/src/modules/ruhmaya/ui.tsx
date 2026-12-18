import { useEffect, useId, useState } from 'react';
import type { ComponentPropsWithRef, FormEvent, ReactNode } from 'react';
import { ApiError } from './api.js';
import { Link } from './navigation.js';

type Tone = 'primary' | 'secondary' | 'danger';

export function Action({ tone = 'primary', type = 'button', className, ...props }: ComponentPropsWithRef<'button'> & { tone?: Tone }) {
  return <button type={type} className={['rm-action', 'rm-action--' + tone, className].filter(Boolean).join(' ')} {...props}/>;
}

export function ActionLink({ href, tone = 'primary', children }: { href: string; tone?: Tone; children: ReactNode }) {
  return <Link href={href} className={'rm-action rm-action--' + tone}>{children}</Link>;
}

export function Notice({ children, tone = 'info' }: { children: ReactNode; tone?: 'info' | 'error' | 'success' }) {
  return <div className={'rm-notice rm-notice--' + tone} role={tone === 'error' ? 'alert' : 'status'}>{children}</div>;
}

export function Panel({ title, children, actions }: { title: ReactNode; children: ReactNode; actions?: ReactNode }) {
  return <section className="rm-panel">
    <div className="rm-panel-head"><h2>{title}</h2>{actions}</div>
    {children}
  </section>;
}

export function Page({ title, intro, children, narrow = false, back }: {
  title: string; intro?: string; children: ReactNode; narrow?: boolean; back?: { href: string; label: string };
}) {
  return <div className={'rm-page' + (narrow ? ' rm-page--narrow' : '')}>
    {back && <Link className="rm-back" href={back.href}>← {back.label}</Link>}
    <div className="rm-page-title"><h1>{title}</h1>{intro && <p>{intro}</p>}</div>
    {children}
  </div>;
}

export type FieldProps = { id: string; 'aria-invalid'?: true; 'aria-describedby'?: string };
export function Field({ label, error, hint, children }: {
  label: string; error?: string; hint?: string; children: (props: FieldProps) => ReactNode;
}) {
  const id = useId();
  const describedBy = [hint && id + '-hint', error && id + '-error'].filter(Boolean).join(' ');
  return <div className="rm-field">
    <label htmlFor={id}>{label}</label>
    {hint && <p className="rm-field-hint" id={id + '-hint'}>{hint}</p>}
    {children({ id, 'aria-invalid': error ? true : undefined, 'aria-describedby': describedBy || undefined })}
    {error && <p className="rm-field-error" id={id + '-error'}>{error}</p>}
  </div>;
}

export type FieldGroupProps = {
  id: string;
  'aria-invalid'?: true;
  'aria-describedby'?: string;
};

export function FieldGroup({ label, error, hint, children }: {
  label: string; error?: string; hint?: string; children: (props: FieldGroupProps) => ReactNode;
}) {
  const id = useId();
  const describedBy = [hint && id + '-hint', error && id + '-error'].filter(Boolean).join(' ');
  return <fieldset className="rm-field rm-fieldset">
    <legend>{label}</legend>
    {hint && <p className="rm-field-hint" id={id + '-hint'}>{hint}</p>}
    {children({ id, 'aria-invalid': error ? true : undefined, 'aria-describedby': describedBy || undefined })}
    {error && <p className="rm-field-error" id={id + '-error'}>{error}</p>}
  </fieldset>;
}

export type IntakeAnswer = string | boolean | number | string[];
export function formatIntakeAnswer(value: IntakeAnswer) {
  if (Array.isArray(value)) return value.join(', ');
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  return String(value);
}

export function issue(error: unknown, path: string) {
  return error instanceof ApiError ? error.issues.find(entry => entry.path === path)?.message : undefined;
}

export function RequestError({ error }: { error: unknown }) {
  if (!error) return null;
  const message = error instanceof ApiError && error.status === 403 ? 'You do not have permission for this request.'
    : error instanceof ApiError && error.status === 404 ? 'This record could not be found.'
      : error instanceof Error ? error.message : 'The request could not be completed.';
  return <Notice tone="error">{message}</Notice>;
}

export function focusValidation(form: HTMLFormElement) {
  requestAnimationFrame(() => {
    const invalid = form.querySelectorAll<HTMLElement>('[aria-invalid="true"]');
    invalid.forEach(field => {
      const section = field.closest('details');
      if (section) section.open = true;
    });
    invalid[0]?.focus();
  });
}

export function useFormAction() {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<unknown>();
  const [controller] = useState(() => ({ current: null as AbortController | null }));
  useEffect(() => () => controller.current?.abort(), [controller]);

  async function perform(action: (signal: AbortSignal) => Promise<void>, options?: {
    event?: FormEvent<HTMLFormElement>; onError?: (error: unknown) => void;
  }) {
    options?.event?.preventDefault();
    if (controller.current) return;
    const form = options?.event?.currentTarget;
    const active = new AbortController();
    controller.current = active;
    setError(undefined);
    setPending(true);
    try {
      await action(active.signal);
    } catch (error) {
      if (active.signal.aborted || (error instanceof DOMException && error.name === 'AbortError')) return;
      setError(error);
      options?.onError?.(error);
      if (form) focusValidation(form);
    } finally {
      controller.current = null;
      if (!active.signal.aborted) setPending(false);
    }
  }
  return { perform, pending, error, setError };
}

const rupees = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 2 });
export function money(amountMinor: number, currency = 'INR') {
  return currency === 'INR' ? rupees.format(amountMinor / 100) : currency + ' ' + (amountMinor / 100).toFixed(2);
}

export function dateTime(value: number | string, zone?: string | null) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return new Intl.DateTimeFormat('en-IN', {
    dateStyle: 'medium', timeStyle: 'short', ...(zone && { timeZone: zone })
  }).format(date) + (zone ? ' (' + zone + ')' : '');
}

export const formatStatus = (value: string) => value.replace(/[_-]/g, ' ').replace(/^./, first => first.toUpperCase());

export function Facts({ items }: { items: [string, ReactNode][] }) {
  return <dl className="rm-facts">{items.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>;
}

export function useResource<T>(load: (signal: AbortSignal) => Promise<T>, key: string, revision = 0) {
  const [state, setState] = useState<{ key: string; revision: number; data?: T; error?: unknown }>();
  useEffect(() => {
    const controller = new AbortController();
    load(controller.signal).then(data => {
      if (!controller.signal.aborted) setState({ key, revision, data });
    }, error => {
      if (!controller.signal.aborted && !(error instanceof DOMException && error.name === 'AbortError')) {
        setState({ key, revision, error });
      }
    });
    return () => controller.abort();
  }, [key, revision]);
  return state?.key === key && state.revision === revision ? { ...state, loading: false } : { loading: true, data: undefined, error: undefined };
}
