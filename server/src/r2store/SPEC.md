# Storage Module — SPEC.md
create in mern ecosystem
## 1. Summary

Build a centralized, reusable Cloudflare R2 storage module for the MERN backend. All application modules must access R2 through this module using in-process JavaScript function calls, not HTTP APIs or direct SDK calls.

The module owns storage connectivity, logical bucket mapping, credentials, object CRUD, streaming, access controls, error handling and operational telemetry. Business modules own their data models, business authorization, retention requirements and workflows.

## 2. Technology and architecture

- Node.js, JavaScript ES modules (`import` / `export`).
- AWS SDK for JavaScript v3: `@aws-sdk/client-s3`, `@aws-sdk/lib-storage`, `@aws-sdk/s3-request-presigner`.
- Cloudflare R2 via its S3-compatible endpoint; region `auto`.
- In-process shared module; no separate microservice, REST API, database, Redis or queue required.
- Provider-neutral storage interface with an internal `CloudflareR2Adapter`.

```text
Brainer / Email / WhatsApp Reader / Content / Other Modules
                         |
                 Storage Module
                         |
       Domain registry + policy + client factory
                         |
                CloudflareR2Adapter
                         |
               Private Cloudflare R2 buckets
```

## 3. Storage domain registry

Use logical domain names; physical bucket names are environment configuration, never caller inputs.

| Domain | Purpose | Example development bucket |
|---|---|---|
| `reader` | Original WhatsApp attachments/source objects | `ndbrain-dev` |
| `content` | Processed content and extraction outputs | `ndbrain-dev-content` |
| `brainer` | Authorized AI-related storage objects | `ndbrain-dev-brainer` |
| `email` | Email attachments and authorized source objects | `ndbrain-dev-email` (proposed) |

Each domain configuration defines its bucket, endpoint/account, credential reference, allowed operations, maximum object size, upload policy and signed URL policy. New domains require registry configuration and validation; they must not require changes to storage CRUD code. Production and development use separate buckets and credentials.

The registry does not grant every consuming module access to every bucket. Bind authorized domains and operations to each consuming module at the application composition root. Do not expose the unrestricted client or registry to feature modules.

## 4. Public interface

Inject a domain-bound storage handle into each consuming module. Example:

```js
// Inside the Email module; emailStorage is injected at startup.
const result = await emailStorage.upload({
  scope: authorizedScope,
  key: `attachments/${attachmentId}`,
  body: fileStream,
  contentType: 'application/pdf',
  contentLength: fileSize,
});

const object = await emailStorage.get({
  scope: authorizedScope,
  key: result.key,
});
// object.body is a stream; consume or close it.
```

| Method | Responsibility |
|---|---|
| `upload({ scope, key, body, contentType, contentLength, metadata, signal })` | Create or replace an object; stream input and use bounded multipart upload when appropriate. |
| `get({ scope, key, range, signal })` | Retrieve an object as a stream with metadata. |
| `head({ scope, key })` | Fetch object metadata without downloading its body. |
| `exists({ scope, key })` | Return false only for a confirmed missing object; propagate access and service failures. |
| `delete({ scope, key })` | Idempotently delete an object. |
| `list({ scope, prefix, cursor, limit })` | List only objects inside the authorized prefix; bounded, cursor-based pagination. |
| `copy({ scope, sourceKey, destinationKey })` | Copy within the bound domain and authorized scope; optional if required by a consumer. |
| `getSignedDownloadUrl({ scope, key, expiresIn })` | Generate a short-lived read URL only when policy permits. |

Return consistent provider-neutral results: logical key, size when known, content type, ETag when available, and operation status. Never return credentials or the raw SDK client. An ETag is not a guaranteed content checksum. Do not assume a successful write is a new object; callers must use unique keys for immutable data. An overwrite is explicit in the caller's workflow. Cross-domain copy and direct client uploads are excluded initially.

## 5. Internal structure

```text
server/src/r2store/
├── index.js                  # Public exports only
├── storage.module.js         # Startup/composition wiring
├── storage.service.js        # Domain-bound storage interface
├── config/
│   └── storage.registry.js   # Logical domains and policies
├── adapters/
│   └── cloudflare-r2.adapter.js
├── clients/
│   └── r2-client.factory.js   # Cached SDK clients
├── policies/
│   └── storage.policy.js      # Scope, key, size and operation checks
├── errors/
│   └── storage.errors.js
└── observability/
    └── storage.telemetry.js
```

## 6. Configuration and security

Example environment variables (repeat credential/bucket configuration per domain):

```dotenv
R2_ACCOUNT_ID=
R2_ENDPOINT=
R2_BRAINER_BUCKET=ndbrain-dev-brainer
R2_BRAINER_ACCESS_KEY_ID=
R2_BRAINER_SECRET_ACCESS_KEY=
R2_EMAIL_BUCKET=ndbrain-dev-email
R2_EMAIL_ACCESS_KEY_ID=
R2_EMAIL_SECRET_ACCESS_KEY=
```

