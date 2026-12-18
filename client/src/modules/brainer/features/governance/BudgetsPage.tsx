import type { Budget } from '../../api/models.js';
import { useData } from '../../api/useData.js';
import type { SettingsProps } from '../configuration/types.js';
import { money, number } from '../../../../shared/lib/format.js';
import { formValues, value } from '../../../../shared/lib/forms.js';
import { useAction } from '../../../../shared/hooks/useAction.js';
import { Banner, Pending } from '../../../../shared/ui/Feedback.js';
import { Field } from '../../../../shared/ui/Field.js';
import { Panel } from '../../../../shared/ui/Panel.js';

const captureFields = {
  request: 'Request body', response: 'Response body', system: 'System and developer prompts', toolDefinitions: 'Tool definitions',
  toolCalls: 'Tool calls', toolResults: 'Tool results', media: 'Media references'
} as const;

export function BudgetsPage({ api, version, onSave }: SettingsProps) {
  const data = useData<Budget>(api, '/budgets');
  const action = useAction();
  return <Panel title="Limits and capture" subtitle="Global for every inference request. Budgets reset monthly in UTC; booked spend includes provisional charges where billing is still unknown.">
    <Pending loading={data.loading} error={data.error}/>
    {data.data && <dl className="details panel-body">
      <div><dt>Booked spend</dt><dd>{money(data.data.spentUsd)}</dd></div>
      <div><dt>In-flight reservations</dt><dd>{money(data.data.reservedUsd)}</dd></div>
      <div><dt>Monthly limit</dt><dd>{data.data.limitUsd === null ? 'Unlimited' : money(data.data.limitUsd)}</dd></div>
      <div><dt>Rate limit</dt><dd>{number(data.data.requestsPerMinute)} requests / minute</dd></div>
    </dl>}
    <form className="editor panel-body" key={version._id} onSubmit={event => {
      const form = formValues(event);
      const budget = value(form, 'budget');
      void action.execute(async () => {
        await onSave({
          ...version.value,
          monthlyBudgetUsd: budget ? Number(budget) : null,
          requestsPerMinute: Number(value(form, 'requestsPerMinute')),
          capture: {
            request: form.has('request'), response: form.has('response'), system: form.has('system'),
            toolDefinitions: form.has('toolDefinitions'), toolCalls: form.has('toolCalls'), toolResults: form.has('toolResults'),
            media: form.has('media'), failure: value(form, 'failure') as 'open' | 'closed'
          }
        });
        data.reload();
      });
    }}>
      <div className="field-grid">
        <Field label="Monthly budget (USD)" help="Leave blank for an unlimited budget.">
          <input type="number" min={0} max={1000000} step="0.000001" name="budget" defaultValue={version.value.monthlyBudgetUsd ?? ''}/>
        </Field>
        <Field label="Requests per minute" help="Global admission limit for all inference calls.">
          <input type="number" min={1} max={100000} step="1" name="requestsPerMinute" required defaultValue={version.value.requestsPerMinute}/>
        </Field>
      </div>
      <fieldset className="capture-fields">
        <legend>Capture policy</legend>
        <p className="field-help">Payload capture is on by default. Media capture stores permitted references with credentials and signed queries removed.</p>
        <div className="check-grid">
          {Object.entries(captureFields).map(([name, label]) => <label key={name} className="check">
            <input type="checkbox" name={name} defaultChecked={version.value.capture[name as keyof typeof captureFields]}/> {label}
          </label>)}
        </div>
      </fieldset>
      <Field label="Capture failure behavior">
        <select name="failure" defaultValue={version.value.capture.failure}>
          <option value="open">Fail open — continue inference and record the capture failure</option>
          <option value="closed">Fail closed — reject the request when capture fails</option>
        </select>
      </Field>
      <Banner error={action.error}/>
      <div className="row-actions"><button type="submit" className="primary" disabled={action.busy}>Save limits</button></div>
    </form>
  </Panel>;
}
