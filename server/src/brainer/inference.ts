import { setTimeout as delay } from 'node:timers/promises';
import { context, trace } from '@opentelemetry/api';
import { BrainerError, capabilities, errorOf, inputs, requestContext, tiers } from './contracts.js';
import type { Capability, Input, Model, OperationContext, Result, Route, StreamOutputs, StreamingCapability, Tier, Usage } from './contracts.js';
import { countRate, endAttempt, finishRequest, reconcileAttempt, reserveAttempt } from './accounting.js';
import { attemptCount, attemptLatency, logger, requestCount, requestLatency, spanError, startAttemptSpan, startInferenceSpan, timeToFirstToken } from './observe.js';
import { maxCaptureBytes, requestCapture, responseCapture } from './payload.js';
import type { InferenceProvider, ProviderCall, ProviderMetadata } from './provider.js';
import { activeVersion } from './repository.js';
import type { Attempt, Repository, RequestRecord } from './repository.js';
import { scopedKey } from './security.js';
import { CaptureStorage } from './storage.js';

export interface InferenceRequest<C extends Capability> {
  requestId: string;
  operation?: OperationContext;
  input: Input<C>;
  signal?: AbortSignal;
}
type TierFunction<C extends Capability> = ((request: InferenceRequest<C>) => Promise<Result<C>>) &
  (C extends StreamingCapability ? { stream(request: InferenceRequest<C>): AsyncIterable<StreamOutputs[C]> } : object);
export type InferenceMethods = { [C in Capability]: { [T in Tier]: TierFunction<C> } };
export type Brainer = InferenceMethods;
type OutputChunk = StreamOutputs[StreamingCapability];
type Emit = (chunk: OutputChunk, signal: AbortSignal) => Promise<void>;
type Circuit = { failures: number; until: number; probe: boolean };

const maxInputBytes = 40 * 1024 * 1024;
const rejection = new Set(['NO_ROUTE', 'RATE_LIMIT', 'BUDGET', 'BUSY', 'VALIDATION']);
const metaError = (error: BrainerError) => ({ code: error.code, providerStatus: error.providerStatus });
const unset = <T extends object>(input: T): T => Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined)) as T;

function timeout(milliseconds: number, retryable = false) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new BrainerError('TIMEOUT', retryable)), milliseconds);
  timer.unref();
  return { signal: controller.signal, stop: () => clearTimeout(timer) };
}

function mergeMetadata(target: ProviderMetadata, update: ProviderMetadata) {
  Object.assign(target, unset({ ...update, usage: { ...target.usage, ...unset(update.usage) } }));
}

function estimate(capability: Capability, configured: Model, metadata: ProviderMetadata): Usage {
  const current = metadata.usage;
  if (current.reportedUsd !== undefined || (metadata.model && configured.id !== metadata.model) || !['text', 'decisions', 'embeddings'].includes(capability)) return current;
  const { inputTokens, outputTokens } = current;
  const { prompt, completion, request = 0 } = configured.pricing;
  if (inputTokens === undefined || prompt === undefined) return current;
  if (capability === 'embeddings') return { ...current, estimatedUsd: inputTokens * prompt + request };
  if (outputTokens === undefined || completion === undefined) return current;
  return { ...current, estimatedUsd: inputTokens * prompt + outputTokens * completion + request };
}

export class InferenceEngine {
  private readonly active = new Map<string, number>();
  private readonly circuits = new Map<string, Circuit>();

  constructor(
    private readonly repository: Repository,
    private readonly provider: InferenceProvider,
    private readonly storage: CaptureStorage
  ) {}

  private async start<C extends Capability>(capability: C, tier: Tier, raw: InferenceRequest<C>, modelOverride?: string) {
    const { requestId, operation } = requestContext.parse({ requestId: raw?.requestId, operation: raw?.operation });
    const id = scopedKey(requestId);
    return this.repository.transaction(async store => {
      const version = await activeVersion(store);
      if (await store.get('requests', id)) throw new BrainerError('CONFLICT');
      const startedAt = Date.now();
      const route = version.value.routes[capability]?.[tier];
      const leaseUntil = startedAt + (route?.deadlineMs ?? 1000) + 120_000;
      const request: RequestRecord = {
        _id: id, requestId, capability, tier, ...(operation && { operation }),
        configVersion: version._id, startedAt, leaseUntil, status: 'running', usage: {}, retries: 0, attempts: []
      };
      let failure: BrainerError | undefined;
      if (!await countRate(store, version.value.requestsPerMinute, startedAt)) failure = new BrainerError('RATE_LIMIT');
      else if (!route) failure = new BrainerError('NO_ROUTE');
      await store.insert('requests', request);
      if (failure) await finishRequest(store, request, 'rejected', metaError(failure));
      return {
        request,
        route: route && modelOverride ? { ...route, primary: modelOverride, fallbacks: [], retries: 0 } : route,
        capture: version.value.capture,
        monthlyBudgetUsd: version.value.monthlyBudgetUsd,
        failure
      };
    });
  }

