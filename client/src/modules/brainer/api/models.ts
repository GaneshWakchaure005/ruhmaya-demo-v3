import type { Capability, Configuration, Model, Tier, Usage } from '../../../../../server/src/brainer/contracts.js';
import type { Aggregate, Evaluation, Prompt, RequestRecord, Version } from '../../../../../server/src/brainer/repository.js';

export type { Capability, Configuration, Model, Tier, Usage, Evaluation, Prompt, Version };
export type Payload = { phase: 'request' | 'response'; status: string };
export type RequestRow = RequestRecord & { payloads: Payload[]; outputTokensPerSecond?: number };
export type UsageRow = Omit<Aggregate, 'reportedUnits' | 'estimatedUnits'> & { reportedUsd?: number; estimatedUsd?: number };
export type Health = {
  mode: 'local' | 'production';
  database: string;
  objectStorage: string;
  encryption: string;
  configVersion?: string;
  catalogRefreshedAt?: string;
  uptimeSeconds: number;
};
export type Storage = { configured: boolean; encrypt: boolean; decrypt: boolean; recent: (Payload & { requestKey: string; createdAt?: number })[] };
export type Budget = { limitUsd: number | null; spentUsd: number; reservedUsd: number; requestsPerMinute: number };
export type RequestPage = { rows: RequestRow[]; hasMore: boolean };
