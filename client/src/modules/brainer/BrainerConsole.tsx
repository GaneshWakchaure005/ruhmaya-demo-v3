import { managementApi } from './api/client.js';
import { Workspace } from './shell/Workspace.js';

export function BrainerConsole() {
  return <Workspace api={managementApi}/>;
}
