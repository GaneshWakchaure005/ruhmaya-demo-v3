import type { ReactNode } from 'react';

export function Panel({ title, children, actions, subtitle }: { title: string; children: ReactNode; actions?: ReactNode; subtitle?: string }) {
  return <section className="panel"><div className="panel-head"><div><h2>{title}</h2>{subtitle && <p>{subtitle}</p>}</div>{actions}</div>{children}</section>;
}
