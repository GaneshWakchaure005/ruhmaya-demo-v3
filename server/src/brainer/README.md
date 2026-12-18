# Brainer

Brainer is a private Node.js SDK for tiered inference and a management console for routing, usage, budgets, and retained payloads. Backend applications import `@ndbrain/brainer`. The React console talks to the Express management API.

In the starter, the React console lives in `client/` and this module lives in `server/src/brainer/`. Brainer uses the sibling `r2store` module for encrypted captures and prompt templates.

## Copy Brainer into another project

From the starter root, create a compiled drop-in for an existing server. The copy includes the [integration guide](INTEGRATION.md), an environment template, and the r2store runtime.

```sh
npm run copy:drop-in -- ../other_project_root/server/src/brainer
```

The instructions below cover an editable copy of the starter.

From the Brainer folder, copy the source into a new folder in the host project. This command leaves out credentials, installed dependencies, and generated files.

```sh
npm run copy -- ../my-project/modules/brainer
```

From the host project's root, install and build the copy, then register it as a local npm dependency.

```sh
npm --prefix ./modules/brainer ci
npm --prefix ./modules/brainer run build
npm install ./modules/brainer
```

Import `@ndbrain/brainer` from your host backend and configure Brainer through the host's environment. For explicit configuration, pass an environment object to `createBrainer(env)`.

### Run the console in the host Express app

The management entry point mounts the API and console at the host route you choose. Build both parts with `npm run build`.

```ts
import express from 'express';
import { createBrainerManagement } from '@ndbrain/brainer/management';

const app = express();
const management = await createBrainerManagement({ env: process.env });

app.use('/internal/brainer', management.app);

// Use management.brainer for inference in the same host process.
// Call await management.close() after the host stops serving requests.
```

Open `/internal/brainer/` to access the console. Mount the management app before a catch-all host route. The host owns the listener and shutdown. Alternatively, run the console on its own port with `npm --prefix ./modules/brainer start`.

## Run locally

Use Node.js 22.12 or newer. Run these commands from the starter root.

```sh
npm ci
npm run build
BRAINER_MODE=memory npm start
```

Open http://127.0.0.1:3000. Local mode starts with simulated models and routes for every modality. Its in-memory state resets when the process restarts. To run an evaluation, compare `local/compact` and `local/standard`, and use a case such as `[{"input":"hello","expected":"hello"}]`.

To run the client with hot reload, use `BRAINER_MODE=memory npm run dev` for the API and `npm run dev:client` in a second terminal. Open the URL Vite prints. The proxy uses `BRAINER_PORT` or `PORT`, defaulting to 3000. Set `BRAINER_DEV_API_PORT` in the root `.env` when the frontend should reach a server on a different port.

```sh
npm run check
npm test
```

To include the MongoDB integration test, set `BRAINER_TEST_MONGODB_URI` to a local replica set URI before running `npm test`. The test creates and drops an isolated database.

## Connect services

