# RUHMAYA Stage 1: No-UI Backend Plan

This is the work we can finish **before the UI theme is chosen**. Nothing here depends on colours, fonts or layout. When the UI work starts, it only has to call these APIs and read these content files.

Source of truth for *what* to build: `docs/production_stage_1_feature_plan.md` (the "stage plan"). This file says *how we split it*, and the rules every agent follows. Each agent has its own file: `agent1.md` … `agent7.md` in the repo root.

---

## 1. What is in and out

**In (this plan):**
- Offers model: six offers (programme × Online / In-Person), prices, migration (stage plan §4.4).
- Booking order: slot → pay → form. The form no longer blocks booking (§6.1).
- Manual UPI payment: start, receipt upload, hold extension, owner review (§6.3–6.7).
- Business settings: UPI ID, payee name, QR image, in-person address (§7.3, D11).
- Emails: payment emails, owner copies, two reminders (24 h + 1 h) (§6.8).
- Client Onboarding Form: rename, `v3`, contact number check (§5).
- Client text as data files + tests that compare them to Appendix A (§4, Appendix A).
- `robots.txt`, `sitemap.xml` (§8).
- End-to-end test of the full flow, production checks, staging runbook (§9).

**Out (UI work, later):** every page, component, CSS, theme, header/footer, booking and payment screens, Owner Area screens. Agents must **not** edit `*.css`, `HomePage.tsx`, `App.tsx`, `NeuralCosmos.tsx`, `NeuralWaves.tsx` or anything under `client/src/modules/ruhmaya/assets/`. That work-in-progress belongs to the UI phase.

---

## 2. Agents and order

| Agent | Work | Size | Starts after | Main files |
|---|---|---|---|---|
| 1 | Offers model + migration + schedule | M | — | `server/src/ruhmaya/catalogue.ts`, `server/src/booking/ruhmaya.ts` |
| 2 | Emails + reminders (incl. payment emails) | M | — | `server/src/booking/email.ts`, new `server/src/booking/ruhmaya-notices.ts` |
| 3 | Client Onboarding Form (part A) + booking order, form after payment (part B) | S | A: —, B: 1 merged | `server/src/ruhmaya/intake-form.ts`, `submissions.ts`, `booking.ts` (create / attachIntake) |
| 4 | Manual UPI: start + receipt upload + storage + hold | L | 1, 2, 3 merged | `server/src/booking/payments.ts`, new `receipts.ts`, `routes.ts` |
| 5 | Owner review + business settings + retention | M | 4 merged | `payments.ts` (review), new `server/src/ruhmaya/business-settings.ts`, `routes.ts` |
| 6 | Client text files + verbatim tests + robots/sitemap | M | — | new `client/src/modules/ruhmaya/content/*.ts`, `client/public/` |
| 7 | Full-flow test, production hardening, staging runbook | M | 1–6 merged | `server/test/stage1-flow.test.ts`, `docs/stage1_runbook.md` |

**Waves:**
- **Wave 1 (parallel):** Agents 1, 2, 6, and Agent 3 part A. They own different files.
- **Wave 1b:** Agent 3 part B, after Agent 1 merges (intake forms move from old service ids to programme ids). Agent 3 opens one PR with both parts.
- **Wave 2:** Agent 4.
- **Wave 3:** Agent 5.
- **Wave 4:** Agent 7.

If two agents must touch the same file (`contracts.ts`, `routes.ts`, `booking.ts`), the one in the earlier wave merges first. The later agent rebases before starting.

---

## 3. Shared contracts (agree on these; do not rename)

These names cross agent boundaries. Changing one means updating every agent file.

### 3.1 Offers (Agent 1)
```ts
type Programme = 'clarity' | 'self-discovery' | 'progress';
type Format = 'online' | 'in_person';
type OfferId = `${Programme}-${'online' | 'in-person'}`; // 6 values, see stage plan §4.4
// Service (catalogue view) gains: programme: Programme; format: Format
```
- Booking `Service.online` = `format === 'online'`.
- Legacy ids `clarity`, `self-discovery`, `progress` (old purchases, old links) map to the `-online` offer when read. Never write a legacy id again.
- `programmeId = z.enum(['clarity', 'self-discovery', 'progress'])` is exported from `catalogue.ts`. **Intake forms and submissions are keyed by programme, not offer.** The old service ids are exactly the programme ids, so stored submissions stay valid without a migration.
- One Client Onboarding Form per client is enough: a client with any accepted form on file is not asked again (stage plan §6.1 step 6, D3).

