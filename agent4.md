# Agent 4 — Manual UPI payment: start, receipt upload, storage, hold

**Wave 2.** Starts after Agents 1, 2 and 3 are merged. Agent 5 builds the owner review on top of this.
**Branch:** `stage1/agent4-manual-upi` · **Read first:** plan §3.2, §3.3, §3.5, §3.6, §4 (both "small changes"), stage plan §6.2–6.7.

## Goal
A signed-in client with a held booking can see the UPI details, upload a receipt (image or PDF), and the slot stays held while the owner checks it. All state changes reuse `Payments` and `BookingStore`.

## Owns
- `server/src/booking/payments.ts`: `startManual`, `submitReceipt`
- New `server/src/booking/receipts.ts`: file checks + storage
- `server/src/booking/contracts.ts`: `PaymentAttempt` / `Purchase` optional fields (plan §3.2), `paymentSettings` dependency
- `server/src/booking/store.ts`: new collection + indexes
- `server/src/booking/routes.ts`: two client routes
- `server/src/booking/booking.ts`: `resultView()` payment `nextAction` values only
- New tests in `server/test/manual-payment.test.ts`

## Steps
1. **Dependency:** `BookingDependencies.paymentSettings?: () => Promise<{ upiId?: string; payeeName?: string; qrFileId?: string }>`. Agent 5 provides the real one. Tests use a fake.
2. **`startManual(principal, purchaseId)`**
   - Access `checkout`. Purchase must be open: not paid, not closed, `expiresAt > now`.
   - Same price/terms check as `checkout()` (extract the shared check into one private function; do not copy it).
   - Settings must have UPI ID, payee name and QR, else `503 payments_unavailable`.
   - If a pending manual attempt **without** a review already exists, return it (no new attempt). Otherwise create one, respecting `policy.maxPaymentAttempts` (`409 payment_retries_exhausted`).
   - Attempt: `method: 'manual_upi'`, `status: 'pending'`, `providerAttemptId: 'manual:' + attemptId`, `reference` (plan §3.2: `RM-` + 6 chars from `[A-Z2-9]`, derived from a hash of the purchase id, same for every attempt of the purchase).
   - Returns `{ attemptId, reference, amountMinor, currency, upiId, payeeName, qrUrl: '/api/ruhmaya/payment-settings/qr', upiLink, expiresAt }` where `upiLink = 'upi://pay?' + URLSearchParams({ pa, pn, am: '1200.00', cu: 'INR', tn: reference })`.
3. **`receipts.ts`**
   - `detectType(bytes)` by **magic bytes only**: JPEG `FF D8 FF`, PNG `89 50 4E 47 0D 0A 1A 0A`, WebP `RIFF....WEBP`, PDF `%PDF-`. Anything else → `422 receipt_type_not_allowed`. The declared `Content-Type` must also be one of the four, but it is never trusted alone.
   - Size: 1 byte … 5 MiB (`5 * 1024 * 1024`); above → `413 receipt_too_large`. The parser limit stops bigger bodies before they reach the code.
   - Collection `ruhmaya_booking_receipts` (via the store, so transactions work): `{ _id: fileId, purchaseId, attemptId, contentType, size, sha256, data: Binary, createdAt, deleteAfter?: number }`. Index `{ purchaseId: 1 }`, `{ sha256: 1 }`, `{ deleteAfter: 1 }`.
4. **`submitReceipt(principal, purchaseId, attemptId, bytes, declaredType, utr?)`**
   - Access `checkout`. Attempt must belong to the purchase, be `manual_upi`, `pending`, with no `review` → else `409 receipt_already_reviewed`.
   - UTR optional; if given, `^\d{12}$` else `422`.
   - In **one transaction**: store the file; if the attempt already had a receipt, delete the old file (re-upload replaces it); set `attempt.receipt`; set `purchase.attention = 'receipt_to_verify'`; **extend the hold:** `purchase.expiresAt = max(expiresAt, uploadedAt + reviewWindowMinutes*minute)` (`policy.reviewWindowMinutes`, default 1440, validate 60…10080); queue `receipt_received` (client) and `receipt_to_verify` (owner) with `email.queuePaymentNotice`.
   - The upload must arrive before `expiresAt`; after that → `409 checkout_closed` (the expiry sweep already released the slot).
   - Extending `expiresAt` is the only hold mechanism. The existing `runDue()` sweep then leaves the purchase alone. Do not add a second rule to the sweep.
5. **Routes** (`visitor` router):
   - `POST /api/booking/purchases/:id/manual-payment` → `startManual`.
   - `POST /api/booking/purchases/:id/attempts/:attemptId/receipt` → `express.raw({ type: ['image/jpeg','image/png','image/webp','application/pdf'], limit: '5mb' })`; UTR from header `X-UPI-UTR`. Map the parser's `entity.too.large` to `413 receipt_too_large`.
   - **Rate limit:** at most 10 uploads per purchase per hour (count receipts by `purchaseId` + `createdAt`, so it works across server instances) → `429 too_many_uploads`.
6. **`resultView()`**: `upload_receipt` (manual attempt pending, no receipt), `awaiting_verification` (receipt, no review). Keep the priority from plan §3.3. Add `payment: { method, reference, receiptUploadedAt? }` to the client view. Never send `sha256`, the file id or the UTR to the client.
7. **Logging:** log `purchaseId`, `attemptId`, size, type and result code only.

## Tests (`server/test/manual-payment.test.ts`)
- start returns UPI id, payee, amount, reference and upi link for the purchase owner
- start twice returns the same attempt
- start without UPI settings fails with payments_unavailable
- start on an expired hold fails with checkout_closed
- jpeg, png, webp and pdf receipts are accepted by magic bytes
- html renamed to png is rejected with 422 receipt_type_not_allowed
- a 6 MB body is rejected with 413 before anything is stored
- bad UTR is rejected; 12 digit UTR is stored; UTR never appears in the client view
- re-upload replaces the file and deletes the old one
- upload extends the hold so the expiry sweep keeps the slot
- without an upload the hold expires after 30 minutes and the slot is free again
- upload queues the client and owner emails once
- another client cannot start payment or upload to someone else's purchase (403)
- eleventh upload in one hour is rejected with 429
- nextAction is upload_receipt then awaiting_verification
- old gateway attempts without method still load and keep working
- Mongo: receipt and hold extension commit together or not at all (gated test)

## Done
- [ ] Tests above pass, including the Mongo-gated test; `npm test`; `npm run check`.
- [ ] `git grep -n "utr\|UTR" server/src` shows no logging of the value.
