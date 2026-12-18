import { useState } from 'react';
import { FlaskConical } from 'lucide-react';
import type { Api } from '../../api/client.js';
import type { Evaluation, Model, Prompt } from '../../api/models.js';
import { useData } from '../../api/useData.js';
import { money, number, timestamp } from '../../../../shared/lib/format.js';
import { formValues, list, value } from '../../../../shared/lib/forms.js';
import { useAction } from '../../../../shared/hooks/useAction.js';
import { Banner, Pending } from '../../../../shared/ui/Feedback.js';
import { Field } from '../../../../shared/ui/Field.js';
import { Panel } from '../../../../shared/ui/Panel.js';
import { Table } from '../../../../shared/ui/Table.js';
import { Drawer } from '../../../../shared/ui/Drawer.js';

export function EvaluationsPage({ api }: { api: Api }) {
  const runs = useData<Evaluation[]>(api, '/evaluations');
  const models = useData<Model[]>(api, '/models');
  const prompts = useData<Prompt[]>(api, '/prompts');
  const [creating, setCreating] = useState(false);
  const [selected, setSelected] = useState<Evaluation>();
  const action = useAction();
  return <>
    <Panel title="Model evaluations" subtitle="Compare text models against the same cases using exact or substring matches."
      actions={<button className="primary" onClick={() => setCreating(true)}><FlaskConical size={17}/> Run evaluation</button>}>
      <Pending loading={runs.loading} error={runs.error}/>
      {runs.data && <Table headers={['Evaluation', 'Models', 'Cases per model', 'Started', '']}
        empty={runs.data.length ? undefined : 'No evaluations have been run.'}>
        {runs.data.map(run => <tr key={run._id}><td><strong>{run.name}</strong></td>
          <td>{run.models.length}</td><td>{run.cases}</td><td>{timestamp(run.createdAt)}</td><td><button onClick={() => setSelected(run)}>Compare results</button></td></tr>)}
      </Table>}
    </Panel>
    {creating && <Drawer title="Run model evaluation" onClose={() => { if (!action.busy) setCreating(false); }}>
      <form className="editor" onSubmit={event => {
        const form = formValues(event);
        void action.execute(async () => {
          const result = await api<Evaluation>('/evaluations', { method: 'POST', body: {
            name: value(form, 'name'), models: list(value(form, 'models')), tier: value(form, 'tier'),
            promptId: value(form, 'promptId') || undefined, cases: JSON.parse(value(form, 'cases'))
          }});
          setCreating(false); setSelected(result); runs.reload();
        });
      }}>
        <p>Evaluation requests use the configured inference budget and capture policy.</p>
        <Field label="Evaluation ID"><input name="name" required maxLength={128}/></Field>
        <div className="field-grid">
          <Field label="Tier policy"><select name="tier"><option value="low">Low</option><option value="medium">Medium</option><option value="high">High</option></select></Field>
          <Field label="System prompt version"><select name="promptId"><option value="">None</option>
            {prompts.data?.map(p => <option key={p._id} value={p._id}>{p.name} · v{p.version}</option>)}</select></Field>
        </div>
        <Field label="Model IDs" help="Enter two to four catalog IDs separated by commas."><input name="models" required
          placeholder={models.data?.filter(model => model.capabilities.includes('text')).slice(0, 2).map(model => model.id).join(', ')}/></Field>
        <Field label="Cases (JSON)" help="Each case takes input, expected, optional match, and optional template variables.">
          <textarea className="mono" name="cases" rows={7} required placeholder={'[\n  {"input":"Return hello", "expected":"hello", "match":"contains"}\n]'}/></Field>
        <Banner error={action.error}/><button type="submit" className="primary" disabled={action.busy}><FlaskConical size={16}/>{action.busy ? 'Running evaluation…' : 'Run comparison'}</button>
      </form>
    </Drawer>}
    {selected && <Drawer title="Evaluation comparison" onClose={() => setSelected(undefined)}>
      <div className="drawer-context"><strong>{selected.name}</strong><span>{selected.cases} cases per model</span></div>
      <Table headers={['Model', 'Passed', 'Failed', 'Errors', 'Mean latency', 'Reported spend']}>
        {selected.models.map(model => <tr key={model.model}><td><span className="mono">{model.model}</span></td>
          <td>{model.passed}</td><td>{model.failed}</td><td>{model.errors}</td><td>{number(model.meanLatencyMs)} ms</td>
          <td>{money(model.reportedUsd)}
            {model.estimatedUsd !== undefined && <small>{money(model.estimatedUsd)} estimated</small>}
            {model.unknownCosts > 0 && <small>{model.unknownCosts} unknown</small>}</td></tr>)}
      </Table>
    </Drawer>}
  </>;
}
