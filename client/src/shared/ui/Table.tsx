import type { ReactNode } from 'react';
import { Empty } from './Feedback.js';

export function Table({ headers, children, empty }: { headers: string[]; children: ReactNode; empty?: string }) {
  if (empty) return <Empty>{empty}</Empty>;
  return <div className="table-wrap"><table><thead><tr>{headers.map((name, index) => <th key={index} scope="col">{name}</th>)}</tr></thead><tbody>{children}</tbody></table></div>;
}