- Validate enabled domain configuration at startup; reuse SDK clients per endpoint and credential set. Never initialize a client per operation.
- Use private buckets, TLS, a secret manager or protected environment variables, and least-privilege R2 credentials restricted to the required buckets and supported permissions. The storage policy further restricts individual operations and prefixes.
- Derive the physical object key internally from the authenticated, authorized scope (e.g. tenant/user/project IDs) and a relative logical key. Reject invalid IDs, traversal-like segments, control characters and out-of-scope keys. Never trust scope values directly from client input.
- Enforce limits on upload bytes, including unknown-length streams; reject oversize payloads and abort incomplete multipart uploads. Treat MIME type as untrusted metadata, not proof of safe content.
- Signed URLs are bearer credentials. Default expiry: 5 minutes, maximum 15 minutes. Do not log them. Disable signed downloads for domains requiring application-layer decryption or additional access checks.
- Do not log payloads, secrets, raw sensitive keys, or sensitive metadata. Encrypt sensitive objects at the application layer when required; key management and business-specific encryption policies are not part of generic R2 CRUD.

## 7. Reliability and observability

- Use configurable connection/request deadlines and cancellation; default to a maximum of 3 total attempts for retryable requests, with exponential backoff and jitter. Avoid nested retry amplification. Do not retry non-replayable streams or permanent authorization/validation errors.
- Use streaming and bounded multipart concurrency instead of loading entire attachments into memory. Abort failed multipart operations and configure cleanup for abandoned uploads.
- Normalize errors: `INVALID_INPUT`, `ACCESS_DENIED`, `NOT_FOUND`, `SIZE_LIMIT_EXCEEDED`, `TIMEOUT`, `RATE_LIMITED`, `UNAVAILABLE`, `CONFLICT`, `STORAGE_ERROR`. Preserve retryability and safe diagnostic context internally.
- Record structured telemetry: operation, logical domain, latency, bytes, outcome, retry count and correlation ID. Export aggregate metrics through the existing application observability system. Keep object keys and user IDs out of metric labels.
- R2 and MongoDB do not share an atomic transaction. Consuming modules must handle pending/ready/failed metadata states, idempotent workflows and orphan reconciliation where they coordinate database records with object writes.
- Startup validates configuration locally. Optional domain-specific connectivity probes must not require broader permissions than actual operations. Storage outages must not crash unrelated application modules.

## 8. Scope boundaries

**In scope:** R2 connectivity, object CRUD, logical bucket routing, streaming, access enforcement, signed download URLs, normalized errors, metrics and configuration validation.

**Out of scope:** Cloudflare DNS, CDN, Workers, R2 bucket provisioning, business logic, MongoDB metadata persistence, email/WhatsApp ingestion, AI inference, malware scanning, content extraction, business retention decisions and cross-provider migration tooling. Infrastructure provisioning and lifecycle policies belong to deployment/IaC; feature modules decide the business requirements.

## 9. Acceptance criteria

- All application R2 SDK calls exist only inside the storage module; enforce via import-boundary linting or CI checks.
- Unit tests cover registry validation, domain permissions, scope isolation, key validation, error normalization, retries and byte limits.
- Integration tests against a dedicated non-production R2 bucket cover upload/get/head/list/delete, pagination, signed URL expiry, multipart failure cleanup and missing objects.
- Verify unauthorized domain/prefix access is rejected, even for guessed object keys; no secret or payload is emitted in logs.
- Verify failed or timed-out requests do not cause unbounded retries or memory growth; large file transfer remains streaming.
- Document startup configuration, consumer onboarding, public API and operational failure handling. Consumers must not import provider-specific types.

## 10. Further hardening (10 optional improvements)

1. Infrastructure-as-code for bucket policies, lifecycle rules and environment isolation.
2. Automated credential rotation with safe client refresh.
3. Per-domain concurrency budgets and backpressure.
4. Circuit breakers for sustained provider failures.
5. Explicit content checksums and integrity verification for critical objects.
6. Conditional writes where supported, or application-level concurrency control for shared keys.
7. Orphan reconciliation and storage inventory reporting in owning modules.
8. Cost budgets and anomaly alerts by storage domain.
9. Fault-injection, load testing and storage recovery drills.
10. Provider adapter contract tests and an independently tested backup/restore strategy for critical data.

## 11. Implementation decisions and assumptions

- The module is an internal library, not a network storage service. If applications become independently deployed, package it as a shared library and give each service only its own credentials.
- R2 object storage is the only Cloudflare product targeted here. Additional Cloudflare products should have separate adapters/modules rather than expanding this into a god module.
- Bucket names above are development examples; the email bucket is proposed, not confirmed provisioned. Upload limits, retention policies and encryption requirements must be set per domain before production deployment.
- No infrastructure has been provisioned or SDK integration tested as part of this specification.
