import { BrainerError } from './contracts.js';
import type { AttemptCost, Usage } from './contracts.js';
import { dayMs } from './repository.js';
import type { Aggregate, Attempt, DataSession, Repository, RequestError, RequestRecord, RequestStatus } from './repository.js';
import { scopedKey } from './security.js';

const unitsPerDollar = 1_000_000_000;
export const units = (usd: number) => Math.round(usd * unitsPerDollar);
export const usd = (amount: number) => amount / unitsPerDollar;
const utcDay = (timestamp: number) => new Date(timestamp).toISOString().slice(0, 10);
const unbilledRejections = new Set([400, 401, 402, 403, 404, 413, 422, 429]);
export function attemptCost(usage: Usage): AttemptCost {
  if (usage.reportedUsd !== undefined) return { currency: 'USD', source: 'provider-reported', amount: usage.reportedUsd };
  if (usage.estimatedUsd !== undefined) return { currency: 'USD', source: 'estimated', amount: usage.estimatedUsd };
  return { currency: 'USD', source: 'pending' };
}
const charge = (attempt: Attempt) => {
  const amount = attempt.usage.reportedUsd ?? attempt.usage.estimatedUsd;
  if (amount !== undefined) return units(amount);
  if (!attempt.generationId && attempt.error?.providerStatus !== undefined && unbilledRejections.has(attempt.error.providerStatus)) return 0;
  return attempt.reserveUnits;
};

export function combineUsage(attempts: Attempt[]): Usage {
  const total = (key: keyof Usage) => {
    const values = attempts.map(attempt => attempt.usage[key]).filter((amount): amount is number => amount !== undefined);
    return values.length ? values.reduce((sum, amount) => sum + amount, 0) : undefined;
  };
  return {
    inputTokens: total('inputTokens'), outputTokens: total('outputTokens'), totalTokens: total('totalTokens'),
    cachedTokens: total('cachedTokens'), audioSeconds: total('audioSeconds'),
    reportedUsd: total('reportedUsd'),
    estimatedUsd: attempts.some(attempt => attempt.usage.reportedUsd === undefined && attempt.usage.estimatedUsd !== undefined)
      ? total('estimatedUsd') : undefined
  };
}

const aggregateKey = (request: RequestRecord) => scopedKey(utcDay(request.startedAt));
async function updateAggregate(store: DataSession, current: RequestRecord, previous?: RequestRecord) {
  const id = aggregateKey(current);
  const aggregate: Aggregate = await store.get('usage', id) ?? {
    _id: id, day: utcDay(current.startedAt),
    count: 0, success: 0, errors: 0, rejected: 0, inputTokens: 0, outputTokens: 0, reportedUnits: 0,
    estimatedUnits: 0, unknownCosts: 0, inputTokenSamples: 0, outputTokenSamples: 0, reportedSamples: 0, estimatedSamples: 0, latencyMs: 0
  };
  const apply = (record: RequestRecord, direction: 1 | -1) => {
    aggregate.count += direction;
    aggregate.success += record.status === 'success' ? direction : 0;
    aggregate.errors += ['error', 'cancelled'].includes(record.status) ? direction : 0;
    aggregate.rejected += record.status === 'rejected' ? direction : 0;
    aggregate.latencyMs += direction * (record.latencyMs ?? 0);
    for (const attempt of record.attempts) {
      const { usage } = attempt;
      if (usage.inputTokens !== undefined) {
        aggregate.inputTokens += direction * usage.inputTokens;
        aggregate.inputTokenSamples += direction;
      }
      if (usage.outputTokens !== undefined) {
        aggregate.outputTokens += direction * usage.outputTokens;
        aggregate.outputTokenSamples += direction;
      }
      if (usage.reportedUsd !== undefined) {
        aggregate.reportedUnits += direction * units(usage.reportedUsd);
        aggregate.reportedSamples += direction;
      } else if (usage.estimatedUsd !== undefined) {
        aggregate.estimatedUnits += direction * units(usage.estimatedUsd);
        aggregate.estimatedSamples += direction;
      } else aggregate.unknownCosts += direction;
    }
  };
  if (previous) apply(previous, -1);
  apply(current, 1);
  await store.put('usage', aggregate);
}

export async function countRate(store: DataSession, requestsPerMinute: number, now: number) {
  const minute = Math.floor(now / 60_000);
  const id = scopedKey(String(minute));
  const record = await store.get('rates', id) ?? { _id: id, count: 0, deleteAt: new Date((minute + 2) * 60_000) };
  if (record.count >= requestsPerMinute) return false;
  record.count++;
  await store.put('rates', record);
  return true;
}

