# Agent 7 — Full-flow tests, production hardening, staging runbook

**Wave 4.** Starts after Agents 1–6 are merged. This agent changes no business rules. If it finds a bug, it fixes it with a test, or hands it back to the owning agent's area with a failing test.
**Branch:** `stage1/agent7-release` · **Read first:** the whole `docs/no_ui_backend_plan.md`, stage plan §6.10, §7.5, §8, §9.

## Goal
Prove the whole Stage 1 backend works together, is safe to run in production, and that a person can set it up on staging and test a real ₹1 UPI payment.

## Owns
- New `server/test/stage1-flow.test.ts`
- New `docs/stage1_runbook.md`
- Small fixes anywhere, each with a test and a line in the PR

## Steps
1. **Full-flow tests** (in-memory store + fake calendar + fake mail, fixed clock, real HTTP: `app.listen(0)` + `fetch`, the same way `server/test/ruhmaya.test.ts` does it; no new dependency):
   - Clarity Online: sign in → quote → create (slot held) → start manual → upload → attach form → owner approves → calendar event with Meet → confirmation to client and owner → both reminders queued.
   - Clarity In-Person: same, but no conference, address in the email.
   - Self Discovery: 4 weekly slots, one ₹3,999 payment, all 4 confirmed, 8 reminders.
   - Form skipped: confirmed anyway; owner sees form pending; emails carry the form link.
   - Reject → new upload → approve.
   - Double approve → one confirmation, one calendar event.
   - No upload → hold expires → slot is bookable again.
   - Late approve after the slot was taken → needs resolution.
   - Spoofed file → 422; 6 MB → 413; other client → 403.
   - Payments unavailable before settings; in-person unavailable before address.
2. **Same flow on real MongoDB** (gated by `RUHMAYA_BOOKING_TEST_MONGO`): one happy path + one concurrent double-approve with `Promise.all`. Run it locally with the docker command in plan §5.4 and paste the result in the PR.
3. **Production checks** (fix or document each):
   - Startup fails fast with a clear message if `RUHMAYA_ORIGIN` or `MONGODB_URI` is missing in production, or the deployment module gives no mail provider while booking notices are on. If `RUHMAYA_OWNER_EMAIL` is missing, startup logs one warning (no owner copies).
   - All new indexes are created at startup (`createMongoBookingStore`) and are idempotent.
   - `git grep` the new code for `console.log`, logged UTR, phone, email or form answers → none.
   - Every new route has access checks (list them in a table in the PR: route → action → test name).
   - Body limits: JSON routes keep their small limits; only the two upload routes allow 5 MiB / 2 MiB.
   - Error responses never include stack traces or file bytes.
   - The existing server smoke test (`ruhmaya-deployment.mjs`) still starts with the new config.
4. **Runbook** `docs/stage1_runbook.md` (simple English, step by step):
   - Env vars (new ones: `RUHMAYA_OWNER_EMAIL`; reminder and review-window policy values) with example values.
   - Setting the business schedule (Mon–Fri 12–5 pm IST JSON from stage plan §6.9).
   - Owner first-time setup: UPI ID, payee name, QR, in-person address.
   - **Staging test with a real ₹1 payment:** temporarily set one offer to ₹1 in the Owner Area, book, pay by UPI, upload, approve, check calendar, Meet link and both emails, then set the price back. Checklist with boxes.
   - Rollback: the new fields are optional, so deploying the previous build is safe; receipts stay in their collection.
   - What still needs the client (copy the pending list from stage plan §12).

## Tests (named)
- clarity online goes end to end from booking to reminders
- clarity in person has an address and no meet link
- self discovery confirms four sessions for one payment
- skipped form still confirms and shows form pending
- reject then re-upload then approve confirms once
- double approve creates one calendar event
- hold expires without a receipt and frees the slot
- late approval needs resolution
- unsafe uploads and other clients are refused
- payments and in-person stay off until settings are complete
- mongo flow commits once under concurrent approve (gated)

## Done
- [ ] `npm run check`, `npm test`, and the Mongo-gated run all pass. Paste the summary lines in the PR.
- [ ] Every stage plan §6.10 and §7.5 line (server side) maps to a test name in the PR.
- [ ] Runbook reviewed by you (the project owner) before the staging test.