  async run<C extends Capability>(capability: C, tier: Tier, request: InferenceRequest<C>, emit?: Emit, modelOverride?: string): Promise<Result<C> | undefined> {
    const span = startInferenceSpan(capability, tier);
    let persisted: Awaited<ReturnType<typeof this.start<C>>> | undefined;
    let failure: BrainerError | undefined;
    let result: Result<C> | undefined;
    try {
      return await context.with(trace.setSpan(context.active(), span), async () => {
        persisted = await this.start(capability, tier, request, modelOverride);
        if (persisted.failure) throw persisted.failure;
        const route = persisted.route!;
        const deadline = timeout(Math.max(1, route.deadlineMs - (Date.now() - persisted.request.startedAt)));
        const signal = request.signal ? AbortSignal.any([request.signal, deadline.signal]) : deadline.signal;
        const routeKey = capability + '/' + tier;
        let acquired = false;
        const policy = persisted.capture;
        const capturedChunks: unknown[] = [];
        let captureBytes = 0;
        let overflow = false;
        try {
          signal.throwIfAborted();
          const input = inputs[capability].parse(request.input) as Input<C>;
          if (Buffer.byteLength(JSON.stringify(input)) > maxInputBytes) throw new BrainerError('VALIDATION');
          const count = this.active.get(routeKey) ?? 0;
          if (count >= route.concurrency) throw new BrainerError('BUSY', true);
          this.active.set(routeKey, count + 1);
          acquired = true;
          const capture = persisted.request.operation?.capture !== 'metadata';
          if (capture) {
            const requestPayload = requestCapture(input as Record<string, unknown>, policy) as Record<string, unknown>;
            if (Object.keys(requestPayload).length) {
              await this.storage.capture(persisted.request, 'request', requestPayload, policy);
            }
            try { this.storage.assertReady(policy); }
            catch {
              await this.storage.capture(persisted.request, 'response', undefined, policy, true);
            }
          }
          signal.throwIfAborted();
          try {
            result = await this.route(capability, input, persisted.request, persisted.monthlyBudgetUsd, route, signal, emit && (async (chunk, chunkSignal) => {
              const selected = capture ? responseCapture(chunk, policy) : undefined;
              if (selected !== undefined && !overflow) {
                captureBytes += Buffer.byteLength(JSON.stringify(selected)) + 1;
                overflow = captureBytes > maxCaptureBytes - 2;
                if (overflow) capturedChunks.length = 0;
                else capturedChunks.push(selected);
              }
              await emit(chunk, chunkSignal);
            }));
          } catch (error) {
            if (capturedChunks.length || overflow) {
              await this.storage.capture(persisted.request, 'response', capturedChunks, policy, overflow);
            }
            throw error;
          }
          if (capture) {
            const responsePayload = emit
              ? (capturedChunks.length ? capturedChunks : undefined)
              : responseCapture(result?.output, policy);
            await this.storage.capture(persisted.request, 'response', responsePayload, policy, overflow);
          }
          signal.throwIfAborted();
          return result;
        } catch (error) {
          throw errorOf(error, signal);
        } finally {
          deadline.stop();
          if (acquired) this.active.set(routeKey, this.active.get(routeKey)! - 1);
        }
      });
    } catch (error) {
      failure = errorOf(error);
      span.setStatus(spanError(failure));
      throw failure;
    } finally {
      span.end();
      if (persisted) {
        const key = persisted.request._id;
        const code = failure?.code;
        try {
          const status = await this.repository.transaction(async store => {
            const record = await store.get('requests', key);
            if (!record) throw new BrainerError('INTERNAL');
            const status = !code ? 'success' : code === 'CANCELLED' ? 'cancelled' : rejection.has(code) && !record.attempts.length ? 'rejected' : 'error';
            await finishRequest(store, record, status, failure ? metaError(failure) : undefined);
            return record.status;
          });
          requestCount.add(1, { capability, tier, status });
          requestLatency.record(Date.now() - persisted.request.startedAt, { capability, tier, status });
          logger.info({ event: 'inference_finished', requestKey: key, capability, tier, status, code });
        } catch {
          logger.error({ event: 'inference_finalize_failed', requestKey: key });
          if (!failure) throw new BrainerError('INTERNAL');
        }
      }
    }
  }

