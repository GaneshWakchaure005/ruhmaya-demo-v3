import { BarChart3, ChevronDown } from 'lucide-react';
import type { RequestRow } from '../../api/models.js';
import { number, timestamp } from '../../../../shared/lib/format.js';

const bucketCount = 16;
const minute = 60_000;

export function RequestActivity({ rows }: { rows: RequestRow[] }) {
  const timestamps = rows.map(row => row.startedAt);
  const start = rows.length ? Math.floor(Math.min(...timestamps) / minute) * minute : 0;
  const end = rows.length ? Math.max(...timestamps) : 0;
  const interval = Math.max(minute, Math.ceil((end - start + 1) / bucketCount / minute) * minute);
  const buckets = Array<number>(bucketCount).fill(0);
  for (const time of timestamps) buckets[Math.floor((time - start) / interval)]++;
  const max = Math.max(1, ...buckets);

  return <details className="request-activity" open>
    <summary><BarChart3 size={16}/><strong>Request activity</strong><span>{number(rows.length)} on this page</span><ChevronDown size={16} className="activity-chevron"/></summary>
    {rows.length ? <div className="request-activity-plot">
      <div className="request-activity-bars">
        {buckets.map((count, index) => {
          const label = timestamp(start + index * interval) + ' · ' + number(count) + (count === 1 ? ' request' : ' requests');
          return <meter key={index} min={0} max={max} value={count} aria-label={label} title={label}/>;
        })}
      </div>
      <div className="request-activity-range"><span>{timestamp(start)}</span><span>{timestamp(start + bucketCount * interval)}</span></div>
    </div> : <div className="request-activity-empty">Activity appears when requests match the current filters.</div>}
  </details>;
}
