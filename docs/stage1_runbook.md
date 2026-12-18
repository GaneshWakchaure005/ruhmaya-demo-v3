# RUHMAYA Stage 1 staging runbook

## Configure staging

Use a staging HTTPS origin, a staging MongoDB replica set, the staging Google Calendar, and test inboxes. Store credentials in the deployment’s secret settings.

| Setting | Example | Purpose |
| --- | --- | --- |
| `BRAINER_MODE` | `production` | Use the persistent application database. |
| `NODE_ENV` | `production` | Run the production server. |
| `RUHMAYA_ORIGIN` | `https://staging.ruhmaya.life` | Public origin for booking links and browser requests. |
| `MONGODB_URI` | `mongodb://mongo-1:27017,mongo-2:27017,mongo-3:27017/?replicaSet=rs0` | Shared application replica set. |
| `MONGODB_DATABASE` | `ruhmaya_staging` | Staging database name. |
| `RUHMAYA_DEPLOYMENT_MODULE` | `/etc/ruhmaya/staging.mjs` | Supplies client sign-in, the booking policy and a booking mail provider. |
| `RUHMAYA_STAFF_ACCOUNTS` | `[{"id":"owner","username":"owner","role":"owner","passwordHash":"<generated hash>"}]` | Staging owner account. |
| `RUHMAYA_OWNER_EMAIL` | `owner@example.test` | Owner’s test inbox. Use `ruhmaya.life@gmail.com` in production. |
| `RUHMAYA_CALENDAR_ID` | `primary` | Calendar used by the staging organizer. |
| `RUHMAYA_CALENDAR_CLIENT_ID`, `RUHMAYA_CALENDAR_CLIENT_SECRET`, `RUHMAYA_CALENDAR_REFRESH_TOKEN` | Organizer OAuth credentials | Use the organizer’s Calendar OAuth grant when the module uses the built-in Calendar adapter. |
| `RUHMAYA_SUBMISSION_POLICY` | `{"intakeRetention":{"days":30,"ownerDeletion":true}}` | Enable Client Onboarding Form submissions with an approved retention policy. |

In the deployment module, set the following values in `booking.policy`. Keep the existing policy’s eligibility and change rules.

| Policy value | Example | Purpose |
| --- | --- | --- |
| `unpaidMinutes` | `30` | Time to upload the first receipt before the unpaid hold expires. |
| `reviewWindowMinutes` | `1440` | Extend the hold for review when the client uploads a receipt. |
| `reminderBeforeMinutes` | `[1440, 120]` | Queue a reminder one day and two hours before each session when those times are still ahead. |

1. Provision the owner account, client sign-in, Calendar access, and the mail provider. Use verified client email addresses for notices. Follow the existing adapter setup instructions. [Backend operations](backend-operations.md#booking-and-aladin-integrations)
2. Build and start the server with the staging configuration. Check that `GET /healthz` returns `200` and `{"status":"ok"}`.
3. Check the startup log. A missing `RUHMAYA_ORIGIN`, `MONGODB_URI`, or required booking mail provider stops startup. A missing `RUHMAYA_OWNER_EMAIL` produces one warning and owner copies are disabled.

## Set the business schedule

Sign in as the owner. Read `GET /api/owner/booking/schedule` to get the current `noticeMinutes` and `horizonDays`. Send the following schedule to `PUT /api/owner/booking/schedule` with those two values included. On a fresh database, use the deployment’s approved notice and booking horizon.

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

1. Open **Owner Area → Payment settings** and enter the staging UPI ID and payee name. Use a UPI account approved for receiving the staging test payment.
2. Upload its PNG or JPEG QR image (up to 2 MiB). Preview it and check that it resolves to the same payee and UPI ID.
3. Enter the in-person session address and save. An in-person booking becomes available after an address is set.
4. Open the public payment settings response at `/api/ruhmaya/payment-settings` and check that `available` and `inPersonAvailable` are true. Open the returned `qrUrl` and check the image.

Review this runbook with the project owner before making the real payment. Use a staging deployment that includes the booking, payment, onboarding and Owner Area screens.

## Test a real ₹1 UPI payment

- [ ] In **Owner Area → Services**, record the current Clarity Online price. Temporarily set it to ₹1 (100 paise) and verify the staging booking page shows ₹1.
- [ ] In a separate browser session, sign in as a test client and select a slot more than 24 hours ahead. Confirm the quote is ₹1 and the booking is held.
- [ ] Open the QR in a UPI app. Verify the payee and ₹1 amount, enter the `RM-…` reference in the payment note, and pay once.
- [ ] Upload the receipt on staging. Check that the client sees the receipt acknowledgment and that the owner’s test inbox receives a receipt-to-verify message.
- [ ] Complete the Client Onboarding Form with test answers and return to the booking result.
- [ ] In **Owner Area → Bookings → To verify**, open the receipt and compare the ₹1 amount and reference with the actual payment before approving it.
- [ ] Check that the same booking shows **Confirmed**. Open the staging Calendar and verify there is one event with the correct time and a working Google Meet link.
- [ ] Check the confirmation in both the client and owner inboxes. Verify the time in IST and the Meet link in both messages. Check that the booking has a 24-hour and a 2-hour client reminder queued.
- [ ] Restore the original offer price even if the test stops early. Reload the public offer and confirm the original price is back.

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
