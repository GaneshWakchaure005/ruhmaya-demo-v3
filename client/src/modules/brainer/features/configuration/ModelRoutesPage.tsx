import { useState } from 'react';
import { RefreshCw } from 'lucide-react';
import type { Capability, Health, Model, Tier } from '../../api/models.js';
import { useData } from '../../api/useData.js';
import { capabilityNames, tierNames } from '../../api/modelLabels.js';
import { titleCase } from '../../../../shared/lib/format.js';
import { formValues, value } from '../../../../shared/lib/forms.js';
import { useAction } from '../../../../shared/hooks/useAction.js';
import { Banner, Pending } from '../../../../shared/ui/Feedback.js';
import { Field } from '../../../../shared/ui/Field.js';
import { Panel } from '../../../../shared/ui/Panel.js';
import type { SettingsProps } from './types.js';
import './model-routes.css';

export function ModelRoutesPage({ api, version, onSave }: SettingsProps) {
  const health = useData<Health>(api, '/health');
  const live = health.data?.mode === 'production';
  const registry = useData<Model[]>(api, live ? '/models' : null);
  const [capability, setCapability] = useState<Capability>('text');
  const [tier, setTier] = useState<Tier>('low');
  const action = useAction();
  const catalogAction = useAction();
  const route = version.value.routes[capability]?.[tier];
  const models = (registry.data ?? []).filter(model => model.capabilities.includes(capability));
  const current = models.find(model => model.id === route?.primary);
  const catalogReady = live && !!registry.data;

  return <Panel title="Model routing" subtitle="Choose a model for each tier. OpenRouter selects the provider automatically."
    actions={live && <button type="button" disabled={catalogAction.busy || registry.loading} onClick={() => void catalogAction.execute(async () => {
      await api('/models/refresh', { method: 'POST' });
      registry.reload();
    }, 'OpenRouter catalog refreshed.')}><RefreshCw size={16}/> Refresh catalog</button>}>
    <form className="editor panel-body model-routing" key={capability + tier + version._id} onSubmit={event => {
      const form = formValues(event);
      const selected = models.find(model => model.id === value(form, 'model'));
      if (!catalogReady || !selected) return;
      void action.execute(async () => {
        const next = structuredClone(version.value);
        const routes = next.routes[capability] ?? {};
        routes[tier] = {
          primary: selected.id,
          fallbacks: [],
          parameters: Object.fromEntries(Object.entries(route?.parameters ?? {}).filter(([name]) => selected.supportedParameters.includes(name))),
          timeoutMs: route?.timeoutMs ?? 30_000,
          deadlineMs: route?.deadlineMs ?? 90_000,
          retries: route?.retries ?? 1,
          concurrency: route?.concurrency ?? 8,
          reserveUsd: route?.reserveUsd ?? .1
        };
        next.routes[capability] = routes;
        await onSave(next);
      }, 'Model saved.');
    }}>
      <div className="model-routing-scope">
        <Field label="Capability"><select value={capability} disabled={action.busy} onChange={event => setCapability(event.currentTarget.value as Capability)}>
          {Object.entries(capabilityNames).map(([id, label]) => <option value={id} key={id}>{label}</option>)}
        </select></Field>
        <Field label="Tier"><select value={tier} disabled={action.busy} onChange={event => setTier(event.currentTarget.value as Tier)}>
          {tierNames.map(option => <option value={option} key={option}>{titleCase(option)}</option>)}
        </select></Field>
      </div>
      <Field label="OpenRouter model"><select key={current?.id ?? ''} name="model" required disabled={!catalogReady || !models.length || action.busy} defaultValue={current?.id ?? ''}>
        <option value="" disabled>Select a model</option>
        {models.map(model => <option key={model.id} value={model.id}>{model.name} · {model.id}</option>)}
      </select></Field>
      <Pending loading={health.loading || registry.loading} error={health.error ?? registry.error}/>
      {health.data && !live && <p>Connect this console to a live PsetuP server to select OpenRouter models.</p>}
      {catalogReady && !models.length && <p>The current OpenRouter catalog has no models for this capability.</p>}
      {catalogReady && route && !current && <p>The saved model, <code>{route.primary}</code>, is unavailable in the current catalog. Choose another model.</p>}
      <Banner error={action.error ?? catalogAction.error} notice={action.notice ?? catalogAction.notice}/>
      <div className="row-actions">
        <button type="submit" className="primary" disabled={action.busy || !catalogReady || !models.length}>Save model</button>
        {catalogReady && route && <button type="button" disabled={action.busy} onClick={() => void action.execute(async () => {
          const next = structuredClone(version.value);
          delete next.routes[capability]?.[tier];
          await onSave(next);
        }, 'Model cleared.')}>Clear model</button>}
        {capability === 'text' && current && <a className="button" href={'#test-chat?tier=' + tier}>Test chat</a>}
      </div>
    </form>
  </Panel>;
}
