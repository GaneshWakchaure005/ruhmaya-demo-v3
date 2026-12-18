# RUHMAYA backend operations

## Local setup

Use Node.js 22.12 or newer and run these commands from the repository root. The root lockfile installs the React/Vite frontend, the Express backend, and the R2 Store workspace.

```bash
npm ci
test -e .env || cp .env.example .env
npm run build
npm start
```

Open `http://127.0.0.1:3000/`. Readiness is at `/healthz`. The example sets `BRAINER_MODE=memory`, which uses simulated models and resets application data at restart. For frontend development, run `npm run dev` and `npm run dev:client` in separate terminals and open the URL Vite prints.

For a local booking email test, set `RUHMAYA_RESEND_API_KEY` and `RUHMAYA_MAIL_FROM` in the root `.env` or shell and restart `npm run dev:booking`. With both values set, the preview sends real email to the address used to create the local test client account. Use a test inbox you control and a sender on a Resend-verified domain. Without both values the preview keeps email queued. Booking data and pending reminders are in memory and reset when this process restarts.

Set `RUHMAYA_OWNER_EMAIL` in the same file or shell to receive receipt-review alerts and copies of booking confirmations, reschedules, and cancellations. Rescheduling updates the appointment immediately and emails both the client and owner.

To test persistence, set `BRAINER_MODE=production`, `RUHMAYA_ORIGIN`, `MONGODB_URI`, and, if the database is unnamed in the URI, `MONGODB_DATABASE`. Use a disposable MongoDB replica set for local verification. For a deployment, set `RUHMAYA_ORIGIN` to the external HTTPS origin and use a MongoDB replica set or sharded cluster.

## Staff sign-in and service settings

For local staff and Brainer access, provision an owner account in the root `.env` and sign in at `/staff/sign-in`.

Provision each staff member with a stable ID, unique username, and role in the deployment secret `RUHMAYA_STAFF_ACCOUNTS`. Store a generated `scrypt:<salt>:<hash>` password hash in each account's `passwordHash` field. To generate a hash without entering a password in shell history, run the following from the repository root and type the password at the prompt.

```zsh
(
  read -rs 'ruhmaya_password?Staff password: '
  printf '%s' "$ruhmaya_password" | node --import ./server/register-tsx.mjs --input-type=module -e '
    import { hashStaffPassword } from "./server/src/ruhmaya/staff.ts";
    let password = "";
    for await (const part of process.stdin.setEncoding("utf8")) password += part;
    console.log(await hashStaffPassword(password));
  '
)
```

The account secret takes a JSON array such as `[{"id":"staff-01","username":"owner@example.test","role":"owner","passwordHash":"<generated hash>"}]`. Use the same account secret and MongoDB database across server replicas. Apply account removals and password changes across replicas to revoke the affected sessions. Sign in with `POST /api/staff/session` using a JSON body with `username` and `password`. Send the issued eight-hour HTTP-only session cookie on subsequent requests. Use `GET /api/staff/session` to check it and `DELETE /api/staff/session` to sign out. The staff frontend owns sign-in presentation.

Owners can reach Brainer at `/brainer/` and list services at `GET /api/owner/services`. Update a service using `PATCH /api/owner/services/{serviceId}` with `description`, `amountMinor`, or both. Use paise for INR amounts. Check the public response at `GET /api/public/services/{serviceId}`. Booking reads the current offer, and verified payments retain the amount they were charged.

Owners assign or remove an instructor with `PUT /api/owner/clients/{clientId}/assignment` and a configured instructor ID or `null` in `instructorId`. Assigned instructors can read that client's history at `GET /api/owner/clients/{clientId}/history`. When private chat is enabled, reassignment opens a new thread for the new pairing.

## Intake, enquiries, and delivery

`POST /api/public/enquiries` accepts `name`, `email`, `areaOfInterest`, and `message`. Owners can list `/api/owner/enquiries` and `/api/owner/intakes` and open records by appending the submission ID. Use the returned `nextCursor` as `before` to continue browsing. An accepted submission has a receipt even when sending its notice fails.

