# r2store setup and features

r2store is an in-process Cloudflare R2 file storage module for Node.js 22 and later.

## Install and configure

In the starter, `npm ci` at the root installs r2store. To reuse the module in another project, copy this folder to `other_project_root/server/src/r2store/`, excluding `node_modules`. From `other_project_root`, install the module's dependencies.

```sh
npm ci --prefix ./server/src/r2store
```

Set the four values below in your server's environment. The starter uses the [root template](../../../.env.example) and a root `.env`.

```dotenv
R2_ACCOUNT_ID=
R2_BUCKET=
R2_ACCESS_KEY_ID=
R2_SECRET_ACCESS_KEY=
```

Use a private R2 bucket and credentials restricted to that bucket. For a jurisdiction-specific bucket, supply its HTTPS S3 API endpoint in `R2_ENDPOINT`.

Load the file with your existing environment loader, or pass it to Node when starting your existing entry point. Run this example from `other_project_root` and use your server's entry filename.

```sh
node --env-file=.env ./server/src/index.js
```

## Use in your project

In the starter's TypeScript server, import from the `r2store` workspace package so the compiled server resolves it by name. In a JavaScript host with a standalone copy, import `./r2store/index.js` from an ES module directly inside `server/src/`. Create the storage handle at startup and pass it to the feature that uses it.

```js
import { createStorageModule } from './r2store/index.js';

const storage = createStorageModule({
  grants: { uploads: { files: ['upload', 'get', 'head', 'list', 'delete'] } },
}).uploads.files;

const scope = { tenantId: authorizedTenantId };
const { key } = await storage.upload({
  scope,
  key: 'attachments/' + attachmentId,
  body: fileStream,
  contentType: 'application/pdf',
});
const { body } = await storage.get({ scope, key });
```

For a CommonJS server, use `await import('./r2store/index.js')` inside your async startup function. Build `scope` from IDs your app has already authorized. Consume the download stream with `pipeline` or async iteration, or call `body.destroy()` when you finish early.

## Features

- Upload streams, buffers, or strings with a 100 MiB default limit and automatic multipart cleanup. Use `R2_MAX_OBJECT_BYTES` to adjust the limit.
- Stream full or ranged downloads. Use `head` for metadata, `exists` for existence checks, `list` for cursor pagination, and `delete` to remove objects.
- Bind operations to each consumer and isolate keys by domain and scope. For multiple buckets, list the domain names in `R2_ENABLED_DOMAINS` and prefix each bucket and credential setting with its domain, such as `R2_REPORTS_BUCKET`.
- When integrating existing bucket objects, a startup grant can use `{ operations, objectPrefixes }` to preserve bucket-relative keys within explicitly authorized directory prefixes. Brainer uses this for `r2store_payload/v1/` and `r2store_prompt/v1/`. Use tenant scopes for new features.
- For immutable buffered objects, use `upload({ ..., ifAbsent: true })`. An existing key produces a `CONFLICT` error. Use `cacheControl` to set the object's cache policy.
- Enable same-scope copy or signed downloads by adding `copy` or `getSignedDownloadUrl` to `R2_ALLOWED_OPERATIONS` and the consumer grant. Signed downloads also require `R2_SIGNED_DOWNLOADS=true`.
- Use normalized errors with a `code` and `retryable` flag. Operations support cancellation and bounded retries. An optional telemetry callback records latency, bytes, retries, and outcomes.

Run `npm test` from the starter root for local tests. To exercise a dedicated non-production bucket, run `npm run test:integration` with `R2_RUN_INTEGRATION=1`, `R2_TEST_BUCKET`, `R2_TEST_ACCESS_KEY_ID`, `R2_TEST_SECRET_ACCESS_KEY`, and either `R2_TEST_ACCOUNT_ID` or `R2_TEST_ENDPOINT`.
