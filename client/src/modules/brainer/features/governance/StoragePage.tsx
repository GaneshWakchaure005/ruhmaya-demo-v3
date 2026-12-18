import { RefreshCw } from 'lucide-react';
import type { Api } from '../../api/client.js';
import type { Storage } from '../../api/models.js';
import { useData } from '../../api/useData.js';
import { timestamp, titleCase } from '../../../../shared/lib/format.js';
import { Badge, Pending } from '../../../../shared/ui/Feedback.js';
import { Panel } from '../../../../shared/ui/Panel.js';
import { Table } from '../../../../shared/ui/Table.js';

export function StoragePage({ api }: { api: Api }) {
  const storage = useData<Storage>(api, '/storage');
  return <Panel title="Payload storage" actions={<button onClick={storage.reload}><RefreshCw size={16}/> Refresh</button>}>
    <Pending loading={storage.loading} error={storage.error}/>
    {storage.data && <>
      <dl className="details panel-body"><div><dt>Object storage</dt><dd><Badge value={storage.data.configured ? 'configured' : 'unconfigured'}/></dd></div>
        <div><dt>Encryption permission</dt><dd><Badge value={storage.data.encrypt ? 'configured' : 'unconfigured'}/></dd></div>
        <div><dt>Decryption permission</dt><dd><Badge value={storage.data.decrypt ? 'configured' : 'unconfigured'}/></dd></div></dl>
      <Table headers={['Request key', 'Phase', 'Status', 'Captured at']}
        empty={storage.data.recent.length ? undefined : 'No capture records to display.'}>
        {storage.data.recent.map(item => <tr key={item.requestKey + item.phase}><td><span className="mono">{item.requestKey}</span></td>
          <td>{titleCase(item.phase)}</td><td><Badge value={item.status}/></td><td>{timestamp(item.createdAt)}</td></tr>)}
      </Table>
    </>}
  </Panel>;
}
