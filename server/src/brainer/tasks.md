# Brainer implementation tasks

## Project and server

- [x] Read `SPEC.md` and inventory the workspace.
- [x] Organize the React client under `client/` and the SDK and management API under `server/`.
- [x] Add the private `@ndbrain/brainer` package, TypeScript settings, and build scripts.
- [x] Implement typed modality contracts, application authentication, tier routing, and OpenRouter model discovery.
- [x] Implement retries, timeouts, cancellation, concurrency limits, circuit breakers, and streaming for text, vision, speech, and supported image models.
- [x] Implement MongoDB configuration history, rollback, request and attempt records, application rate limits, budget reservations, usage, and cost reconciliation.
- [x] Implement capture policies, secret redaction, envelope encryption, R2 storage, and capture status reconciliation.
- [x] Remove AWS KMS and verify local public-key wrapping for optional payload capture.
- [x] Implement the Express management API, audited payload access, prompt versions, and model evaluations.
- [x] Review and verify the server flows, including failure cases.

## React admin console

- [x] Add the client entry point, typed API client, and shared UI components.
- [x] Implement overview, inference logs, payload viewer, and cost and usage views.
- [x] Implement application, route, and provider settings.
- [x] Implement prompts, budgets, evaluations, storage, security audit, and system health views.
- [x] Wire the console shell, navigation, and responsive styles.
- [x] Verify the console against the running management API.

## Setup and verification

- [x] Update the environment template and setup instructions for MongoDB, Cloudflare R2, OpenRouter, optional payload encryption keys, and local testing.
- [x] Run type checks, tests, and the production build.
- [x] Exercise the MongoDB adapter with a local replica set.
- [ ] Verify live services once deployment credentials are supplied.

## Copy into a host project

- [x] Add a source-copy command that excludes credentials, caches, and generated files.
- [x] Keep standalone startup and expose a mountable management entry point for Express hosts.
- [x] Make the console work under a host URL prefix.
- [x] Document local package installation and host environment configuration.
- [x] Verify clean copies in a separate npm project and an npm workspace, including mounted console access and SDK inference.

## Install under `server/src/brainer`

- [x] Add a compiled drop-in copy for host projects with broad TypeScript source globs.
- [x] Include placement and setup instructions inside the copied folder.
- [x] Verify the exact layout with a host TypeScript build, inference, and the mounted and standalone console.