Set `RUHMAYA_SUBMISSION_POLICY` to the approved configuration. It accepts `enquiryInbox`, `intakeInbox`, `enquiryRetention`, `intakeRetention`, and `intakeForms`. A retention policy includes `days` and `ownerDeletion`. The host enforces expiry on reads and MongoDB removes expired records by its TTL index. A form defines `serviceId`, `version`, `consent`, and an array of `questions` with `id`, `label`, `required`, and `type`. Text questions include `maxLength`, and choice questions include `options`. Boolean questions accept either true or false. Set the intake retention policy when enabling forms. When an enquiry retention policy is first configured, startup assigns expiry dates to earlier enquiries using their submission time.

Frontends can fetch the active form at `GET /api/public/intake/{serviceId}` and submit `serviceId`, `formVersion`, `consent: true`, and `answers` keyed by the approved question IDs to `POST /api/public/intake`. Keep the receipt token private. After sign-in, send the returned `intakeId` and `receiptToken` as `intakeId` and `intakeReceiptToken` in the JSON body of `POST /api/client/booking/purchases` for an intake submitted before sign-in. Booking attaches the accepted intake to the authenticated account once and keeps its original answers and reference. For an intake submitted while signed in, send only the `intakeId`. Earlier records without an anonymous receipt marker retain their recorded ownership.

Owner views display `pending`, `accepted`, `delivered`, `failed`, or `unconfigured`. Match a failure or a long-running pending state to the Email service's attempt history for the submission ID. Check the approved inbox, configured submission copy, and provider status. `POST .../{submissionId}/retry-delivery` resubmits the same logical notification if it has yet to reach the queue. The Email service owns provider retries and delivery receipts for queued notices. A terminal provider failure needs review under the approved communication policy. If owner deletion is enabled, use `DELETE .../{submissionId}` to remove an intake or enquiry.

## Booking and Aladin integrations

On an approved deployment, set `RUHMAYA_DEPLOYMENT_MODULE` to a local JavaScript module, such as `/etc/ruhmaya/deployment.mjs`. Relative paths resolve from the server's working directory. The module exports `configureRuhmaya(env)`, which can be asynchronous and returns the approved host options. Use the `booking`, `aladin`, and `clients` properties to supply adapters and policies for those features. The server fails startup if the specified module fails to load or configure.

Leave the variable unset to start the foundation routes. Within a configured module, omit each feature until its policies and adapters are approved. Production Booking requires `booking.mail`. Set `RUHMAYA_OWNER_EMAIL` to receive owner copies of booking notices. The host uses the same MongoDB connection as Brainer and shuts down feature workers before releasing it. [Module contract](../server/src/ruhmaya/deployment.ts) · [Stage 1 staging runbook](stage1_runbook.md)

