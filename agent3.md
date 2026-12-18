# Agent 3 — Client Onboarding Form + booking order (form after payment)

**Part A: wave 1. Part B: after Agent 1 merges** (rebase, then continue). One PR for both parts.
**Branch:** `stage1/agent3-onboarding` · **Read first:** plan §3.1, §3.3, §5.3, stage plan §5 (all), §6.1, D2, D3, D5.

## Goal
- Part A: the form is called **"Client Onboarding Form"**, version `v3`, and Q4 accepts real phone numbers and emails.
- Part B: a booking no longer needs the form first. The form is attached after payment, never blocks review or confirmation, and is asked only once per client.

## Owns
- `server/src/ruhmaya/intake-form.ts`, `server/src/ruhmaya/submissions.ts`
- `server/src/booking/booking.ts`: `create()`, new `attachIntake()`, `resultView()` (`nextAction`, `onboardingFormPending`)
- `server/src/booking/routes.ts`: the new `/intake` route only
- `server/src/booking/ruhmaya.ts`: the `acceptedIntake` adapter only
- New tests in `server/test/onboarding.test.ts`

## Part A — form
1. `title: 'Client Onboarding Form'`, `version: 'v3'`. **Change nothing else in the text.** Compare every label, option and help line with the form text in the stage plan §5.2 / Appendix A, character for character, and fix only real differences (list them in the PR).
2. Q4 `contact`: add a server check (keep the label exactly "4. Contact Number / Email"). Valid if either:
   - email: one `@`, a domain with a dot, ≤ 254 chars; or
   - phone: remove spaces, dashes and brackets, then match `^(?:\+?91|0)?[6-9]\d{9}$` (Indian mobile) or `^\+\d{8,15}$` (international).

   Error: field `contact`, code `invalid_contact`, message **"Please enter a valid mobile number or email."** Store the value as typed (trimmed); never log it.
3. Old `v1`/`v2` submissions still load and show in the staff view (test it).
4. "Select up to three" (Q7, Q9, Q10): confirm the server rejects 4; ratings outside 1–10 rejected; Q12 optional. Most of this exists; add tests where missing.
5. Consent (D5): keep the one required acknowledgement as it is today.

## Part B — booking order (after Agent 1)
1. `create()`: `intakeId` is optional. If given, check it with `acceptedIntake()` as today. Without it, the purchase is created normally.
2. `acceptedIntake` adapter: compare by **programme** (`offer.programme`), and accept **any** accepted form of the same client (one form per client is enough). Keep the receipt-token check for unclaimed submissions.
3. New `attachIntake(principal, purchaseId, intakeId, receiptToken)`:
   - access `checkout` on the purchase (owner of the purchase only);
   - `acceptedIntake()` must pass, else `422 accepted_intake_required`;
   - runs in a transaction; same intake again = no-op; a different intake when one is already attached = `409 intake_already_attached`;
   - works in any purchase state except cancelled.
4. Route `POST /api/booking/purchases/:id/intake`, body `strictObject({ intakeId, receiptToken })` (64 hex).
5. `resultView()`: add `onboardingFormPending: boolean` (offer requires it, nothing attached, and no accepted form on file for the client) and `nextAction = 'fill_onboarding_form'` only when nothing payment-related is pending (priority in plan §3.3).
6. Pass `onboardingFormPending` into the email `Notice` (field added by Agent 2; if Agent 2 has not merged yet, add the optional field yourself in `contracts.ts`; the rebase is trivial).

## Tests (`server/test/onboarding.test.ts`)
- form title is Client Onboarding Form and version is v3
- contact accepts 9185140062, +91 91851 40062, 091851-40062, +447911123456 and name@example.com
- contact rejects 12345678, 98765, abc, 5123456789 with "Please enter a valid mobile number or email."
- more than three choices on Q7, Q9 or Q10 is rejected with a field error
- v2 submissions still load in the staff view
- booking is created without a form
- attach form after booking; same form twice is a no-op; a second different form is rejected
- another client cannot attach a form to someone else's purchase (403)
- client with a form on file is not asked again for any programme
- progress booking without any form on file shows onboardingFormPending
- owner can confirm a booking whose form is still pending

## Done
- [ ] Tests above pass; existing intake tests updated, not deleted; `npm test`; `npm run check`.
- [ ] PR lists any form text you corrected (before → after), plus the new error message for client approval.
