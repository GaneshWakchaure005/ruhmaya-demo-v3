# Storage module progress

- [x] Break down `SPEC.md` before implementation.

## Implementation

- [x] Initialize the Node.js ES module package and install the AWS SDK v3 dependencies.
- [x] Define the logical storage registry for reader, content, brainer, and email. Validate enabled domains, credentials, endpoints, buckets, and policies at startup.
- [x] Cache R2 clients by endpoint and credential set. Configure TLS, timeouts, cancellation, and bounded SDK retries.
- [x] Enforce consumer grants at the composition root. Validate authorized scopes, relative keys, prefixes, and operation inputs.
- [x] Implement streaming uploads with byte limits, bounded multipart concurrency, and failed-upload cleanup.
- [x] Implement streaming and ranged reads, head, exists, idempotent delete, and scoped cursor pagination.
- [x] Implement policy-controlled signed downloads with short expiry. Make same-scope copy available to explicitly authorized consumers.
- [x] Normalize errors and emit safe structured telemetry for operations, including streamed transfers and retries.
- [x] Supply startup configuration and documentation for the public API, consumer onboarding, and operational failure handling.

## Acceptance checks

- [x] Enforce the storage SDK import boundary through an automated project check.
- [x] Run unit tests for registry validation, grants, scope isolation, key validation, error normalization, retries, and upload limits.
- [x] Verify that logging excludes credentials and payloads, stalled requests are bounded, and large transfers remain streaming.
- [x] Implement opt-in integration tests for CRUD, pagination, signed URL expiry, multipart cleanup, and missing objects.
- [ ] Run the integration suite against a dedicated non-production R2 bucket. Blocked on dedicated bucket credentials.
- [x] Verify uploads, full and ranged downloads, metadata, pagination, multipart transfer integrity, and deletion on the live bucket configured in `.env`. Both test objects were removed.

## Reuse from other projects

- [x] Support a single bucket with generic R2 environment variables and keep existing named-domain configurations usable.
- [x] Make the root `r2store` folder copyable and build an installable package archive with a root entry point.
- [x] Simplify the environment example and document installation, startup, and optional settings.
- [x] Verify the generic configuration, archive install, copied-folder install, and direct import in separate projects.

## Standalone folder delivery

- [x] Place the runtime module, entry point, and dependency lockfile in a standalone `r2store/` folder.
- [x] Confirm the archive is absent and keep development tooling outside the copyable folder.
- [x] Include a minimal environment template and a one-page setup and features guide.
- [x] Verify the copied folder installs its own dependencies, loads its environment, and imports in a fresh Node.js project.
- [x] Document and verify the `other_project_root/server/src/r2store` layout with ES module and CommonJS imports.

## Optional hardening

- Manage bucket policies, lifecycles, and environment isolation with infrastructure as code.
- Automate credential rotation and safe client refresh.
- Set per-domain concurrency budgets and apply backpressure.
- Add circuit breakers for sustained provider failure.
- Verify content checksums for critical objects.
- Add conditional writes or application-level concurrency control for shared keys.
- Reconcile orphaned objects and report storage inventory in owning modules.
- Define cost budgets and anomaly alerts by domain.
- Run fault injection, load tests, and storage recovery drills.
- Test the provider adapter contract and independently verify backup and restore.
