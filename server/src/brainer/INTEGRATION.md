# Install Brainer in `server/src/brainer`

Use Node.js 22.12 or newer. From the starter root, build and copy Brainer into your host project.

```sh
npm run copy:drop-in -- ../other_project_root/server/src/brainer
```

The destination includes the compiled SDK, management console, r2store runtime, `.env.example`, and this guide.

```text
other_project_root/
└── server/
    └── src/
        └── brainer/
            ├── INTEGRATION.md
            ├── .env.example
            ├── package.json
            └── runtime/
                ├── index.js
                ├── brainer/
                ├── client/
                └── r2store/
```

Run the install from the directory containing your server's `package.json`.

```sh
# From other_project_root/server
npm install ./src/brainer
```

If the host's package lives at `other_project_root/package.json`, install with `npm install ./server/src/brainer` from that directory. Keep the copied `runtime/` directory and the host's local dependency in your deployments. On a TypeScript server that includes JavaScript through `allowJs`, add `src/brainer` to the host's existing `tsconfig.json` exclusions so Brainer's compiled files stay in their package.

## Configure your host

Use the copied `.env.example` with the environment your server already loads. Brainer creates its `brainer_` collections in the application database selected by `MONGODB_URI` and `MONGODB_DATABASE`. If the URI names the application database, you can omit `MONGODB_DATABASE`. Set `BRAINER_OPENROUTER_API_KEY` for inference. For payload capture and prompt templates, configure the optional Brainer R2 domain and encryption settings. It can point to the same private bucket as application files. See the [service setup](README.md#connect-services).

## Import the SDK

```ts
import { randomUUID } from 'node:crypto';
import { brainer } from '@ndbrain/brainer';

const result = await brainer.text.high({
  requestId: randomUUID(),
  input: { messages: [{ role: 'user', content: 'Draft a welcome message.' }] }
});
```

Configure the `text.high` route in the console before using this example with live services.

## Mount the console in an existing Express server

Add this to your server setup before its catch-all route.

```ts
import { createBrainerManagement } from '@ndbrain/brainer/management';

const management = await createBrainerManagement();
app.use('/internal/brainer', management.app);
```

Open `/internal/brainer/`. Protect the mount with your host's access controls or private network because it grants administrative access. Use `management.brainer` for inference when the console and SDK should share one runtime. Call `await management.close()` during shutdown after the host stops serving requests. For a standalone console, run `npm --prefix ./src/brainer start` from `other_project_root/server` with the Brainer environment variables set.

## Copy the editable source

Use `npm run copy -- ../other_project_root/server/src/brainer` from the starter root to bring the editable workspaces into the host. Add `src/brainer` to the host's TypeScript exclusions. From `other_project_root/server`, build the copied workspace separately and install it as a local dependency.

```sh
npm --prefix ./src/brainer ci
npm --prefix ./src/brainer run build
npm install ./src/brainer
```
