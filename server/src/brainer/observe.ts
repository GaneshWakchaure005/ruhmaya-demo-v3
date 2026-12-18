import pino from 'pino';
import { metrics, SpanStatusCode, trace } from '@opentelemetry/api';
import type { BrainerError, Capability, Tier } from './contracts.js';

const level = process.env.BRAINER_LOG_LEVEL ?? process.env.LOG_LEVEL;
const levels = ['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'];
export const logger = pino({ level: level && levels.includes(level) ? level : 'info' });
const meter = metrics.getMeter('@ndbrain/brainer');
export const requestCount = meter.createCounter('brainer.inference.requests');
export const attemptCount = meter.createCounter('brainer.inference.provider_attempts');
export const captureFailures = meter.createCounter('brainer.capture.failures');
export const requestLatency = meter.createHistogram('brainer.inference.duration', { unit: 'ms' });
export const attemptLatency = meter.createHistogram('brainer.attempt.duration', { unit: 'ms' });
export const timeToFirstToken = meter.createHistogram('brainer.attempt.ttft', { unit: 'ms' });
const tracer = trace.getTracer('@ndbrain/brainer');
export const startInferenceSpan = (capability: Capability, tier: Tier) => tracer.startSpan('brainer.inference', { attributes: { capability, tier } });
export const startAttemptSpan = (capability: Capability, model: string) => tracer.startSpan('brainer.provider.attempt', { attributes: { capability, model } });
export const spanError = (error: BrainerError) => ({ code: SpanStatusCode.ERROR, message: error.code } as const);