  private enterCircuit(key: string) {
    const state = this.circuits.get(key) ?? { failures: 0, until: 0, probe: false };
    if (state.until > Date.now() || state.probe) throw new BrainerError('CIRCUIT_OPEN', true);
    if (state.until) {
      state.probe = true;
      this.circuits.set(key, state);
    }
    return (error?: BrainerError) => {
      const current = this.circuits.get(key) ?? state;
      if (!error) {
        this.circuits.delete(key);
        return;
      }
      current.probe = false;
      if (error.retryable && ['PROVIDER', 'TIMEOUT'].includes(error.code)) {
        if (++current.failures >= 4) current.until = Date.now() + 30_000;
      }
      if (current.failures) this.circuits.set(key, current);
    };
  }

  private providerStream<C extends Capability>(call: ProviderCall<C>): AsyncIterable<OutputChunk> {
    if (call.capability === 'speech') return this.provider.streamSpeech(call as ProviderCall<'speech'>);
    if (call.capability === 'image') return this.provider.streamImage(call as ProviderCall<'image'>);
    return this.provider.stream(call as ProviderCall<'text' | 'vision'>);
  }

  private async route<C extends Capability>(capability: C, input: Input<C>, request: RequestRecord, monthlyBudgetUsd: number | null, route: Route, signal: AbortSignal, emit?: Emit) {
    let last = new BrainerError('NO_ROUTE');
    for (const id of [route.primary, ...route.fallbacks]) {
      const model = await this.repository.get('models', id);
      if (!model?.capabilities.includes(capability) || (emit && capability === 'image' && !model.imageStreaming)) continue;
      for (let retry = 0; retry <= route.retries; retry++) {
        signal.throwIfAborted();
        if (retry) await delay(Math.min(2000, 200 * (2 ** (retry - 1))) * (.5 + Math.random() * .5), undefined, { signal });
        let endCircuit: ReturnType<typeof this.enterCircuit>;
        try { endCircuit = this.enterCircuit(capability + '/' + id); }
        catch (error) { last = errorOf(error); break; }
        let attempt: Attempt;
        try { attempt = await reserveAttempt(this.repository, request._id, monthlyBudgetUsd, id, route.reserveUsd, retry); }
        catch (error) { endCircuit(errorOf(error)); throw error; }
        const span = startAttemptSpan(capability, id);
        const perAttempt = timeout(route.timeoutMs, true);
        const combined = AbortSignal.any([signal, perAttempt.signal]);
        const observed: ProviderMetadata = { usage: {} };
        let result: Result<C> | undefined;
        let failed: BrainerError | undefined;
        try {
          combined.throwIfAborted();
          const call = { capability, input, model, route, signal: combined, observe: (update: ProviderMetadata) => mergeMetadata(observed, update) };
          await context.with(trace.setSpan(context.active(), span), async () => {
            if (!emit) {
              result = await this.provider.generate(call);
              const { model, provider, generationId, providerRequestId, usage } = result;
              mergeMetadata(observed, { model, provider, generationId, providerRequestId, usage });
            } else {
              for await (const chunk of this.providerStream(call)) {
                const content = 'audio' in chunk ? chunk.audio.length : 'images' in chunk ? chunk.images.length : chunk.text || chunk.toolCalls?.length;
                if (content && attempt.ttftMs === undefined) attempt.ttftMs = Date.now() - attempt.startedAt;
                await emit(chunk, combined);
                attempt.delivered = true;
              }
            }
            combined.throwIfAborted();
          });
        } catch (error) {
          failed = errorOf(error, combined);
          span.setStatus(spanError(failed));
        } finally {
          perAttempt.stop();
          endCircuit(failed);
          const now = Date.now();
          const attributes = { capability, model: id, status: failed?.code ?? 'success' };
          attemptCount.add(1, attributes);
          attemptLatency.record(now - attempt.startedAt, attributes);
          if (attempt.ttftMs !== undefined) timeToFirstToken.record(attempt.ttftMs, attributes);
          span.end();
          await endAttempt(this.repository, request._id, {
            ...attempt, actualModel: observed.model, provider: observed.provider, generationId: observed.generationId,
            providerRequestId: observed.providerRequestId,
            status: failed ? failed.code === 'CANCELLED' ? 'cancelled' : 'error' : 'success',
            usage: estimate(capability, model, observed), error: failed && metaError(failed), finishedAt: now, latencyMs: now - attempt.startedAt
          });
        }
        if (!failed) return result && { ...result, usage: estimate(capability, model, observed) };
        last = failed;
        signal.throwIfAborted();
        if (attempt.delivered || (capability === 'video' && failed.providerStatus !== 429 && failed.providerStatus !== 404)) throw failed;
        if (failed.providerStatus === 404) break;
        if (!failed.retryable) throw failed;
      }
    }
    throw last;
  }

