import type { RequestRow } from '../../api/models.js';
import { capabilityNames } from '../../api/modelLabels.js';
import { money, number, timestamp, titleCase } from '../../../../shared/lib/format.js';
import { Badge } from '../../../../shared/ui/Feedback.js';
import { Table } from '../../../../shared/ui/Table.js';
import { latency } from './metrics.js';

const logHeaders = ['Date', 'Model', 'Cost', 'Input', 'Output', 'Speed', 'Time to first token', 'Status', 'Latency'];
const speedDescription = 'Estimated output tokens per second for the successful attempt. Uses time after first output when measured, otherwise the full attempt duration.';

export function RequestsTable({ rows, onSelect, compact = false }: { rows: RequestRow[]; onSelect: (row: RequestRow) => void; compact?: boolean }) {
  if (!compact) return <Table headers={logHeaders} empty={rows.length ? undefined : 'No matching inference requests.'}>
    {rows.map(row => <tr key={row._id}>
      <td className="nowrap">{timestamp(row.startedAt)}</td>
      <td><button type="button" className="text-button log-model" onClick={() => onSelect(row)} aria-label={(row.model ?? 'Request details') + ' · ' + row.requestId}>
        {row.model ?? 'Request details'}
      </button><small>{capabilityNames[row.capability]} · {titleCase(row.tier)}</small></td>
      <td className="nowrap">{money(row.usage.reportedUsd ?? row.usage.estimatedUsd)}
        {row.usage.reportedUsd === undefined && row.usage.estimatedUsd !== undefined && <small>Estimated</small>}</td>
      <td className="nowrap">{number(row.usage.inputTokens)}</td>
      <td className="nowrap">{number(row.usage.outputTokens)}</td>
      <td className="nowrap" title={speedDescription}>{row.outputTokensPerSecond === undefined ? '—' : number(row.outputTokensPerSecond) + ' tok/s'}</td>
      <td className="nowrap">{latency(row.ttftMs)}</td>
      <td><Badge value={row.status}/></td>
      <td className="nowrap">{latency(row.latencyMs)}</td>
    </tr>)}
  </Table>;

  return <Table headers={['Request', 'Model', 'Status', 'Latency', 'Started']}
    empty={rows.length ? undefined : 'No matching inference requests.'}>
    {rows.map(row => <tr key={row._id}>
      <td><button type="button" className="text-button request-link" onClick={() => onSelect(row)}>{row.requestId}</button><small>{capabilityNames[row.capability]} · {titleCase(row.tier)}</small></td>
      <td><span className="mono">{row.model ?? '—'}</span></td>
      <td><Badge value={row.status}/></td><td>{latency(row.latencyMs)}</td>
      <td className="nowrap">{timestamp(row.startedAt)}</td>
    </tr>)}
  </Table>;
}
