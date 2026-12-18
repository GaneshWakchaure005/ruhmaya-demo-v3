import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';

export function createTelemetry({ record, getCorrelationId } = {}) {
  return (operation, domain, inheritedCorrelationId) => {
    const started = performance.now();
    let correlationId = inheritedCorrelationId;
    if (correlationId === undefined) {
      try {
        correlationId = getCorrelationId?.();
      } catch {
        // An observability hook must not affect storage availability.
      }
      if (typeof correlationId !== 'string' || !/^[a-zA-Z0-9._:-]{1,128}$/.test(correlationId)) {
        correlationId = randomUUID();
      }
    }
    let bytes = 0;
    let retryCount = 0;
    let finished = false;
    return {
      correlationId,
      addBytes(count) {
        bytes += count;
      },
      addRetries(count) {
        retryCount += count;
      },
      finish(outcome) {
        if (finished) return;
        finished = true;
        try {
          const result = record?.({
            operation,
            domain,
            latencyMs: performance.now() - started,
            bytes,
            outcome,
            retryCount,
            correlationId,
          });
          result?.catch?.(() => {});
        } catch {
          // Hook failures are isolated from storage operations.
        }
      },
    };
  };
}
