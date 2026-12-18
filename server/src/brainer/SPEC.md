# Brainer — SPEC.md

## 1. Objective
Build a reusable, production-grade AI inference module for backend applications. Centralize OpenRouter integration, model routing, configuration, encrypted payload capture, usage, cost and observability.

## 2. Architecture
- Node.js + TypeScript (ESM), private SDK, Express management API, React admin console.
- Applications import `@ndbrain/brainer`; no public inference API or browser-side SDK.
- MongoDB: configuration, searchable inference metadata, aggregates and audit records.
- Cloudflare R2: all retained encrypted payloads, via the sibling `r2store` module.
- OpenTelemetry + Pino: traces, metrics and sanitized operational logs.
- Keep provider and storage interfaces independent; do not build microservices initially.

## 3. SDK Contract
```ts
import { brainer } from '@ndbrain/brainer';

await brainer.text.high(request);
await brainer.vision.medium(request);
await brainer.image.low(request);
await brainer.transcript.high(request);
```
- Support `low`, `medium`, `high` for each capability; also support speech, embeddings, reranking, decisions and video where provider endpoints permit.
- Use modality-specific typed contracts, Zod validation, standardized errors, streaming and cancellation where supported.
- Require authenticated application context, feature ID, request ID and tenant context where applicable.

## 4. Core Requirements
- Model registry: discover models, capabilities and pricing; validate tier mappings.
- Routing: configurable primary model, provider policy, fallbacks, parameters, timeouts and retry limits.
- Configuration: runtime refresh, versioning, audit history and rollback.
- Reliability: bounded retries with jitter, deadlines, circuit breakers and concurrency limits; avoid retrying partially delivered streams by default.
- Governance: application-wise rate limits, atomic budget reservations, usage tracking and cost reconciliation.
- Prompt registry: versioned templates; evaluation and model comparison.

## 5. Logging and Storage
- Record every logical request and provider attempt: IDs, timestamps, status, actual model/provider, configuration version, latency/TTFT, token usage, reported/estimated cost, retries, sanitized errors and payload reference. Missing provider metrics remain unknown, not zero.
- Capture request/response bodies, system prompts, tool definitions/calls/results and media references only when permitted by capture policy. Never persist plaintext payloads or credentials.
- Remove secrets, compress, then encrypt using AES-256-GCM with a unique data key and nonce; wrap data keys with a locally managed public key and keep the private key on the management server. Bind ciphertext to request and tenant context. Encrypt before storage.
- Store all retained payloads in private R2; keep MongoDB metadata-only. No 8 KiB split. Persist encrypted payloads directly to R2 and record their storage status and references in MongoDB.
- Keep management endpoints on a trusted network or behind host access controls. Decrypt server-side, audit every access, prevent browser caching, and separate encryption and decryption permissions.
- Use direct, awaited, idempotent storage writes with bounded retries and reconcile capture status. Define fail-open/closed behavior and alert on failed captures. Report successful capture only after persistence is confirmed.
- Keep request metadata, captured payloads, audit events, usage aggregates, and prompt versions indefinitely in persistent storage.

## 6. Admin Console
Overview, applications, model/tier settings, providers, inference log explorer with authorized payload viewing, cost/usage analytics, prompts, budgets, evaluations, storage, security/audit and system health.

