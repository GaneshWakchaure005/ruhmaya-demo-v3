# Agent 1 — Offers model (Online / In-Person), migration, session hours

**Wave 1.** No dependencies. Agents 3B, 4, 5 and 7 build on this, so merge it first.
**Branch:** `stage1/agent1-offers` · **Read first:** `docs/no_ui_backend_plan.md` (all), stage plan §4.4, §6.9, D3, D13.

## Goal
Each bookable item is an **offer** = programme + format. Six offers with their own prices. Online offers get a Meet link; In-Person offers never do. Old data and old links keep working.

| offerId | name | programme | format | amountMinor | sessions × min | weeks | requiresIntake |
|---|---|---|---|---:|---|---|---|
| `clarity-online` | Clarity Session | clarity | online | 99_900 | 1 × 45 | – | true |
| `clarity-in-person` | Clarity Session | clarity | in_person | 120_000 | 1 × 45 | – | true |
| `self-discovery-online` | Ruhmaya Self Discovery Session | self-discovery | online | 399_900 | 4 × 45 | 4 | true |
| `self-discovery-in-person` | Ruhmaya Self Discovery Session | self-discovery | in_person | 399_900 | 4 × 45 | 4 | true |
| `progress-online` | Ruhmaya Progress Session | progress | online | 119_900 | 1 × 45 | – | true (satisfied by any form on file, D3) |
| `progress-in-person` | Ruhmaya Progress Session | progress | in_person | 140_000 | 1 × 45 | – | true (same) |

Names are copied exactly from the offering image (stage plan §4.2). Check them there before you commit. `priceBasis`: `session` for Clarity/Progress, `programme` for Self Discovery. All six: `schedulingEligible: true`, `pendingTerms: []`.

## Owns
- `server/src/ruhmaya/catalogue.ts`
- `server/src/booking/ruhmaya.ts`: only the `online` / catalogue mapping
- `server/test/fixtures/ruhmaya-deployment.mjs`, `.env.example`: schedule/policy example only
- New tests in `server/test/catalogue-offers.test.ts`

**Shared touch points (small, rename only):** `server/src/ruhmaya/submissions.ts` and `intake-form.ts` import `programmeId` instead of `serviceId`. No behaviour change there; Agent 3 owns their logic.

## Steps
1. **Types** in `catalogue.ts`:
   - `export const programmeId = z.enum(['clarity','self-discovery','progress'])`
   - `export const offerId = z.enum([...six ids])`
   - `Service` gains `programme`, `format: 'online' | 'in_person'`.
   - `export function offerOf(id: string): OfferId | undefined`: accepts the six ids and the 3 legacy ids (legacy → `-online`).
2. **Seed** (`initialize()`): insert the six rows with `insert` (does nothing if the row exists, so it is idempotent).
3. **Migration** (inside `initialize()`, idempotent): if a legacy row (`clarity`, `self-discovery`, `progress`) has `updatedBy` set, the owner edited it, so copy its `amountMinor`/`description` to the matching `-online` row **only if** that row has no `updatedBy`. Never delete legacy rows (old purchases point at them in history). Running it twice must not change anything.
4. **Reads:** `list()` returns the six offers in table order. `get()` / `quote()` accept legacy ids through `offerOf` and return the `-online` offer. `edit()` accepts only the six new ids (`422` on legacy).
5. **Booking integration** (`booking/ruhmaya.ts`):
   - `online` comes from `service.format === 'online'`. Remove the `online(serviceId)` option from `RuhmayaBookingOptions`, and update the fixture and tests that pass it.
   - `catalogue(id)` resolves through `offerOf`, so `/book/clarity` (old link) still quotes `clarity-online`.
   - Self Discovery: programme of 4 sessions, 7 days apart (reuse the existing programme path in `booking.ts`; check how `sessionCount`/`programmeWeeks` drive it today and only change the data).
6. **Session hours (config, no code):** put the Mon–Fri 12:00–17:00 IST, `stepMinutes: 60` schedule from stage plan §6.9 into the deployment fixture and `.env.example` comments, plus `unpaidMinutes: 30`. Add one test that the slot list for a Monday is exactly 12:00, 13:00, 14:00, 15:00, 16:00 IST and Saturday/Sunday are empty.
7. **Purchase snapshot:** `Purchase.service` keeps the offer snapshot (id, name, format via `online`). Do not add new required fields to stored purchases.

## Tests (`server/test/catalogue-offers.test.ts`)
- six offers listed with exact names, formats and prices from the image
- seeding twice keeps one row per offer and keeps owner edits
- migration copies an owner-edited legacy price to the online offer once and never overwrites an edited offer
- legacy id `clarity` quotes as `clarity-online`; editing a legacy id is rejected
- online offer books with a Meet request; in-person offer books with no conference (use the fake calendar and check the input `online` flag)
- self discovery holds 4 weekly sessions of 45 minutes for one price
- owner price edit on `progress-in-person` changes the next quote and leaves others unchanged
- staff without `service:edit` cannot change a price (403)
- slot list is Mon–Fri 12:00–16:00 IST, five per day, none on weekends
- an online booking hides the same slot from the in-person offer (one owner, shared hours)
- old purchase stored with service id `clarity` still loads in the client and staff views

## Done
- [ ] All tests above pass; full `npm test` passes; `npm run check` passes.
- [ ] Mongo-gated tests pass (the catalogue is stored in Mongo).
- [ ] PR lists the six names and prices for the owner to confirm against the image.