1. In the starter, put the configuration in `.env` at the project root. For a drop-in, use its bundled `.env.example` with the host's environment loader. Set `BRAINER_MODE=production` and reuse the application's `MONGODB_URI` for a replica set or sharded cluster. Set `MONGODB_DATABASE` to the application database or name it in the URI. Brainer creates ten `brainer_` collections and their indexes in that database at startup. Configuration, budgets, and usage use transactions. [MongoDB transactions](https://www.mongodb.com/docs/drivers/node/current/crud/transactions/)
2. Set `BRAINER_OPENROUTER_API_KEY`. Run `npm run build` and `npm start`. The standalone listener defaults to `127.0.0.1`. For remote access, use your host application's access controls or a private deployment ingress because the management API grants administrator access to callers who can reach it.
3. Open **Models & tiers** to load the OpenRouter catalog. Use **Refresh catalog** to fetch its latest models. Choose one model for each capability and tier you use. OpenRouter selects an eligible provider automatically. In **Test chat**, choose a text tier, optionally override the route's primary model, and send test messages to exercise that route and open its request log.
4. Payload capture and prompt templates share one optional private R2 bucket. Set `R2_BRAINER_ACCOUNT_ID`, `R2_BRAINER_ACCESS_KEY_ID`, `R2_BRAINER_SECRET_ACCESS_KEY`, and `R2_BRAINER_BUCKET`. The Brainer and application files domains can point to the same bucket. Existing `BRAINER_CLOUDFLARE_ACCOUNT_ID` and `BRAINER_R2_*` settings also work when the new domain variables are absent. Keep the `r2store_payload/v1/` and `r2store_prompt/v1/` prefixes outside R2 bucket expiration rules so the objects remain available indefinitely. [Cloudflare R2 lifecycle rules](https://developers.cloudflare.com/r2/buckets/object-lifecycles/)
5. If you enable encrypted capture or publish prompt templates, either set `BRAINER_PAYLOAD_SECRET` to a 32–512 character secret in `.env`, or mount an RSA public key in the writing process (`BRAINER_PAYLOAD_PUBLIC_KEY_FILE`) and the matching private key only in the management process (`BRAINER_PAYLOAD_PRIVATE_KEY_FILE`). Management also needs encryption access to publish prompts or capture its evaluation requests. Keep the secret or keypair across restarts to preserve access to stored objects. Keep the management process running to reconcile interrupted work, usage, and capture status.

Standalone deployments can still use `BRAINER_MONGODB_URI` and `BRAINER_MONGODB_DATABASE` when neither application MongoDB setting is supplied. If moving from a dedicated database, stop Brainer writers and copy the existing `brainer_` collections into the application database before switching settings. Preserve document IDs and the R2 bucket and encryption settings so existing captures and prompts stay readable. On startup Brainer removes its legacy time-to-live indexes for requests and payload records. The MongoDB credentials must permit dropping those indexes.

Generate the optional keypair locally with OpenSSL.

```sh
mkdir -p .brainer-keys
openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:3072 -out .brainer-keys/private.pem
chmod 600 .brainer-keys/private.pem
openssl pkey -in .brainer-keys/private.pem -pubout -out .brainer-keys/public.pem
```

Set the key-file variables to the corresponding paths. Each payload has a fresh AES-256-GCM data key wrapped with RSA-OAEP using SHA-256.

Management actions are recorded under the `management` audit actor.

## Use the backend SDK

Build the package before linking or installing it in a backend project. Configure that process with the same MongoDB database and its own service credentials. Pass a unique request ID for each logical request.

```ts
import { randomUUID } from 'node:crypto';
import { brainer } from '@ndbrain/brainer';

const result = await brainer.text.high({
  requestId: randomUUID(),
  input: { messages: [{ role: 'user', content: 'Draft a welcome message.' }] }
});
console.log(result.output.text);
```

Each modality exposes `low`, `medium`, and `high`. Text, vision, speech, and supported image models expose `.stream(request)` on each tier, returning an async iterable of modality-specific chunks. [OpenRouter image streaming](https://openrouter.ai/docs/guides/overview/multimodal/image-generation#streaming-image-generation) · [OpenRouter speech streaming](https://openrouter.ai/blog/tutorials/text-to-speech/) Pass an `AbortSignal` to cancel a call. Use `createBrainer()` to own an SDK instance and its connection lifecycle, or `closeBrainer()` to close the shared instance. `BrainerError.code` gives callers a stable error identifier.

Configured deadlines bound inference. Video submits a provider job and polls it within the attempt deadline. Streaming can deliver chunks before storage completes. With fail-closed capture, the stream reports a terminal error if required storage fails. Supplied request IDs are deduplicated for as long as the request record exists. Route concurrency and circuit breakers apply per process. Rate limits and budget admission apply across processes through MongoDB.

Set the route’s per-attempt reservation to reflect its expected maximum charge. The ledger accounts for reported or estimated charges and conservatively books the reservation when billing is unknown. Later reconciliation can adjust booked spend if actual charges differ. Usage records keep unavailable metrics blank and aggregate unknown cost counts separately.

Payload capture defaults on. With fail-open capture, inference continues and records or alerts on the failure. Configure an alert for `brainer.capture.failures` or Pino’s `capture_failed` event. Brainer keeps request metadata, captured payloads, audit events, usage aggregates, and prompt versions indefinitely in persistent storage. Media capture stores permitted references with URL credentials and signed queries removed. Inline media and recognized secrets are removed before compression and encryption.

For the SDK, register OpenTelemetry in the host application to export its spans and metrics. The management process enables the OpenTelemetry Node SDK when `OTEL_EXPORTER_OTLP_ENDPOINT` is configured.
