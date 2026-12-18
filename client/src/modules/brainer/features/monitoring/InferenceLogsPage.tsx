import { useState } from 'react';
import { RefreshCw, Search } from 'lucide-react';
import type { Api } from '../../api/client.js';
import type { RequestPage, RequestRow } from '../../api/models.js';
import { useData } from '../../api/useData.js';
import { capabilityNames, tierNames } from '../../api/modelLabels.js';
import { titleCase } from '../../../../shared/lib/format.js';
import { formValues } from '../../../../shared/lib/forms.js';
import { Pending } from '../../../../shared/ui/Feedback.js';
import { Field } from '../../../../shared/ui/Field.js';
import { Panel } from '../../../../shared/ui/Panel.js';
import { RequestActivity } from './RequestActivity.js';
import { RequestDrawer } from './RequestDrawer.js';
import { RequestsTable } from './RequestsTable.js';
import './inference-logs.css';

export function InferenceLogsPage({ api, initialRequest }: { api: Api; initialRequest?: string }) {
  const [filters, setFilters] = useState(initialRequest ? 'query=' + encodeURIComponent(initialRequest) : '');
  const [page, setPage] = useState(0);
  const [selected, setSelected] = useState<RequestRow>();
  const data = useData<RequestPage>(api, '/requests?limit=25&offset=' + page * 25 + (filters ? '&' + filters : ''));
  return <div className="inference-logs">
    <form className="filter-bar" onSubmit={event => {
      const form = formValues(event);
      const query = new URLSearchParams();
      for (const [name, val] of form) {
        const text = String(val).trim();
        if (!text) continue;
        if (name === 'from' || name === 'to') {
          query.set(name, String(Date.parse(text + (name === 'from' ? 'T00:00:00Z' : 'T23:59:59.999Z'))));
        } else query.set(name, text);
      }
      setFilters(query.toString()); setPage(0); data.reload();
    }}>
      <Field label="Request ID"><input name="query" placeholder="Exact request ID" defaultValue={initialRequest}/></Field>
      <Field label="Capability"><select name="capability"><option value="">All capabilities</option>{Object.entries(capabilityNames).map(([id, title]) => <option key={id} value={id}>{title}</option>)}</select></Field>
      <Field label="Tier"><select name="tier"><option value="">All tiers</option>{tierNames.map(tier => <option value={tier} key={tier}>{titleCase(tier)}</option>)}</select></Field>
      <Field label="Status"><select name="status"><option value="">All statuses</option>{['running', 'success', 'error', 'cancelled', 'rejected'].map(status => <option key={status} value={status}>{titleCase(status)}</option>)}</select></Field>
      <button type="submit" className="primary"><Search size={16}/> Search</button>
      <details className="advanced-filters"><summary>More filters</summary><div className="field-grid">
        <Field label="Actual model"><input name="model" placeholder="Exact model ID"/></Field>
        <Field label="Start date (UTC)"><input name="from" type="date"/></Field>
        <Field label="End date (UTC)"><input name="to" type="date"/></Field>
      </div></details>
    </form>
    <Panel title="Requests" actions={<button type="button" onClick={data.reload}><RefreshCw size={16}/> Refresh</button>}>
      <Pending loading={data.loading} error={data.error}/>
      {data.data && <>
        <RequestActivity rows={data.data.rows}/>
        <RequestsTable rows={data.data.rows} onSelect={setSelected}/>
        <div className="pager"><button disabled={!page} onClick={() => setPage(p => p - 1)}>Previous</button><span>Page {page + 1}</span><button disabled={!data.data.hasMore} onClick={() => setPage(p => p + 1)}>Next</button></div>
      </>}
    </Panel>
    {selected && <RequestDrawer api={api} row={selected} dismiss={() => setSelected(undefined)}/>}
  </div>;
}
