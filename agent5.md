# Agent 5 — Owner review, business settings, receipt retention

**Wave 3.** Starts after Agent 4 is merged.
**Branch:** `stage1/agent5-owner-review` · **Read first:** plan §3.2, §3.5, §3.6, D9, D11, stage plan §6.3 (`reviewReceipt`), §6.4, §6.6, §6.7, §7.1–7.3, §7.5.

## Goal
The owner can see the receipts waiting for review, open one safely, approve or reject it, and set the UPI details, QR image and in-person address. Approval confirms the booking through the existing path (Calendar → Meet → emails).

## Owns
- `server/src/booking/payments.ts`: `reviewReceipt`, `readReceipt`
- `server/src/booking/booking.ts`: `staffList()` filter and fields
- `server/src/booking/routes.ts`: staff routes
- New `server/src/ruhmaya/business-settings.ts` + its routes in `server/src/ruhmaya/app.ts`
- `server/src/booking/ruhmaya.ts`: wire `paymentSettings` and the email address source
- New tests in `server/test/owner-review.test.ts`, `server/test/business-settings.test.ts`

## Steps
1. **`reviewReceipt(staff, purchaseId, attemptId, decision, reason?)`**: access `staff:payment`.
   - Attempt must be `manual_upi` with a receipt. No receipt → `409`.
   - Same decision repeated → return the current result (no-op). Different decision after a review → `409 payment_already_reviewed`.
   - `reject` needs `reason` (1–300 chars) → else `422 review_reason_required`.
   - **approve** → `apply({ eventId: 'manual:' + attemptId + ':approved', status: 'successful', amountMinor, currency, … from the attempt }, true)`. `apply` already handles idempotency, late approval (slot gone → Needs resolution) and queues confirmation.
   - **reject** → `apply({ eventId: 'manual:' + attemptId + ':rejected', status: 'failed', … }, true)` + queue `payment_rejected`. The client can start a new attempt within `maxPaymentAttempts`.
   - Both: `attempt.review = { decision, by: actor id, at, reason? }`, clear `purchase.attention`, set the receipt's `deleteAfter = at + 180 days` (D9). All in one transaction with `apply`. If `apply` cannot share the transaction, review first, then `apply` with the deterministic `eventId`, so a retry finishes the job. Explain the choice in the PR.
2. **`readReceipt(staff, purchaseId, attemptId)`**: access `staff:payment` (or `staff:read`, whichever the existing staff detail uses for payments; check and reuse). Returns bytes + type.
   Route headers: `Content-Type` = stored type, `Content-Disposition: inline`, `X-Content-Type-Options: nosniff`, `Cache-Control: private, no-store`, `Content-Security-Policy: sandbox` (always; it is harmless for images). Clients have no route to read receipts back.
3. **Staff list** (`staffList`): add `status` filter: `to_verify` (attention set), `awaiting_payment`, `confirmed`, `needs_resolution`, `closed` (expired/cancelled), `all`. Sort `to_verify` by oldest upload first. Each row adds `reference`, `format`, `receiptUploadedAt`, `onboardingFormPending`. Detail view adds `receipt: { uploadedAt, contentType, size, sha256Short (first 12), utr?, duplicateOf?: purchaseId[] }` (same sha256 on another purchase) and `review`.
4. **Routes** (staff router):
   - `GET /api/booking/staff/purchases?status=…`
   - `GET /api/booking/staff/purchases/:id/attempts/:attemptId/receipt`
   - `POST /api/booking/staff/purchases/:id/attempts/:attemptId/review` body `strictObject({ decision: enum, reason?: string })`
5. **Business settings** (`business-settings.ts`, `Records` table `settings`, one row `business`):
   - Fields from plan §3.5. `upiId` matches `^[\w.\-]{2,}@[a-zA-Z]{2,}$`; `payeeName` 1–100; `inPersonAddress` 1–500 (multi-line allowed).
   - QR: `PUT …/qr` raw body PNG/JPEG (magic bytes, reuse `detectType` from Agent 4), ≤ 2 MiB; replaces the old one.
   - `GET /api/ruhmaya/payment-settings` (public): `{ available: boolean, upiId?, payeeName?, qrUrl?, inPersonAvailable: boolean }`.
   - `GET /api/ruhmaya/payment-settings/qr` (public): image, `Cache-Control: public, max-age=300`, `nosniff`.
   - `PUT /api/ruhmaya/staff/payment-settings` (staff, `service:edit`): `revision` must match the stored one, else `409 settings_changed` (two tabs cannot overwrite each other).
   - Wire `paymentSettings` into booking, and the address into the email renderer (Agent 2's `address` option).
   - **In-person guard:** creating a purchase for an `*-in-person` offer while `inPersonAddress` is empty → `409 in_person_unavailable` (D11).
6. **Retention sweep:** add to the existing booking worker loop: delete receipt `data` where `deleteAfter <= now` (keep metadata, mark `deletedAt`). Batch 50. Readers of a deleted receipt get `410 receipt_deleted`.

## Tests
`owner-review.test.ts`:
- approve confirms the booking and queues calendar and confirmation emails
- double approve confirms once
- reject then approve on the same attempt is rejected with payment_already_reviewed
- reject needs a reason
- reject queues the rejection email and the client can upload a new receipt and get approved
- approve after the slot was taken marks needs resolution
- clients and signed-out users cannot list, view or review receipts (403/401)
- receipt response has nosniff, no-store, inline and sandbox headers
- to_verify list shows oldest upload first with reference and format
- same receipt hash on two purchases is flagged as a duplicate
- receipt bytes are deleted 180 days after review and metadata stays
- self discovery approve confirms all 4 sessions

`business-settings.test.ts`:
- public settings say unavailable until UPI id, payee and QR are set
- bad UPI id is rejected; good one saved
- QR accepts PNG and JPEG and rejects a PDF and a 3 MB file
- stale revision is rejected with settings_changed
- non-staff cannot change settings
- in-person booking is refused until an address is set

## Done
- [ ] Tests above pass, including the Mongo-gated ones; `npm test`; `npm run check`.
- [ ] Stage plan §6.10 lines on reject/re-upload, double-click and 403 are covered and named in the PR.
