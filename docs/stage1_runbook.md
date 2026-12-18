# RUHMAYA Stage 1 staging runbook

## Configure staging

Use a staging HTTPS origin, a staging MongoDB replica set, and test inboxes. Store credentials in the deployment’s secret settings.

On Render, select the branch containing the staging module and leave the Root Directory at the repository root. Set the build command to `npm ci --include=dev && npm run build`, the start command to `npm start`, and the health check path to `/healthz`. Use Node.js 22.12 or later and let Render supply `PORT`. Use a service that stays running so the in-process workers can send reminders when they are due. [Render web services](https://render.com/docs/web-services)

| Setting | Example | Purpose |
| --- | --- | --- |
| `BRAINER_MODE` | `production` | Use the persistent application database. |
| `BRAINER_HOST` | `0.0.0.0` | Listen on Render’s network interface. |
| `NODE_ENV` | `production` | Run the production server. |
| `RUHMAYA_ORIGIN` | `https://staging.ruhmaya.life` | Public origin for booking links and browser requests. |
| `MONGODB_URI` | `mongodb://mongo-1:27017,mongo-2:27017,mongo-3:27017/?replicaSet=rs0` | Shared application replica set. |
| `MONGODB_DATABASE` | `ruhmaya_staging` | Staging database name. |
| `RUHMAYA_DEPLOYMENT_MODULE` | `server/dist/ruhmaya/staging/deployment.js` | Loads the compiled staging module relative to the repository root. |
| `RUHMAYA_STAFF_ACCOUNTS` | `[{"id":"owner","username":"owner","role":"owner","passwordHash":"<generated hash>"}]` | Staging owner account. |
| `RUHMAYA_OWNER_EMAIL` | `owner@example.test` | Owner’s test inbox. Use `ruhmaya.life@gmail.com` in production. |
| `RUHMAYA_OIDC_ISSUER` | `https://accounts.google.com` | Approved OpenID Connect issuer for customer sign-in. |
| `RUHMAYA_OIDC_CLIENT_ID`, `RUHMAYA_OIDC_CLIENT_SECRET` | Client sign-in OAuth credentials | Separate confidential web client for customer sign-in. |
| `RUHMAYA_RESEND_API_KEY` | Render secret | Resend sending key for the approved sender domain. |
| `RUHMAYA_MAIL_FROM` | `RUHMAYA <booking@staging.ruhmaya.life>` | Address on the Resend-verified sender domain. |
| `RUHMAYA_SUBMISSION_POLICY` | `{"intakeRetention":{"days":30,"ownerDeletion":true}}` | Enable Client Onboarding Form submissions with an approved retention policy. |

The compiled deployment module sets the following values in `booking.policy`.

| Policy value | Example | Purpose |
| --- | --- | --- |
| `unpaidMinutes` | `30` | Initial slot reservation. The checkout deadline can allow receipt uploads after this hold lapses. |
| `reviewWindowMinutes` | `1440` | Review window after receipt upload. An available slot can be held during review. |
| `reminderBeforeMinutes` | `[1440, 120, 60]` | Queue a client reminder 24 hours, 2 hours, and 1 hour before each session when those times are still ahead. |

1. Set `RUHMAYA_ORIGIN` to the exact HTTPS origin customers use, with no path. For a Vercel frontend, use its staging origin and proxy all `/api/*` requests, including the OIDC callback, to the staging Render service under that same browser origin. When using the frontend built and served by Render, use the Render origin. [Vercel external rewrites](https://vercel.com/docs/routing/rewrites#rewrites-to-external-origins)
2. Create a dedicated **Web application** OAuth client in Google Auth Platform and register `<RUHMAYA_ORIGIN>/api/callbacks/client-sign-in` as an authorized redirect URI. Configure the audience for customer accounts and add staging test users if applicable. Copy the client ID and secret to Render. Other issuers must support HTTPS discovery, signed ID tokens, PKCE S256, and an `email_verified` claim. [Google OpenID Connect](https://developers.google.com/identity/openid-connect/openid-connect)
3. Configure Resend with a verified sender domain and test inboxes. Email activity reports provider acceptance. Verify delivery in the test inbox and Resend dashboard. The adapter reuses the outbox ID on retry and stops provider submissions 23 hours after the first attempt because Resend keeps keys for 24 hours. After an extended outage, reconcile unacknowledged sends in Resend before arranging any manual resend. [Resend idempotency keys](https://resend.com/changelog/idempotency-keys)
4. Deploy and check `GET /healthz` for `200` and `{"status":"ok"}`. Check that `GET /api/public/client-access` returns `signInPath: "/api/public/client-sign-in"`. Sign in from a booking or at `/client/sign-in` and verify that customers can continue to checkout. Sign in as the owner at `/staff/sign-in` and check schedule access. Missing required provider settings stop module configuration. A missing `RUHMAYA_OWNER_EMAIL` generates a warning and disables owner copies.
5. Keep existing outbox rows when deploying the reminder policy. Existing reminders keep their due times. The three offsets apply to new confirmations and reschedules.

The staging policy uses the existing four-week Self Discovery spacing on initial booking and allows rescheduling or cancelling upcoming sessions. The owner can use the existing lost-slot resolution action to place an approved payment into future slots. Confirm these change rules before using the staging module in production.

## Restore Calendar for a future rollout

The current module leaves external Calendar conflict checks, event sync, and Meet link creation disabled. Restore the built-in Calendar adapter for those features.

| Future setting | Example | Purpose |
| --- | --- | --- |
| `RUHMAYA_CALENDAR_ID` | `primary` | Calendar used by the staging organizer. |
| `RUHMAYA_CALENDAR_CLIENT_ID`, `RUHMAYA_CALENDAR_CLIENT_SECRET`, `RUHMAYA_CALENDAR_REFRESH_TOKEN` | Organizer OAuth credentials | Use the organizer’s Calendar OAuth grant when the module uses the built-in Calendar adapter. |

Create a separate Calendar organizer OAuth client and grant it access to the staging calendar. [Calendar setup](backend-operations.md#booking-and-aladin-integrations)

## Set the business schedule

Sign in as the owner. Read `GET /api/owner/booking/schedule` to get the current `noticeMinutes` and `horizonDays`. Send the following schedule to `PUT /api/owner/booking/schedule` with those two values included. On a fresh database, use the deployment’s approved notice and booking horizon. Public availability for `clarity-online` requires `from` and `to` timestamps with offsets. For a valid range, a `404 NOT_FOUND` while the service is listed indicates Booking did not mount. A `503 booking_schedule_unconfigured` means Booking mounted and needs the owner to save a schedule.

```json
{
  "zone": "Asia/Kolkata",
  "stepMinutes": 60,
  "hours": [
    { "weekday": 1, "startMinute": 720, "endMinute": 1020 },
    { "weekday": 2, "startMinute": 720, "endMinute": 1020 },
    { "weekday": 3, "startMinute": 720, "endMinute": 1020 },
    { "weekday": 4, "startMinute": 720, "endMinute": 1020 },
    { "weekday": 5, "startMinute": 720, "endMinute": 1020 }
  ]
}
```

Check that a free weekday offers 12:00, 1:00, 2:00, 3:00, and 4:00 pm IST. Check that the weekend offers no sessions. Each session lasts 45 minutes, and Online and In-Person bookings use the same schedule.

## Owner first-time setup

1. Sign in as an owner. Read the settings and revision using `GET /api/ruhmaya/staff/payment-settings`. Use `PUT` on that route to save the revision, UPI ID, payee name, and the in-person address if offered.
2. Use `PUT /api/ruhmaya/staff/payment-settings/qr` with a raw PNG or JPEG image up to 2 MiB. Use a fixture QR for a simulated payment. For a separately authorized test transfer, verify the QR resolves to the approved staging payee and UPI ID.
3. Check `GET /api/ruhmaya/payment-settings` reports `available` and, if the address was set, `inPersonAvailable`. Open its `qrUrl` and check the image.

## Release verification

From the repository root, run:

```sh
npm run check
npm test
npm run build
npx playwright install chromium --only-shell
node --import ./server/register-tsx.mjs --test client/test/e2e/booking.mjs
```

The browser test uses loopback servers, a controlled clock, synthetic payment proof, and fixture Calendar and mail providers. To use an installed Chromium-compatible browser, set `RUHMAYA_TEST_CHROMIUM` to its executable. For MongoDB-backed verification, set `RUHMAYA_BOOKING_TEST_MONGO` and `RUHMAYA_TEST_MONGODB_URI` to a disposable replica set before running the server suite. Check that its booking concurrency and deployment tests ran. The other database-backed suites use `BRAINER_TEST_MONGODB_URI` and `RUHMAYA_TEST_MONGOD`.

After building, set `RUHMAYA_TEST_MONGODB_URI` to a disposable replica set and run `RUHMAYA_TEST_RENDER_BUILD=1 node --import ./server/register-tsx.mjs --test server/test/render-deployment.test.ts`. This starts the compiled Render module without Calendar credentials, signs in with a signed OIDC fixture, uploads synthetic payment proof, and checks confirmation and reminders with fixture Resend responses.

### Full booking staging checklist

Run the booking and email checks on the current module and the Calendar and Meet checks after restoring Calendar. Use isolated test accounts, a test calendar, and test inboxes. Use synthetic proof for an isolated staging booking. A real transfer requires separate authorization. If authorized, use an approved test QR, match the transaction against the receiving account, and restore any temporary offer price after the test.

- [ ] Sign in separately as the client and owner. Select a slot more than 24 hours ahead. Verify the hold and checkout deadlines, quoted amount, validated QR, payee, and reference. Upload test proof and confirm it appears in **Bookings → To verify**.
- [ ] Reject the fixture proof and follow the link from the client inbox back to the same purchase. Upload corrected proof. Approve twice and verify one effective confirmation and one Calendar event per session.
- [ ] Check the confirmed time in IST in the client and owner inboxes. For online bookings, join the actual Meet as a test client. If Calendar returns the link later, verify the existing follow-up. For in-person bookings, check the configured address in the confirmation.
- [ ] Check the outbox or **Email activity** for due times at 24 hours, 2 hours, and 1 hour before the session. Verify inbox delivery for the one-hour reminder. Approving after a reminder time has passed should skip that reminder.
- [ ] Reschedule and verify the pending reminders now use the new session time. Cancel before the next reminder and verify it stays suppressed. Check that repeated worker runs do not duplicate sends.
- [ ] Verify that an approved payment for a lost slot appears in **Needs resolution**. Check that it did not create a conflicting Calendar event or send a confirmation.

## Roll back

1. Record the release being rolled back and any staging receipts still waiting for review. Reconcile outstanding transfers before accepting more bookings on the previous build.
2. Redeploy the previous application build with its matching deployment module and configuration. Stage 1 adds optional fields to the existing booking records, so the previous build can still read them. Receipts stay in their private collection for the Stage 1 build to use when it returns.
3. Check readiness, staff sign-in, and the catalogue on the restored build. Keep the receipt collection and payment records available for reconciliation.

## Pending from the client

- [ ] Logo files (SVG or transparent PNG ≥ 600px) and favicon. She sent the logo by email on 29/10; check the inbox before asking again.
- [ ] Realistic (not AI) photo of an Indian woman for the philosophy banner and hero
- [ ] Still-life image in original resolution
- [ ] Original high-resolution portrait for About Me
- [ ] **Refund and cancellation policy** (D10)
- [ ] FAQ answers for booking/payment questions; replacement text for "How do I begin?"
- [ ] In-person address (D11)
- [ ] Payment: UPI ID, payee name, QR image
- [ ] Per-page SEO titles and descriptions (optional; derived from her text if not supplied)
