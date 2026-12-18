import { useState } from 'react';
import type { Api } from '../../api/client.js';
import type { UsageRow } from '../../api/models.js';
import { useData } from '../../api/useData.js';
import { money, number } from '../../../../shared/lib/format.js';
import { formValues, value } from '../../../../shared/lib/forms.js';
import { Pending } from '../../../../shared/ui/Feedback.js';
import { Field } from '../../../../shared/ui/Field.js';
import { Panel } from '../../../../shared/ui/Panel.js';
import { Table } from '../../../../shared/ui/Table.js';
import { ActivityChart } from './ActivityChart.js';
import { dailyActivity } from './metrics.js';

export function UsagePage({ api }: { api: Api }) {
  const [filters, setFilters] = useState({ days: '30' });
  const search = new URLSearchParams(Object.entries(filters).filter(([, argument]) => argument));
  const result = useData<UsageRow[]>(api, '/usage?' + search.toString());
  const rows = result.data ?? [];
  return <>
    <form className="filter-bar" onSubmit={event => {
      const form = formValues(event);
      setFilters({ days: value(form, 'days') });
    }}>
      <Field label="Period"><select name="days" defaultValue="30"><option value="7">Last 7 days</option><option value="30">Last 30 days</option><option value="90">Last 90 days</option><option value="365">Last year</option></select></Field>
      <button type="submit" className="primary">Apply filters</button>
    </form>
    <Pending loading={result.loading} error={result.error}/>
    {result.data && <>
      <Panel title="Request volume" subtitle="Daily totals, UTC"><ActivityChart data={dailyActivity(rows, +filters.days)}/></Panel>
      <Panel title="Usage and cost by day" subtitle="Token counts and costs reflect attempts with available metrics.">
        <Table headers={['Date (UTC)', 'Requests', 'Input tokens', 'Output tokens', 'Reported', 'Estimated', 'Unknown costs']}
          empty={rows.length ? undefined : 'No usage has been recorded in this period.'}>
          {[...rows].reverse().map(row => <tr key={row._id}><td>{row.day}</td>
            <td>{number(row.count)}</td><td>{number(row.inputTokenSamples ? row.inputTokens : undefined)}</td><td>{number(row.outputTokenSamples ? row.outputTokens : undefined)}</td>
            <td>{money(row.reportedUsd)}</td><td>{money(row.estimatedUsd)}</td><td>{number(row.unknownCosts)}</td></tr>)}
        </Table>
      </Panel>
    </>}
  </>;
}