  stream<C extends StreamingCapability>(capability: C, tier: Tier, request: InferenceRequest<C>): AsyncIterable<StreamOutputs[C]> {
    const cancelled = new AbortController();
    const signal = request.signal ? AbortSignal.any([request.signal, cancelled.signal]) : cancelled.signal;
    let output!: ReadableStreamDefaultController<StreamOutputs[C]>;
    let wakeProducer: (() => void) | undefined;
    const channel = new ReadableStream<StreamOutputs[C]>({
      start(controller) { output = controller; },
      pull() { wakeProducer?.(); },
      cancel() { cancelled.abort(new BrainerError('CANCELLED')); }
    }, { highWaterMark: 1 });
    const emit: Emit = async (chunk, attemptSignal) => {
      attemptSignal.throwIfAborted();
      if ((output.desiredSize ?? 0) <= 0) {
        await new Promise<void>((resolve, reject) => {
          const release = () => {
            wakeProducer = undefined;
            attemptSignal.removeEventListener('abort', abort);
          };
          const abort = () => { release(); reject(attemptSignal.reason); };
          wakeProducer = () => { release(); resolve(); };
          attemptSignal.addEventListener('abort', abort, { once: true });
        });
      }
      attemptSignal.throwIfAborted();
      output.enqueue(chunk as StreamOutputs[C]);
    };
    const finished = this.run(capability, tier, { ...request, signal }, emit).then(
      () => { if (!cancelled.signal.aborted) output.close(); },
      error => { if (!cancelled.signal.aborted) output.error(error); }
    );
    return {
      async *[Symbol.asyncIterator]() {
        const reader = channel.getReader();
        try {
          for (;;) {
            const next = await reader.read();
            if (next.done) return;
            yield next.value;
          }
        } finally {
          await reader.cancel().catch(() => undefined);
          reader.releaseLock();
          await finished;
        }
      }
    };
  }

  async maintain() {
    const now = Date.now();
    const abandoned = await this.repository.find('requests', { status: 'running', leaseUntil: { $lt: now } }, { sort: { leaseUntil: 1 }, limit: 100 });
    for (const item of abandoned) {
      await this.repository.transaction(async store => {
        const record = await store.get('requests', item._id);
        if (record && record.leaseUntil < now) await finishRequest(store, record, 'error', { code: 'TIMEOUT' }, now);
      });
    }
    const pending = await this.repository.find('requests', { reconcilesAt: { $lte: now } }, { sort: { reconcilesAt: 1 }, limit: 30 });
    for (const item of pending) {
      for (const [index, attempt] of item.attempts.entries()) {
        if (!attempt.nextReconcileAt || attempt.nextReconcileAt > now || !attempt.generationId) continue;
        let patch: Partial<Attempt> | undefined;
        try {
          const observed = await this.provider.reconcile(attempt.generationId, AbortSignal.timeout(4000));
          patch = unset({
            actualModel: observed.model, provider: observed.provider, usage: { ...attempt.usage, ...unset(observed.usage) }
          });
        } catch { /* the reconciliation schedule retries missing or delayed generations */ }
        await reconcileAttempt(this.repository, item._id, index, attempt.nextReconcileAt, patch);
      }
    }
  }
}

export function inferenceMethods(engine: () => Promise<InferenceEngine>): Brainer {
  return Object.fromEntries(capabilities.map(capability => [
    capability, Object.fromEntries(tiers.map(tier => {
      const run = async (request: InferenceRequest<typeof capability>) => {
        try { return await (await engine()).run(capability, tier, request) as Result<typeof capability>; }
        catch (error) { throw errorOf(error); }
      };
      if (capability === 'text' || capability === 'vision' || capability === 'speech' || capability === 'image') Object.assign(run, {
        stream(request: InferenceRequest<StreamingCapability>): AsyncIterable<OutputChunk> {
          return { async *[Symbol.asyncIterator]() {
            let runtime: InferenceEngine;
            try { runtime = await engine(); } catch (error) { throw errorOf(error); }
            yield* runtime.stream(capability, tier, request);
          } };
        }
      });
      return [tier, run];
    }))
  ])) as Brainer;
}
