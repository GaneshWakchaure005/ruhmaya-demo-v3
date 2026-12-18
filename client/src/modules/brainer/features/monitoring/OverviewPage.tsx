import { useState } from 'react';
import { Activity, CircleDollarSign, Clock3, RefreshCw, ShieldCheck, Workflow } from 'lucide-react';
import type { Api } from '../../api/client.js';
import type { Health, RequestPage, RequestRow, UsageRow } from '../../api/models.js';
import { useData } from '../../api/useData.js';
import { money, number } from '../../../../shared/lib/format.js';
import { Badge, Banner, Pending } from '../../../../shared/ui/Feedback.js';
import { Panel } from '../../../../shared/ui/Panel.js';
import { ActivityChart } from './ActivityChart.js';
import { dailyActivity, latency, sum } from './metrics.js';
import { RequestDrawer } from './RequestDrawer.js';
import { RequestsTable } from './RequestsTable.js';

export function OverviewPage({ api }: { api: Api }) {
  const [days, setDays] = useState(7);
  const usage = useData<UsageRow[]>(api, '/usage?days=' + days);
  const requests = useData<RequestPage>(api, '/requests?limit=6');
  const health = useData<Health>(api, '/health');
  const [selected, setSelected] = useState<RequestRow>();
  const rows = usage.data ?? [];
  const total = sum(rows.map(row => row.count));
  const successes = sum(rows.map(row => row.success));
  const spend = sum(rows.map(row => row.reportedUsd));
  const estimate = sum(rows.map(row => row.estimatedUsd));
  const stats = [
    { label: 'Inference requests', value: number(total), note: 'Across all requests', icon: Workflow, color: 'blue' },
    { label: 'Success rate', value: total ? number((successes ?? 0) / total * 100) + '%' : '—', note: 'Completed as a share of requests', icon: ShieldCheck, color: 'green' },
    { label: 'Reported spend', value: money(spend), note: estimate !== undefined ? money(estimate) + ' estimated separately' : 'Reported USD', icon: CircleDollarSign, color: 'amber' },
    { label: 'Mean latency', value: latency(total ? (sum(rows.map(row => row.latencyMs)) ?? 0) / total : undefined), note: 'End-to-end request duration', icon: Clock3, color: 'violet' }
  ];
  return <>
    <div className="page-actions">
      <select aria-label="Overview period" value={days} onChange={event => setDays(+event.currentTarget.value)}><option value={7}>Last 7 days</option><option value={30}>Last 30 days</option><option value={90}>Last 90 days</option></select>
      <button type="button" onClick={() => { usage.reload(); requests.reload(); health.reload(); }}><RefreshCw size={16}/> Refresh</button>
    </div>
    <Banner error={usage.error}/>
    <div className="stats-grid">{stats.map(item => <div className="stat-card" key={item.label}>
      <span className={'stat-icon ' + item.color}><item.icon size={20}/></span><span className="stat-label">{item.label}</span>
      <strong>{item.value}</strong><span className="stat-note">{item.note}</span>
    </div>)}</div>
    <div className="overview-grid">
      <Panel title="Inference activity" subtitle="Request volume by day, UTC" actions={<div className="chart-legend"><span><i/>Requests</span><span><i/>Errors</span></div>}>
        {usage.loading ? <Pending loading/> : <ActivityChart data={dailyActivity(rows, days)}/>}
      </Panel>
      <Panel title="System status" subtitle="Service readiness">
        <Pending loading={health.loading} error={health.error}/>
        {health.data && <div className="service-list">{[
          ['Metadata database', health.data.database], ['Object storage', health.data.objectStorage],
          ['Payload encryption', health.data.encryption]
        ].map(([name, status]) => <div key={name}><span>{name}</span><Badge value={status}/></div>)}</div>}
        <a className="panel-link" href="#health"><Activity size={16}/> View system health</a>
      </Panel>
    </div>
    <Panel title="Recent requests" actions={<a className="button" href="#requests">Open inference logs</a>}>
      <Pending loading={requests.loading} error={requests.error}/>
      {requests.data && <RequestsTable rows={requests.data.rows} onSelect={setSelected} compact/>}
    </Panel>
    {selected && <RequestDrawer api={api} row={selected} dismiss={() => setSelected(undefined)}/>}
  </>;
}