For Render staging, build from the repository root and set `RUHMAYA_DEPLOYMENT_MODULE=server/dist/ruhmaya/staging/deployment.js`. This module supplies Booking and client access. It uses a confidential OpenID Connect web client for sign-in, Resend for booking email, and the host’s Google Calendar adapter. Client accounts are keyed by issuer and subject, and cookies refer to server-side MongoDB sessions. Booking uses the provider-verified email only. Keep the same issuer and database between deploys to preserve account access. [Render setup and provider settings](stage1_runbook.md#configure-staging)

Booking owns session and purchase IDs, payment attempts, Calendar and Meet, and Email. It reads the catalogue from `Catalogue.quote` or `Catalogue.get`. The Booking adapter mounts availability at `/api/public/booking`, authenticated purchases at `/api/client/booking`, staff operations at `/api/owner/booking`, and verified raw callbacks at `/api/callbacks/booking`. Use the owner Booking routes to read or edit `/schedule`, read or edit `/instructors/{instructorId}/schedule`, inspect or trigger `/calendar/sync`, read `/purchases/{purchaseId}`, or send `POST /sessions/{sessionId}/reschedule` or `/cancel`. Dates sent to Booking include an offset. Review the payment and appointment states independently before resolving a paid appointment that lost its slot.

To connect Google Calendar automatically when Booking is enabled without supplying a custom `calendar` adapter, enable the **Google Calendar API** in Google Cloud, grant the organizer account the `https://www.googleapis.com/auth/calendar` scope on an OAuth client separate from `RUHMAYA_GOOGLE_LINK_CLIENT_ID`, and set `RUHMAYA_CALENDAR_CLIENT_ID`, `RUHMAYA_CALENDAR_CLIENT_SECRET`, `RUHMAYA_CALENDAR_REFRESH_TOKEN`, and `RUHMAYA_CALENDAR_ID` (defaults to `primary`). Use the same organizer Google account that owns `RUHMAYA_MEET_*` so Meet presence and recording checks can access the generated Meet spaces.

If a paid appointment's meeting link is missing, open the staff purchase response and inspect the Calendar event status, Meet status, and Email history. For an approved retry, use `POST /api/owner/booking/sessions/{sessionId}/calendar/retry`. Recheck the same session after the worker runs. A generated link and a delivered notice have separate states.

Aladin reads permission-filtered `UserContext.read` and resolves the live staff assignment before acting on a session. Each feature supplies its source projection by `clientId` and `sessionId` through `RuhmayaFeature.history`. Payment, booking and summary changes appear from their owners on the next history read. Keep staff-only fields inside the source and explicitly approve client-visible summaries or follow-ups. For delegated operations, construct a trusted `Principal` from the verified actor with exact action and target grants. Public requests supply no principals or grants. Reflection Room entries have no submission endpoint and are excluded from the catalogue, intake, history, and assistant contracts.

## Link a participant's Google account

Authenticated clients can select **Link Google Account** on **Your history** (`/client/history`). Assigned or unassigned instructors can do this in **Staff workspace** (`/staff`). The mapping belongs to the signed-in RUHMAYA account. An existing mapping is immutable through the web application. Booked recording uses this verified account when checking attendance.

1. Enable the **Google People API** in the Google Cloud project. Configure the OAuth consent audience and add the two verification users if the app is in external testing. Create a dedicated **Web application** OAuth client for participant linking. The flow requests `openid profile` with online access. [Google OpenID Connect](https://developers.google.com/identity/openid-connect/openid-connect) · [People API account lookup](https://developers.google.com/people/api/rest/v1/people/get)
2. Set `RUHMAYA_ORIGIN` to the origin the browser actually uses, including its port. Use HTTPS for deployment. For local development a loopback HTTP origin such as `http://localhost:5173` is supported. Register both exact redirect URIs below, replacing `<origin>` with that value.
   - `<origin>/api/callbacks/google-account/client`
   - `<origin>/api/callbacks/google-account/instructor`
3. Set server-side `RUHMAYA_GOOGLE_LINK_CLIENT_ID` and `RUHMAYA_GOOGLE_LINK_CLIENT_SECRET`. The feature reuses the application MongoDB connection. In development memory mode supply `MONGODB_URI` and name the application database in that URI or `MONGODB_DATABASE`. The database user needs collection, index, read and write access. Leave the two linking variables empty to disable linking. Keep OAuth codes, callback query strings, cookies and tokens out of proxy and application logs.
4. Restart RUHMAYA with its existing client authentication adapter and instructor sign-in. Each participant must still be authenticated on the top-level return from Google. Sign in using separate browser profiles, open the corresponding page, and select the account each person will use for Meet. Verify both pages report **Google account linked and verified** after reload.
5. In the application database, check `ruhmaya_google_identities` for one row per participant, with the correct role, RUHMAYA principal ID, verification time and distinct `googleUserId`. Privately compare the two `users/…` values with the organizer-authorized Meet roster's `signedinUser.user` for a real call joined with those accounts. [Meet participant identity](https://developers.google.com/workspace/meet/api/reference/rest/v2/conferenceRecords.participants#SignedinUser)

For automated verification, point `RUHMAYA_TEST_MONGOD` at a local mongod executable. Run `node --import ./server/register-tsx.mjs --test server/test/google-account.test.ts` from the repository root. With Playwright Chromium installed, run `npm run build -w client` and then `node --import ./server/register-tsx.mjs --test client/test/e2e/google-account.mjs`. These tests use disposable databases, locally signed tokens and simulated Google responses.

## Google Meet participant presence

Set `RUHMAYA_MEET_CLIENT_ID`, `RUHMAYA_MEET_CLIENT_SECRET`, and `RUHMAYA_MEET_REFRESH_TOKEN` in the server's local `.env` or deployment secrets. Use a refresh token issued to that OAuth client by the meeting organizer with the `https://www.googleapis.com/auth/meetings.space.readonly` scope. RUHMAYA obtains and caches the access token in memory, refreshes it before expiry, and retries one rejected access token. An OAuth error can mean the organizer needs to authorize again.

For a local test, set `BRAINER_MODE=memory`, provision an owner account as described above, and set these three variables to your manual test values:

- `RUHMAYA_MEET_TEST_LINK` takes the manually created `https://meet.google.com/...` join link.
- `RUHMAYA_MEET_TEST_CLIENT_GOOGLE_USER_ID` takes the test client's verified `signedinUser.user` from the Meet API, in `users/...` format.
- `RUHMAYA_MEET_TEST_INSTRUCTOR_GOOGLE_USER_ID` takes the assigned test instructor's distinct verified Google user ID in the same format.

Run `npm run dev` from the repository root. With an owner session cookie from `POST /api/staff/session`, request `GET /api/owner/meet/test/presence`. The route is available independently of Booking. Repeat the request as the client and instructor join, as either leaves, and after they rejoin. The `bothConnected` value should go from `false` to `true` to `false` to `true`. The reconnecting role's `reconnections` should increment. Leaving from one device while connected on another keeps the role present.

For booked appointments, the purchase buyer must have a RUHMAYA client ID and a current instructor assignment. Each participant must link their own Google account. Meet reads both role-specific records from `ruhmaya_google_identities` in the application MongoDB before and after checking attendance. Missing verified identities keep recording ineligible. The former `RUHMAYA_MEET_GOOGLE_USER_IDS` map is ignored. Participants who previously relied on that map must link their accounts. The manual test variables above apply only to the manual Meet. An owner or the client's currently assigned instructor can call `GET /api/owner/meet/sessions/{sessionId}/presence` when the appointment has a ready Meet link. RUHMAYA resolves the link and both identities on the server. A missing mapping or a meeting that is still being provisioned returns 409.

Both routes read the active conference on request. Each role returns `not_joined`, `present`, or `left` with the timestamps of its latest continuous connection and the number of reconnects in that conference. When there is no active conference, both roles are null and `bothConnected` is false. If Google returns an error, the API returns an error response instead of an attendance result. Call the endpoint again to refresh the snapshot.

## Session recording consent

For booked sessions, the client uses `GET /api/client/recording-consent/sessions/{sessionId}` and assigned staff use `GET /api/owner/recording-consent/sessions/{sessionId}`. The owner can also read the status. Use `PUT` on the same path with `{"consent":true}` to grant consent for a confirmed appointment or `{"consent":false}` to withdraw. Only the client and assigned instructor can write, each for their own role.

MongoDB stores the latest decision for each role with `grantedAt` and `withdrawnAt` as Unix milliseconds. A decision applies to one booking session and its current instructor assignment. Both participants need to consent again after reassignment. Repeating the same decision preserves its timestamp.

`canRecord` is true only when both current decisions are granted and the active Meet roster contains both verified Google accounts and nobody else. `hasUnexpectedParticipant` is true when a guest, anonymous user, or dial-in participant is connected. Multiple connections from either authorized Google account are allowed. Results are recalculated on each request, so eligibility can return after the guest leaves. `bothConnected` and `hasUnexpectedParticipant` are null when the roster is unavailable or the consent check skips it. Withdrawal is saved independently of Google availability.

### Test consent with a manual Meet link

Use the six Meet OAuth and manual test variables from the participant presence section and a configured RUHMAYA owner account. Start an isolated backend from the repository root. These command-line overrides leave the existing deployment settings in `.env` intact.

```bash
NODE_ENV=development BRAINER_MODE=memory RUHMAYA_DEPLOYMENT_MODULE= \
  BRAINER_HOST=127.0.0.1 BRAINER_PORT=3001 RUHMAYA_ORIGIN=http://127.0.0.1:5174 npm run dev
```

In another terminal, start Vite on a matching port.

```bash
BRAINER_DEV_API_PORT=3001 npm run dev -w client -- --host 127.0.0.1 --port 5174 --strictPort
```

1. Open `http://127.0.0.1:5174/staff/sign-in` and sign in as owner. Run the following in the browser console on that origin.

   ```js
   async function meetConsent(role, consent) {
     const base = '/api/owner/recording-consent/test';
     const res = await fetch(role ? base + '/' + role : base, role ? {
       method: 'PUT',
       headers: { 'Content-Type': 'application/json' },
       body: JSON.stringify({ consent })
     } : {});
     console.log(res.status, await res.json());
   }
   ```

2. Run `await meetConsent()` to see two pending decisions. Run `await meetConsent('client', true)` and `await meetConsent('instructor', true)` to simulate separate grants. The endpoint uses a generated test session ID.
3. Join the manual link with the two configured Google accounts and run `await meetConsent()`. Expect `bothConnected: true`, `hasUnexpectedParticipant: false`, and `canRecord: true`. Have either account leave, check for `canRecord: false`, and have them rejoin and check for `true`.
4. Admit a third account or anonymous guest. Both expected people can still be connected, but `hasUnexpectedParticipant` becomes true and `canRecord` becomes false. After the guest leaves, check again for `canRecord: true`.
5. Run `await meetConsent('client', false)` or `await meetConsent('instructor', false)`. The selected role becomes withdrawn and `canRecord` becomes false. Grant again to repeat the checks.

The test endpoints are mounted only with `NODE_ENV=development`, `BRAINER_MODE=memory`, and a configured manual Meet. Decisions are shared by the owners of that local test instance and reset when it restarts.

The development consent `GET` checks the roster even while consent is pending. `conferenceId` and the two per-role connection flags help distinguish a missing participant from an ended call. A null `conferenceId` with both connection flags `false` means no active call. Null connection flags mean the roster could not be verified.

## Google Meet recorder prototype

Use the [manual Meet consent setup](#test-consent-with-a-manual-meet-link). Start the memory-mode backend, sign in as a development owner through Vite, and open the recorder on that same origin. The recorder uses the same owner session and test endpoint. The production build excludes the recorder page.

1. Open `http://127.0.0.1:5174/dev/meet-recorder/` in desktop Chrome. In a separate Chrome tab on the same device, have the instructor join the configured manual Meet with the expected Google account. Have the second participant join later from a second device or browser profile. Use headphones to check for clean audio.
2. Click **Enable Capture**, choose the configured Meet tab, enable **Share tab audio**, and allow microphone access. Chrome shows tab sharing while the recorder identifies the missing consent or participant. If the status reports an unexpected participant, check that both test users joined with the configured Google accounts.
3. Have the other participant join and ask for explicit consent to capture the tab and instructor microphone. Use the recorder’s **Client explicitly agreed** and **Instructor explicitly agreed** buttons to enter each decision for the displayed manual test session. The console helper remains available for testing withdrawal. Verify that **Recording** appears automatically once the API reports `canRecord: true`. Tell the other participant when recording starts.
4. Have each person speak separately and change something visible in Meet. Have the second participant leave. Verify that the recorder stops and Chrome releases tab sharing. Click **Download WebM** and verify the video and both voices. Download the file before enabling capture again.
5. Have the second participant rejoin. Verify that recording stays stopped. Click **Enable Capture** and choose the Meet tab again. After recording starts, use **Emergency Stop** or Chrome’s **Stop sharing**. Confirm the indicator clears, capture ends, and any completed footage is available for download.
6. In separate takes, withdraw one role’s consent with `await meetConsent('client', false)`, admit an unexpected test participant, or block `/api/owner/recording-consent/test` in the recorder tab’s DevTools. Verify that each stops capture and discards the take. Restore the consent, roster, or request before clicking **Enable Capture** for the next test.
7. With a consent decision missing, enable capture in a fresh Meet call. End the call while the recorder is waiting. Verify that Chrome releases sharing and microphone capture. A WebM becomes available only after a take with recorded data ends normally.

The recorder makes a fresh request about two seconds after each successful check. Each request has a five-second deadline. A successful check expires eight seconds after its request began. Google’s roster propagation and browser scheduling affect observed detection time.

The prototype checks that the selected surface is a browser tab with an audio track. Verify the meeting itself in Chrome’s picker. The recorder spills larger takes to origin-private browser storage. Keep the recorder tab open through upload. Run the automated recorder tests with `npm test -w client`.

### Private local recording storage

Keep the existing Meet, account and consent configuration. Set `RUHMAYA_RECORDING_MONGODB_URI` to the private recording metadata database and restart the backend. The default database is `ruhmaya_recordings` and its recording metadata collection is `ruhmaya_recordings`. The manual test still requires development memory mode. For booked appointments, the assigned instructor opens **Staff workspace → View bookings**, selects the booking, and uses **Appointment recording** on the confirmed session with a ready Meet link. The client grants or withdraws their own consent on the booking result page. The instructor grants or withdraws theirs on the staff appointment. **Join Google Meet** opens the booked meeting in another tab. In the appointment, select **Enable Capture**, choose that Meet tab with tab audio, and allow microphone access. The recorder waits for consent and verified attendance, then starts automatically. A participant leaving ends and saves a valid take. Leave the appointment open through upload. Workspace recording requires configured private storage, a secure browser context, and the existing organizer Meet access. The development page also supports `/dev/meet-recorder/?session=<booking-session-uuid>`. The manual page uses the existing simulated role IDs.

After a valid stop, keep the recorder open through upload. **Download WebM** saves the original browser capture. Once the server accepts the source, conversion continues independently of the tab. **View saved recording** opens the private file. When **MP4 saved to private recording storage** appears, **Download MP4** downloads the converted file. Playback, byte-range requests, conversion status and downloads use the same authenticated recording URL and assignment checks. The sealed upload ticket lasts one hour in the running process. **Retry upload** resends an interrupted upload.

The service first validates and durably saves the WebM. One background encoder per private directory produces H.264 (CRF 22, veryfast, yuv420p) and AAC (128 kbit/s) with the MP4 index at the front for streaming. It preserves resolution and variable frame timing, padding odd dimensions by one pixel. The H.264 peak bitrate targets 1.6 times the measured source video bitrate, bounded between 384 kbit/s and 4 Mbit/s. Conversion runs at reduced scheduling priority and uses two video threads, one audio thread, a 2 GiB address-space ceiling and a wall-clock deadline of up to two hours. Disk limits cover both files during conversion. FFprobe checks the video and audio packets, codecs, geometry, duration and track lengths before the server publishes the MP4 and records its SHA-256, byte count and media metadata. The source is removed after the MongoDB update. A conversion failure leaves the accepted WebM available through the same private URL. The maintenance sweep retries after ten minutes and resumes pending work after restart. Existing archived WebMs retain their format and playback URLs.

| Setting | Default or purpose |
| --- | --- |
| `RUHMAYA_RECORDING_DIR` | `~/.local/share/ruhmaya/recordings` for the server user. Choose an absolute, service-owned private directory outside the workspace and static roots. |
| `RUHMAYA_RECORDING_MONGODB_URI`, `RUHMAYA_RECORDING_MONGODB_DATABASE` | Explicit opt-in URI and optional dedicated database name. |
| `RUHMAYA_RECORDING_MAX_SECONDS`, `RUHMAYA_RECORDING_MAX_BYTES` | 7,200 seconds and 536,870,912 bytes per take. |
| `RUHMAYA_RECORDING_TOTAL_BYTES`, `RUHMAYA_RECORDING_FREE_BYTES` | 10 GiB directory budget and 256 MiB required free-disk reserve. |
| `RUHMAYA_RECORDING_RETENTION_DAYS` | Unset keeps valid recordings indefinitely. Positive approved days stamp new files only. Clearing the setting suspends expiration sweeps. Startup and one-minute sweeps reconcile eligible deletions and abandoned partials. |
| `RUHMAYA_RECORDING_FFMPEG` | Path to the backend FFmpeg executable, default `ffmpeg` on the service PATH. Use FFmpeg 6+ with libx264 and AAC, and Linux `prlimit` from util-linux. |
| `RUHMAYA_RECORDING_FFPROBE` | Optional managed FFprobe executable. A platform-specific binary is included. The server scans WebM packets and hashes the incoming file. |
| `VITE_RECORDING_WIDTH`, `VITE_RECORDING_HEIGHT`, `VITE_RECORDING_FPS` | Capture maxima of 1280 × 720 and 15 fps. |
| `VITE_RECORDING_VIDEO_BPS`, `VITE_RECORDING_AUDIO_BPS`, `VITE_RECORDING_CODEC` | 500,000 and 64,000 bits/s, Opus audio. Auto selects VP9 when the browser reports suitable encoding performance and falls back to VP8. Set `vp8` or `vp9` to request a supported preference. |

At the default 564,000 combined bits/s, 45 minutes corresponds to 190.35 decimal MB before container overhead. The Chromium suite prints measured packet rates, actual bytes, and 45-minute projections for a local-motion scene and a full-screen motion stress case. A browser encoder can exceed its requested bitrate. A hard browser file-size or spool failure discards the incomplete take.

The server uses Linux `flock` and a local filesystem supporting directory locks, fsync and hard links. It permits one writer per directory. MP4 names are `<session-uuid>_<recording-uuid>.mp4`. The directory is mode 0700, files are 0600. A private publishing journal in MongoDB allows recovery between a validated upload and atomic publication. A total-space or reserve failure leaves existing recordings in place. Use one matched database and directory per environment and back them up together.

Chromium retains at most 256 KiB of initial chunks and an 8 MiB application write queue before stopping on backpressure. Larger files use origin-private storage and a disk-backed File for upload and manual download. Browser internals, encoded buffers and temporary swap files consume additional resources. Interrupted uploads retry from byte zero. Discarded takes never start an upload. Origin-private files left by a closed or crashed tab are swept on the next recorder visit. The server verifies a fresh eligibility ticket and observes withdrawal markers, roster failures, conference changes and lease expiry before it authorizes an upload. Sampling cannot detect every intervening roster change. A browser tab capture cannot attest the identity of the shared tab or the origin of uploaded bytes.

For the browser suite, install Playwright Chromium with `npx playwright install chromium --only-shell`. Put an FFmpeg executable with the required encoders on PATH. Install a local `mongod` on PATH or set `RUHMAYA_TEST_MONGOD` to its executable. Run `npm run test:meet-recorder:e2e -w client`. The suite starts a disposable database and loopback application servers, exercises Chromium recording and decoding, inspects disk files and metadata, and removes its fixtures.

## Verification and release

Run `npm run check -w server` and `npm test -w server`. Set `RUHMAYA_TEST_MONGODB_URI` and `BRAINER_TEST_MONGODB_URI` to a disposable replica set to include MongoDB-backed tests. Set `RUHMAYA_BOOKING_TEST_MONGO` to run Booking’s replica-set tests for slot contention and competing intake receipt claims.

The mounted API verification used a local MongoDB replica set. The test exercised staff protection, rejected intake, persisted submissions after a failed delivery, verified payment failure and retry, a replayed success callback, overlapping paid purchases, meeting and reminder reconciliation, a reschedule, and payment and summary corrections. Gateway, Calendar, Meet, Email, client identity, and AI policies used fixtures. The server startup and compiled-entry-point smoke tests loaded the fixture deployment module and checked Booking availability, an Aladin response, staff API sign-in, readiness, and graceful shutdown. Production providers and the live address require separate checks.

| Pending approval | Owner |
| --- | --- |
| Intake questions, mandatory fields, consent text, recipient, retention, and deletion rules | RUHMAYA product owner and data owner |
| Client authentication, ownership rules, chat permissions, response hours, and notifications | RUHMAYA product owner and identity owner |
| Self Discovery duration and final Progress terms, plus booking, reschedule, cancellation, and refund rules | RUHMAYA product owner with Booking |
| Gateway, Google Calendar and Meet, email sender and recipients, reminder timing, and provider credentials | Booking and RUHMAYA account owners |
| Approved AI sources, recording consent and retention, client-visible summaries, and automation/capture rules | Aladin and RUHMAYA product owner |
| Live address, milestone, and owner access handover channel | RUHMAYA release owner |
