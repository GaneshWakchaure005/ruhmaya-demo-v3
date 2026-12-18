import { useState } from 'react';
import { LockKeyhole } from 'lucide-react';
import type { Api } from '../../api/client.js';
import type { RequestRow, Usage } from '../../api/models.js';
import { capabilityNames } from '../../api/modelLabels.js';
import { money, number, timestamp, titleCase } from '../../../../shared/lib/format.js';
import { useAction } from '../../../../shared/hooks/useAction.js';
import { Badge, Banner, Empty } from '../../../../shared/ui/Feedback.js';
import { Drawer } from '../../../../shared/ui/Drawer.js';
import { latency } from './metrics.js';

function StandaloneUsage({ usage }: { usage: Usage }) {
  return <dl className="details">
    <div><dt>Input tokens</dt><dd>{number(usage.inputTokens)}</dd></div>
    <div><dt>Output tokens</dt><dd>{number(usage.outputTokens)}</dd></div>
    <div><dt>Reported cost</dt><dd>{money(usage.reportedUsd)}</dd></div>
    <div><dt>Estimated cost</dt><dd>{money(usage.estimatedUsd)}</dd></div>
  </dl>;
}

export function RequestDrawer({ api, row, dismiss }: { api: Api; row: RequestRow; dismiss: () => void }) {
  const reveal = useAction();
  const [payload, setPayload] = useState<{ phase: string; value: unknown }>();
  return <Drawer title="Inference request" onClose={dismiss}>
    <div className="drawer-context"><code>{row.requestId}</code><Badge value={row.status}/></div>
    <dl className="details">
      <div><dt>Route</dt><dd>{capabilityNames[row.capability]} / {titleCase(row.tier)}</dd></div>
      <div><dt>Model</dt><dd>{row.model ?? 'Unknown'}</dd></div>
      <div><dt>Latency</dt><dd>{latency(row.latencyMs)}</dd></div><div><dt>Time to first token</dt><dd>{latency(row.ttftMs)}</dd></div>
      <div><dt>Started</dt><dd>{timestamp(row.startedAt)}</dd></div><div><dt>Finished</dt><dd>{timestamp(row.finishedAt)}</dd></div>
      <div><dt>Configuration</dt><dd><code>{row.configVersion}</code></dd></div><div><dt>Retries</dt><dd>{row.retries}</dd></div>
      {row.error && <div><dt>Error</dt><dd><code>{row.error.code}</code></dd></div>}
    </dl>
    <h3>Usage</h3><StandaloneUsage usage={row.usage}/>
    {!!row.unknownCostAttempts && <p className="usage-note">{row.unknownCostAttempts} {row.unknownCostAttempts === 1 ? 'attempt has' : 'attempts have'} unknown costs.</p>}
    <h3>Attempts</h3>
    {row.attempts.length ? <div className="attempts">{row.attempts.map(attempt => <details key={attempt.number}>
      <summary><span>Attempt {attempt.number} <code>{attempt.requestedModel}</code></span><Badge value={attempt.status}/></summary>
      <dl className="details"><div><dt>Actual model</dt><dd>{attempt.actualModel ?? 'Unknown'}</dd></div>
        <div><dt>Generation ID</dt><dd><code>{attempt.generationId ?? '—'}</code></dd></div><div><dt>Started</dt><dd>{timestamp(attempt.startedAt)}</dd></div>
        <div><dt>Latency</dt><dd>{latency(attempt.latencyMs)}</dd></div><div><dt>Time to first token</dt><dd>{latency(attempt.ttftMs)}</dd></div>
        {attempt.error && <div><dt>Error</dt><dd>{attempt.error.code}{attempt.error.providerStatus ? ' · HTTP ' + attempt.error.providerStatus : ''}</dd></div>}
      </dl><StandaloneUsage usage={attempt.usage}/>
    </details>)}</div> : <Empty>No attempts for this request.</Empty>}
    <h3>Encrypted payloads</h3>
    {row.payloads.length ? <div className="payloads">{row.payloads.map(record => <div className="payload-row" key={record.phase}>
      <LockKeyhole size={17}/><strong>{titleCase(record.phase)}</strong><Badge value={record.status}/>
      {record.status === 'stored' && <button type="button" disabled={reveal.busy} onClick={async () => {
        if (payload?.phase === record.phase) { setPayload(undefined); return; }
        setPayload(undefined);
        await reveal.execute(async () => setPayload({ phase: record.phase, value: await api('/requests/' + row._id + '/payload/' + record.phase) }));
      }}>{payload?.phase === record.phase ? 'Hide' : 'Reveal'}</button>}
    </div>)}</div> : <Empty>No retained payloads.</Empty>}
    <Banner error={reveal.error}/>
    {payload && <pre className="code-block">{JSON.stringify(payload.value, null, 2)}</pre>}
  </Drawer>;
}
