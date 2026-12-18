import { RefreshCw } from 'lucide-react';
import type { Api } from '../../api/client.js';
import type { Health } from '../../api/models.js';
import { useData } from '../../api/useData.js';
import { number, timestamp, titleCase } from '../../../../shared/lib/format.js';
import { Badge, Pending } from '../../../../shared/ui/Feedback.js';
import { Panel } from '../../../../shared/ui/Panel.js';

export function SystemHealthPage({ api }: { api: Api }) {
  const health = useData<Health>(api, '/health');
  return <Panel title="Service readiness" actions={<button onClick={health.reload}><RefreshCw size={16}/> Refresh</button>}>
    <Pending loading={health.loading} error={health.error}/>
    {health.data && <dl className="details panel-body health-details">
      <div><dt>Run mode</dt><dd>{titleCase(health.data.mode)}</dd></div>
      <div><dt>Database</dt><dd><Badge value={health.data.database}/></dd></div>
      <div><dt>Object storage</dt><dd><Badge value={health.data.objectStorage}/></dd></div>
      <div><dt>Key wrapping</dt><dd><Badge value={health.data.encryption}/></dd></div>
      <div><dt>Active configuration</dt><dd className="mono">{health.data.configVersion ?? '—'}</dd></div>
      <div><dt>Catalog refreshed</dt><dd>{timestamp(health.data.catalogRefreshedAt ? Date.parse(health.data.catalogRefreshedAt) : undefined)}</dd></div>
      <div><dt>Process uptime</dt><dd>{number(health.data.uptimeSeconds)} s</dd></div>
    </dl>}
  </Panel>;
}
