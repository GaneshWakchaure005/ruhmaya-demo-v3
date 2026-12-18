import type { Api } from '../../api/client.js';
import type { Configuration, Version } from '../../api/models.js';

export type SettingsProps = { api: Api; version: Version; onSave: (config: Configuration) => Promise<Version> };