export async function reserveAttempt(repository: Repository, requestKey: string, monthlyBudgetUsd: number | null, model: string, reservationUsd: number, retry: number) {
  const now = Date.now();
  return repository.transaction(async store => {
    const request = await store.get('requests', requestKey);
    if (!request || request.status !== 'running' || request.leaseUntil < now) throw new BrainerError('TIMEOUT');
    const month = utcDay(request.startedAt).slice(0, 7);
    const ledger = await store.get('ledgers', month) ?? { _id: month, month, reserved: 0, spent: 0 };
    const reserveUnits = units(reservationUsd);
    if (monthlyBudgetUsd !== null && ledger.spent + ledger.reserved + reserveUnits > units(monthlyBudgetUsd)) {
      throw new BrainerError('BUDGET');
    }
    ledger.reserved += reserveUnits;
    request.admission = { monthId: month, reserved: (request.admission?.reserved ?? 0) + reserveUnits };
    const number = request.attempts.length + 1;
    const attempt: Attempt = { number, id: request._id + ':' + number, requestedModel: model, retry, startedAt: now,
      status: 'running', usage: {}, cost: attemptCost({}), reserveUnits };
    request.attempts.push(attempt);
    await store.put('ledgers', ledger);
    await store.put('requests', request);
    return attempt;
  });
}

export async function endAttempt(repository: Repository, requestKey: string, attempt: Attempt) {
  await repository.transaction(async store => {
    const request = await store.get('requests', requestKey);
    if (!request || request.status !== 'running') throw new BrainerError('TIMEOUT');
    if (request.attempts[attempt.number - 1]?.status !== 'running') throw new BrainerError('CONFLICT');
    request.attempts[attempt.number - 1] = { ...attempt, cost: attemptCost(attempt.usage) };
    await store.put('requests', request);
  });
}

export async function finishRequest(store: DataSession, request: RequestRecord, status: Exclude<RequestStatus, 'running'>, error?: RequestError, now = Date.now()) {
  if (request.status !== 'running') return;
  request.status = status;
  request.error = error;
  request.finishedAt = now;
  request.latencyMs = Math.max(0, now - request.startedAt);
  for (const attempt of request.attempts) {
    if (attempt.status === 'running') {
      attempt.status = 'error';
      attempt.error = { code: 'TIMEOUT' };
      attempt.finishedAt = now;
      attempt.latencyMs = Math.max(0, now - attempt.startedAt);
    }
    if (attempt.generationId && (attempt.usage.reportedUsd === undefined || !attempt.provider || !attempt.actualModel)) {
      attempt.nextReconcileAt = now + 30_000;
    }
  }
  applyAttemptSummary(request);
  if (request.admission) {
    const ledger = await store.get('ledgers', request.admission.monthId);
    if (!ledger) throw new BrainerError('INTERNAL');
    ledger.reserved -= request.admission.reserved;
    ledger.spent += request.attempts.reduce((sum, attempt) => sum + charge(attempt), 0);
    await store.put('ledgers', ledger);
  }
  await updateAggregate(store, request);
  await store.put('requests', request);
}

function applyAttemptSummary(request: RequestRecord) {
  const actual = request.attempts.findLast(attempt => attempt.actualModel || attempt.provider);
  request.model = actual?.actualModel;
  request.provider = actual?.provider;
  const first = request.attempts.find(attempt => attempt.ttftMs !== undefined);
  request.ttftMs = first && first.ttftMs !== undefined ? first.startedAt - request.startedAt + first.ttftMs : undefined;
  request.retries = Math.max(0, request.attempts.length - 1);
  request.usage = combineUsage(request.attempts);
  request.unknownCostAttempts = request.attempts.filter(attempt => attempt.usage.reportedUsd === undefined && attempt.usage.estimatedUsd === undefined).length;
  const next = request.attempts.flatMap(attempt => attempt.nextReconcileAt ?? []);
  request.reconcilesAt = next.length ? Math.min(...next) : undefined;
}

export async function reconcileAttempt(repository: Repository, id: string, index: number, observedAt: number, patch?: Partial<Attempt>) {
  await repository.transaction(async store => {
    const request = await store.get('requests', id);
    const attempt = request?.attempts[index];
    if (!request || request.status === 'running' || !attempt || attempt.nextReconcileAt !== observedAt) return;
    const previous = structuredClone(request);
    const before = charge(attempt);
    const now = Date.now();
    if (patch) Object.assign(attempt, patch, { reconciledAt: now });
    attempt.cost = attemptCost(attempt.usage);
    const complete = attempt.usage.reportedUsd !== undefined && attempt.provider && attempt.actualModel;
    const age = now - attempt.startedAt;
    attempt.nextReconcileAt = complete || age > 7 * dayMs ? undefined : now + (age > dayMs ? dayMs : age > 3_600_000 ? 3_600_000 : 300_000);
    if (request.admission && before !== charge(attempt)) {
      const ledger = await store.get('ledgers', request.admission.monthId);
      if (!ledger) throw new BrainerError('INTERNAL');
      ledger.spent += charge(attempt) - before;
      await store.put('ledgers', ledger);
    }
    applyAttemptSummary(request);
    await updateAggregate(store, request, previous);
    await store.put('requests', request);
  });
}
