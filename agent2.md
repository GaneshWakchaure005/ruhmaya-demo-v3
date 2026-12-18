# Agent 2 — Emails and reminders (incl. payment emails)

**Wave 1.** No dependencies. Agents 4 and 5 call what you build, so keep the method names in `docs/no_ui_backend_plan.md` §3.4 exactly.
**Branch:** `stage1/agent2-emails` · **Read first:** plan §3.4, §4 (D7, D10, D11, D15), §5.3, stage plan §6.8.

## Goal
1. Two reminders per session (24 h and 1 h before). A reminder whose time has passed is skipped.
2. A version-controlled RUHMAYA email renderer in the repo (today the text lives only in the deployment module).
3. Three payment emails plus owner copies, sent through the existing delivery tracking.

## Owns
- `server/src/booking/email.ts`
- `server/src/booking/contracts.ts`: `NoticeKind`, `Notice`, `BookingPolicy.reminderBeforeMinutes`, `ownerEmail`
- `server/src/booking/index.ts`: policy validation only
- New `server/src/booking/ruhmaya-notices.ts` (the renderer)
- `server/src/booking/ruhmaya.ts`: only to plug in the default renderer
- New tests in `server/test/emails.test.ts`

## Steps
1. **Reminders**
   - `reminderBeforeMinutes?: number[]`. Validation in `index.ts`: 1–3 unique safe integers, each `1 … 180*1440`. **Breaking type change:** update every test and fixture that passes a number.
   - In `queueNotice()` for `kind === 'reminder'`: loop over the offsets. For each, `dueAt = session.start - before*minute`; **if `dueAt <= now`, skip it** (today it sends at once).
   - Mail id: `hash(['booking', session._id, session.revision, kind, recipientKey, before])`. Add `reminderBeforeMinutes` to `Notice`.
   - Keep the existing behaviour: reschedule bumps `revision` (old reminders cancelled, new ones queued), cancel removes queued reminders. The existing tests must still pass.
2. **Renderer** `ruhmaya-notices.ts`: `export function ruhmayaNotices(config: { origin: string; ownerEmail: string; address?: () => Promise<string | undefined> })` returns the `policy.notices` function plus a payment renderer.
   - Every email: plain text **and** a simple HTML version, IST times (`Asia/Kolkata`), `RUHMAYA` brand name, signature "Team RUHMAYA".
   - Online: Meet link (or "Your Google Meet link will follow in a separate email." if `joinUrl` is not ready yet; `meet_ready` sends it later, as today).
   - In-Person: the address from settings. No Meet text at all.
   - If the onboarding form is still pending (`Notice.onboardingFormPending`, set by Agent 3; default `false`): add the line "Please fill your Client Onboarding Form before your first session:" + link `/onboarding/<programme>?purchase=<id>`.
   - D10: **no refund or cancellation text** anywhere.
   - The deployment module can still pass its own `notices`; if it does not, use this renderer.
3. **Owner copies**: `confirmation`, `rescheduled` and `cancelled` also go to `policy.ownerEmail` (recipientKey `owner`). Reminders go to the client only. Read `ownerEmail` from `RUHMAYA_OWNER_EMAIL` in deployment wiring; if it is missing, send no owner copy (do not fail).
4. **Payment emails**: `queuePaymentNotice(data, purchase, attempt, kind)` as in plan §3.4.

   | kind | to | subject | body must include |
   |---|---|---|---|
   | `receipt_received` | client | We've received your payment receipt | offer, format, first session time IST, amount, reference, "Your session will be confirmed in the next 1–2 hours." + D7 working-hours line when uploaded outside Mon–Fri 12–5 pm IST |
   | `receipt_to_verify` | owner | Payment receipt to verify – RM-XXXXXX | client email, offer, format, amount, reference, link `<origin>/owner/bookings/<purchaseId>` |
   | `payment_rejected` | client | Action needed for your RUHMAYA booking | reason, link `<origin>/booking/pay/<purchaseId>`, "Your slot is held until HH:MM." (IST) |

   - Runs inside the caller's transaction (`data`), like `queueNotice`. Idempotent by mail id.
   - No receipt bytes, no UTR in any email.
5. **Never block:** an email failure never changes payment or booking state (keep the current pattern).

## Tests (`server/test/emails.test.ts`)
- two reminders are queued at 24 hours and 1 hour before each session
- a session confirmed 3 hours ahead gets only the 1 hour reminder; 30 minutes ahead gets none
- self discovery queues both reminders for each of the 4 sessions
- reschedule cancels old reminders and queues new ones; cancel removes queued reminders
- reminder policy rejects 0, duplicates, more than 3 values and non-integers
- online confirmation has the Meet link and no address; in-person has the address and no Meet text
- confirmation goes to the client and a copy to the owner; reminders go to the client only
- pending onboarding form adds the form link to confirmation and reminders
- receipt received email shows the working hours line only outside Mon–Fri 12–5 pm IST
- payment emails are queued once even when called twice
- no email text contains refund or cancellation policy words
- snapshot of every template's subject and plain text (one fixture each), so text changes show in review

## Done
- [ ] Tests above pass; full `npm test`; `npm run check`.
- [ ] PR section **"New text for client approval"** pastes every subject and body.