### 3.2 Payment attempt (Agents 4, 5)
`PaymentAttempt` gains (all optional, so old records still parse):
```ts
method?: 'gateway' | 'manual_upi';        // missing = 'gateway'
reference?: string;                        // 'RM-' + 6 chars [A-Z2-9], from purchase id, stable
receipt?: { fileId: string; uploadedAt: number; contentType: 'image/jpeg' | 'image/png' | 'image/webp' | 'application/pdf';
            size: number; sha256: string; utr?: string };
review?: { decision: 'approve' | 'reject'; by: string; at: number; reason?: string };
```
Purchase gains `attention?: 'receipt_to_verify'` (set on upload, cleared on review).

### 3.3 Booking `nextAction` values (Agents 3, 4)
Existing values stay. New values: `fill_onboarding_form`, `upload_receipt`, `awaiting_verification`.
Priority when several are true: `awaiting_verification` > `upload_receipt` > `fill_onboarding_form`. The form is shown as a separate flag `onboardingFormPending: boolean` in the result view, so the UI can show both.

### 3.4 Email kinds (Agent 2 builds, Agents 4 and 5 call)
```ts
type NoticeKind = 'confirmation' | 'rescheduled' | 'cancelled' | 'reminder' | 'meet_ready'   // existing
  | 'receipt_received' | 'receipt_to_verify' | 'payment_rejected';                          // new
// Email gains:
queuePaymentNotice(data: BookingData, purchase: Purchase, attempt: PaymentAttempt,
                   kind: 'receipt_received' | 'receipt_to_verify' | 'payment_rejected'): Promise<void>;
```
Mail id = `hash(['payment', attempt._id, kind, recipientKey])`. Calling twice does nothing new.

### 3.5 Business settings (Agent 5; Agent 4 reads)
```ts
type BusinessSettings = { upiId?: string; payeeName?: string; qrFileId?: string; inPersonAddress?: string; revision: number };
// Reader used by payments and emails:
businessSettings(): Promise<BusinessSettings>;
```
Until Agent 5 merges, Agent 4 reads it through a dependency (`deps.paymentSettings()`) and tests use a fake.

### 3.6 Error codes (new)
`payments_unavailable` (503, no UPI details or QR yet), `receipt_too_large` (413), `receipt_type_not_allowed` (422), `receipt_already_reviewed` (409), `payment_already_reviewed` (409), `review_reason_required` (422), `in_person_unavailable` (409, no address set), `invalid_contact` (field error on Q4).

---

## 4. Decisions used here (defaults from the stage plan; change only if the client says so)

| # | Used as |
|---|---|
| D3 | Progress needs the form only if the client has none on file. |
| D6 | UTR optional. If given: exactly 12 digits. |
| D7 | Client receipt email says "confirmed in the next 1–2 hours"; outside Mon–Fri 12–5 pm IST it adds "Our working hours are Monday to Friday, 12 pm to 5 pm." |
| D8 | Unpaid hold 30 minutes (`policy.unpaidMinutes = 30`). |
| D9 | Receipt bytes deleted 180 days after review; metadata kept. |
| D10 | No refund / cancellation text in any email until the client supplies it. |
| D11 | Owner email `ruhmaya.life@gmail.com`. In-person offers return `in_person_unavailable` until the owner sets the address. |
| D13 | 45 minutes for every session. |
| D15 | Reminders at 1440 and 60 minutes before. |

