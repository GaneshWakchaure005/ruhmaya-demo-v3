import { BrainerError } from './contracts.js';
import type { CapturePolicy } from './contracts.js';
import { captureFailures, logger } from './observe.js';
import { payloadPrefix } from './payload.js';
import type { PayloadVault } from './payload.js';
import { dayMs } from './repository.js';
import type { CapturePhase, PayloadRecord, Principal, Repository, RequestRecord } from './repository.js';

export class CaptureStorage {
  constructor(private readonly repository: Repository, readonly vault?: PayloadVault) {}

  assertReady(policy: CapturePolicy) {
    const enabled = Object.entries(policy).some(([key, value]) => key !== 'failure' && value === true);
    if (enabled && policy.failure === 'closed' && !this.vault?.canWrite) throw new BrainerError('CAPTURE');
  }

  async capture(request: RequestRecord, phase: CapturePhase, value: unknown, policy: CapturePolicy, overflow = false) {
    if (value === undefined && !overflow) return;
    const key = payloadPrefix + request._id + '/' + phase;
    const now = Date.now();
    const latest = phase === 'response' ? await this.repository.get('requests', request._id).catch(() => undefined) : undefined;
    const attemptNumber = latest?.attempts.findLast(attempt => attempt.delivered || attempt.status === 'success')?.number;
    const document: PayloadRecord = {
      _id: key, requestKey: request._id,
      phase, attemptNumber, status: 'pending', createdAt: now, checkAfter: now + 120_000
    };
    let pending = false;
    try {
      await this.repository.insert('payloads', document);
      pending = true;
      if (!this.vault?.canWrite || overflow) throw new BrainerError('CAPTURE');
      await this.vault.write(key, document, value);
      await this.repository.put('payloads', { ...document, status: 'stored', checkAfter: now + dayMs });
    } catch {
      if (pending) {
        // Reconciliation checks the object again if an upload or metadata update had an ambiguous outcome.
        await this.repository.put('payloads', { ...document, status: 'failed' }).catch(() => undefined);
      }
      this.captureAlert(request._id, phase);
      if (policy.failure === 'closed') throw new BrainerError('CAPTURE');
    }
  }

  captureAlert(requestKey: string, phase: string) {
    captureFailures.add(1, { phase });
    logger.warn({ event: 'capture_failed', requestKey, phase });
  }

  async read(principal: Principal, requestId: string, phase: CapturePhase) {
    const request = await this.repository.get('requests', requestId);
    const allowed = !!request && (principal.role === 'admin' || principal.role === 'payload-reader');
    if (!allowed) throw new BrainerError('FORBIDDEN');
    const key = payloadPrefix + requestId + '/' + phase;
    const record = await this.repository.get('payloads', key);
    if (!record || record.status !== 'stored') throw new BrainerError('NOT_FOUND');
    if (!this.vault?.canRead) throw new BrainerError('CAPTURE');
    try {
      return await this.vault.read(key, { requestKey: request._id, phase });
    } catch {
      this.captureAlert(requestId, 'read');
      throw new BrainerError('CAPTURE');
    }
  }

  async maintain() {
    if (!this.vault) return;
    const now = Date.now();
    const objects = this.vault.objects;
    const due = await this.repository.find('payloads', { checkAfter: { $lte: now }, status: { $in: ['pending', 'failed', 'stored'] } }, { sort: { checkAfter: 1 }, limit: 100 });
    for (const item of due) {
      try {
        const exists = await objects.exists(item._id);
        if (!exists && item.status !== 'failed') this.captureAlert(item.requestKey, item.phase);
        await this.repository.put('payloads', { ...item, status: exists ? 'stored' : 'failed', checkAfter: now + dayMs });
      } catch {
        this.captureAlert(item.requestKey, 'maintenance');
        await this.repository.put('payloads', { ...item, checkAfter: now + 300_000 });
      }
    }
  }
}
