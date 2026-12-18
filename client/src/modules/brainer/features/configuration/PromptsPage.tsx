import { useState } from 'react';
import { Plus } from 'lucide-react';
import type { Api } from '../../api/client.js';
import type { Prompt } from '../../api/models.js';
import { useData } from '../../api/useData.js';
import { timestamp } from '../../../../shared/lib/format.js';
import { formValues, value } from '../../../../shared/lib/forms.js';
import { useAction } from '../../../../shared/hooks/useAction.js';
import { Banner, Pending } from '../../../../shared/ui/Feedback.js';
import { Field } from '../../../../shared/ui/Field.js';
import { Panel } from '../../../../shared/ui/Panel.js';
import { Table } from '../../../../shared/ui/Table.js';
import { Drawer } from '../../../../shared/ui/Drawer.js';

export function PromptsPage({ api }: { api: Api }) {
  const prompts = useData<Prompt[]>(api, '/prompts');
  const [editor, setEditor] = useState(false);
  const [promptId, setPromptId] = useState<string>();
  const template = useData<Prompt & { template: string }>(api, promptId ? '/prompts/' + promptId : null);
  const save = useAction();
  return <>
    <Panel title="Prompt registry" subtitle="Publish encrypted versions of reusable templates."
      actions={<button className="primary" onClick={() => setEditor(true)}><Plus size={16}/> Publish version</button>}>
      <Pending loading={prompts.loading} error={prompts.error}/>
      {prompts.data && <Table headers={['Prompt', 'Version', 'Variables', 'Published', 'Actor', '']}
        empty={prompts.data.length ? undefined : 'No prompt versions have been published.'}>
        {prompts.data.map(prompt => <tr key={prompt._id}><td><strong>{prompt.name}</strong></td><td>v{prompt.version}</td>
          <td>{prompt.variables.join(', ') || '—'}</td><td>{timestamp(prompt.createdAt)}</td><td>{prompt.actor}</td>
          <td><button onClick={() => setPromptId(prompt._id)}>View template</button></td></tr>)}
      </Table>}
    </Panel>
    {editor && <Drawer title="Publish prompt version" onClose={() => setEditor(false)}>
      <form className="editor" onSubmit={event => {
        const form = formValues(event);
        void save.execute(async () => {
          await api('/prompts', { method: 'POST', body: { name: value(form, 'name'), template: String(form.get('template')) } });
          setEditor(false); prompts.reload();
        });
      }}>
        <Field label="Prompt name" help="Using an existing name creates its next version."><input name="name" maxLength={128} required/></Field>
        <Field label="Template" help="Use placeholders such as {{topic}}."><textarea name="template" rows={12} className="mono" required maxLength={200000}/></Field>
        <Banner error={save.error}/><button type="submit" className="primary" disabled={save.busy}>Publish version</button>
      </form>
    </Drawer>}
    {promptId && <Drawer title="Encrypted template" onClose={() => setPromptId(undefined)}>
      <Pending loading={template.loading} error={template.error}/>
      {template.data?._id === promptId && <>
        <div className="drawer-context"><strong>{template.data.name}</strong><span>v{template.data.version}</span></div>
        <pre className="code-block">{template.data.template}</pre>
      </>}
    </Drawer>}
  </>;
}