**Two small changes from the stage plan, on purpose (simpler, no new dependency):**
1. **Receipt upload is a raw file body, not multipart.** `POST …/receipt` with `Content-Type: image/jpeg|image/png|image/webp|application/pdf`, body = file bytes, `express.raw({ limit: '5mb' })`, optional header `X-UPI-UTR`. No `multer`. The UTR is in a header, not the URL, so it never lands in access logs.
2. **No `PAYMENT_MODE` env var.** Manual UPI is the Stage 1 method. The existing gateway `checkout()` stays untouched and only works if a gateway is configured. `startManual` returns `503 payments_unavailable` until UPI ID, payee name and QR are set.

---

## 5. Rules for every agent

### 5.1 Before you code
1. `git pull` on `main`, then `git checkout -b stage1/agentN-<short-name>`.
2. Run `npm run check` and `npm test`. Write down the numbers. Baseline today: server **104 pass, 0 fail, 9 skipped**.
3. Read your stage-plan sections (listed in your agent file) **and** the code you will change. Trace the existing path end to end before editing.

### 5.2 How to build
- **Reuse what exists.** All payment status changes go through `Payments.apply()`. All emails go through `Email` (delivery tracking already exists). All records go through `BookingStore` / `Records`. Access goes through `requireAccess`.
- **No new npm dependencies.** Node `crypto`, `zod`, `express` and `mongodb` are enough.
- **Keep old data working.** Every new field is optional. Old purchases, attempts and intake submissions must still load. Add a test for that.
- **Every write that can race runs in `store.transaction`.** Double-clicks and retries must give one result.
- **Never log** receipt bytes, UTR, form answers, phone numbers or emails. Log ids and codes only.
- **Validate at the edge.** Every new route parses its input with `zod` (`strictObject`) and checks access before it reads data.
- **Simple English** in every error message and email. No jargon.

### 5.3 Client text rule (applies to Agents 2, 3, 6)
- Text from the client (Appendix A of the stage plan, the form, the offering image) is copied **character for character**: curly apostrophes `’`, en dash `–`, em dash `—`, `₹`, `/-`, capitals, line breaks.
- The **only** approved change: "RUHMAYA.COM" → "RUHMAYA.LIFE" (D14).
- Text we write (errors, email bodies, status lines) is simple English and listed in the PR description under **"New text for client approval"**, so the owner can approve it.
- Do not run a formatter that rewrites quotes or dashes over content files.

### 5.4 Tests (required, not optional)
- Every acceptance line in your agent file has a test with the same words in its name.
- Use the existing in-memory store and fake calendar from `server/test/booking.test.ts`. Use a fixed clock (`now: () => …`). No real network, no `setTimeout` waits.
- Test the unhappy paths: wrong user (403), wrong state (409), bad input (422), repeat call (no double effect), old record shape.
- Mongo-gated tests (`RUHMAYA_BOOKING_TEST_MONGO`) must also pass if you touched the store. Run them with a local replica set:
  `docker run -d --name rm-mongo --ulimit nofile=64000:64000 -p 27017:27017 mongo:7 --replSet rs0 && docker exec rm-mongo mongosh --eval 'rs.initiate()'`
  then `RUHMAYA_BOOKING_TEST_MONGO=mongodb://localhost:27017/?replicaSet=rs0&directConnection=true npm test -w server`.

### 5.5 Done means
- [ ] `npm run check` passes.
- [ ] `npm test` passes: same skipped count or fewer, zero failures, more passing tests than the baseline.
- [ ] Mongo-gated tests pass if the store or indexes changed.
- [ ] Every acceptance line in the agent file is ticked, with its test name.
- [ ] No edits outside "Owns" in the agent file (except the listed shared touch points).
- [ ] PR description: what changed, test names, "New text for client approval", any risk or follow-up.
- [ ] One PR per agent. Commit messages: `feat(stage1): …`.

---

## 6. After this plan (UI phase hand-off)

When all seven are merged, the UI phase has:
- `GET /api/ruhmaya/services`: six offers with prices.
- The booking API with `nextAction` and `onboardingFormPending` to drive every screen.
- `POST /manual-payment`, `POST /receipt`, `POST /intake` for the client flow.
- Staff APIs for the To-verify queue, the receipt viewer, approve/reject and settings.
- `client/src/modules/ruhmaya/content/*.ts`: every client sentence, already tested.

The UI agents then only build screens and the theme. They do not need to touch business rules.
