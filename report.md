# Stage 1 backend agents: review report

Date: 2026-12-16 · Reviewed against `agents.md`, `agent1.md` … `agent7.md`, `docs/no_ui_backend_plan.md`

## Update 2026-12-16: fixes applied

**Verdict now:** the code is ready for production. 0 test failures in memory mode and on real MongoDB, and the type check and production build pass. Before the go-live run, someone still has to commit the work, write the PR notes and get the client's answers (see "Still open" below).

| Run | Pass | Fail | Skipped |
|---|---:|---:|---:|
| `npm run check` | ✅ | | |
| `npm test -w server` (memory) | 202 | **0** | 19 (MongoDB-only) |
| Server on MongoDB 7 replica set (`--ulimit nofile=64000:64000`) | 220 | **0** | 1 (needs `RUHMAYA_TEST_MONGOD`, unchanged from before) |
| `npm test -w client` | 35 | 0 | 1 todo (client question) |
| `npm run build` | ✅ | | |

What changed:
1. **Agent 1 merged into the main tree.** The changes from `../ruhmaya-agent1` were merged in with a 3-way merge (the base is `HEAD`). There were 6 conflicts, all resolved:
   - `booking/ruhmaya.ts`: keeps agent 3's rule that one accepted form per client is enough, and takes agent 1's `service.format === 'online'`. Agent 3's id-suffix workaround now uses `programmeOf()`.
   - `ruhmaya/app.ts`, `intake-form.ts`: both import sets are combined, and the form is named by `ProgrammeId`.
   - `submissions.ts`: changed `serviceId.options` to `programmeId.options`.
   - `test/booking.test.ts`: kept the shared `fixtures/booking.ts` (agent 1 had pulled out the same `memoryStore` into its own file); `catalogue-offers.test.ts` and `google-calendar.test.ts` now import from it.
   - `fixtures/ruhmaya-deployment.mjs`: uses agent 1's approved `bookingPolicy`, with notices kept off in the smoke fixture.
   - `test/ruhmaya.test.ts`: uses the new service name in the calendar assertion.
2. **Removed agent 5's id-suffix workaround** (`booking.ts:161`). In-person is now detected with `!service.online` and is only checked when settings are wired in.
3. **Agent 1's offer tests updated for agent 5/7 rules:** the fixture now sets an in-person address, sets `RUHMAYA_ORIGIN`, and sends an `Origin` header. The MongoDB-gated versions run in production mode, so they need these.
4. **Bug found and fixed: every homepage price link was broken.** `HomePage.tsx` linked to `/book/clarity?format=online`, but after agent 1 the services are `clarity-online` and so on, so every booking link would show "service could not be found". The homepage now reads all of its text and offer ids from `content/` (one source, checked by the verbatim test). Server-rendered HTML before and after is identical except for the 7 corrected `href`s.
5. **Docs:** the MongoDB test command in `docs/no_ui_backend_plan.md` now has `--ulimit nofile=64000:64000`. Without it, MongoDB runs out of open files and crashes part-way through the run.

Still open (cannot be done in code):
- **Commit and review.** Everything is still uncommitted on `main`, together with the UI work. Split it into reviewable branches and PRs, and write the missing PR notes (offer prices, form-text corrections, conflicting client text, and the route → access → test table).
- **Client answers:** the Reflection Room text (`test.todo`), and approval of the email text in `docs/stage1-agent2-email-copy.md`.
- **Staging ₹1 UPI test** from `docs/stage1_runbook.md`, run on real infrastructure.
- `../ruhmaya-agent1` was left untouched. Remove that worktree and branch once you're satisfied with the merge.

## Verdict (original review)

Agents 2, 3, 4 and 5 did their work, and their tests pass, including the MongoDB tests. Agent 6 is done, with one open question for the client. **Agent 1 is not merged into the main tree, and the work is not finished.** Agent 7 wrote its flow tests against Agent 1's offer ids, so **5 of its tests fail on `main`**. Stage 1 is not ready to ship until Agent 1 is merged.

## Test results (measured, not copied from agent notes)

| Run | Tests | Pass | Fail | Skipped |
|---|---:|---:|---:|---:|
| Baseline before agents (`agents.md`) | 113 | 104 | 0 | 9 |
| `npm test -w server` now, in memory | 205 | 186 | **5** | 14 |
| Server tests with MongoDB 7 replica set (`test/*.test.ts`) | 187 | 181 | **5** | 1 |
| `npm test -w client` | 36 | 35 | 0 | 0 (1 todo) |
| `npm run check` (tsc server + client, storage imports) | — | ✅ | — | — |

The same 5 tests fail in both server runs. All 5 are in `server/test/stage1-flow.test.ts`:

| Test | Error |
|---|---|
| clarity online goes end to end from booking to reminders | `400` on `GET /api/public/services/clarity-online`: only `clarity\|self-discovery\|progress` is accepted |
| clarity in person has an address and no meet link | `409 service_unavailable` |
| self discovery confirms four sessions for one payment | `409 service_unavailable` |
| payments and in-person stay off until settings are complete | expected `in_person_unavailable`, got `service_unavailable` |
| business hours are weekdays in IST and both formats share booked slots | `409 service_unavailable` |

Root cause: the six offer ids (`clarity-online`, `clarity-in-person`, …) and the business-hours schedule belong to Agent 1, and that work is not in the main tree.

MongoDB note: with Docker's default open-file limit, the `mongo:7` container crashed during the run (WiredTiger `Too many open files`, then a fatal assertion). This crash made 6 more tests fail, but the app code was not the cause. After a re-run with `--ulimit nofile=64000:64000`, all Mongo-gated tests passed. The only test still skipped is Google linking, which needs a separate env var.

## Per-agent scorecard

| Agent | Scope | Status | Spec tests present | Notes |
|---|---|---|---|---|
| 1 | Offers (online/in-person), migration, session hours | ❌ **Not merged** | 11 tests exist, only in the worktree | See below |
| 2 | Emails and reminders | ✅ Complete | 10/10, plus 7 extra | Text for client approval is in `docs/stage1-agent2-email-copy.md` |
| 3 | Client Onboarding Form v3, form after payment | ✅ Complete | 11/11 items, merged into 4 tests | Contains a temporary workaround until Agent 1 lands |
| 4 | Manual UPI payment and receipt upload | ✅ Complete | 16/16, plus 5 extra (incl. Mongo transaction) | Mongo tests pass |
| 5 | Owner review, business settings, receipt retention | ✅ Complete | 18/18, plus extras (incl. Mongo double-approve) | Contains a temporary workaround until Agent 1 lands |
| 6 | Client text as data, verbatim tests, robots/sitemap | ✅ Complete (1 todo) | 7/7 | The content files are not used by the UI yet (see below) |
| 7 | Full-flow tests, production hardening, runbook | ⚠️ Partial | Tests written, 5 of them fail | Started before its dependency (Agent 1) was merged |

### Agent 1: offers model (blocking)
- The work is in a separate worktree, `../ruhmaya-agent1` on branch `stage1/agent1-offers`. Nothing is committed: the branch is still at `e486da8`. Files there were edited at 09:28 today, so the agent may still be running.
- In that worktree, `catalogue-offers.test.ts` gives 11 pass and 5 skipped (Mongo). The Mongo part of the spec's "Done" list has not been checked.
- The branch was cut from old `main`, so it does not include the work of Agents 2–7. **It changes 9 of the same files** as the main tree: `.env.example`, `booking/ruhmaya.ts`, `ruhmaya/app.ts`, `intake-form.ts`, `submissions.ts`, `booking.test.ts`, `google-calendar.test.ts`, `ruhmaya.test.ts` and `fixtures/ruhmaya-deployment.mjs`. Merge conflicts are expected.
- It adds `server/test/fixtures/memory-store.ts`, but the main tree already has `memoryStore` in `server/test/fixtures/booking.ts`. Keep only one.
- On `main`, `catalogue.ts` still has only the 3 old ids, and the `online(serviceId)` option is still in place. The spec says to remove that option.

### Agent 2: emails ✅
- All required behaviour is tested: reminders at 24 h and 1 h, past reminders skipped, the owner gets a copy of the confirmation but not the reminders, the in-person email has the address and no Meet text, and payment emails are idempotent. There is also a snapshot test of every email template.
- It added useful extra tests: no refund or cancellation wording in any email, a rendering failure does not roll back the payment, and a missing owner email skips the owner copy.

### Agent 3: onboarding ✅
- Form title and `v3` are in place. `invalid_contact` returns the exact message from the spec. `attachIntake` and `POST /purchases/:id/intake` exist, along with `onboardingFormPending` and `nextAction = fill_onboarding_form`. Old v1/v2 submissions still load.
- Weak spot: the 11 spec items are packed into 4 large tests. When one fails, it is hard to tell which requirement broke.
- Temporary workaround: `booking/ruhmaya.ts:81` gets the programme with `serviceId.replace(/-(?:online|in-person)$/, '')`. Once Agent 1 lands, it should read `offer.programme`.

### Agent 4: manual UPI payment ✅
- It checks receipt files by their magic bytes, rejects bodies over 6 MB with `413` before storing anything, and keeps UTR and private fields out of the client view. It also deletes the old file on re-upload, extends the hold on upload, limits uploads to 10 per hour (`429`), and returns `403` for another client's purchase.
- It also covers more than the spec asked: a Mongo transaction for receipt plus hold, competing claims on old purchases, and a check that uploads cannot shorten an existing hold.

### Agent 5: owner review and settings ✅
- Double-approve confirms only once, also on MongoDB. Reject → re-upload → approve works. A late approval goes to `needs_resolution`. Receipt responses send `nosniff`, `no-store`, `inline` and `sandbox` headers. Duplicate receipt hashes are flagged. Receipt bytes are deleted after 180 days and the metadata stays. Settings use revision checks.
- Temporary workaround: `booking/booking.ts:161` decides "in-person" with `service.id.endsWith('-in-person')`. Once Agent 1 lands, it should use the offer's `format`.

### Agent 6: content ✅
- There are 11 content files plus an index, and the tests compare each one character for character with Appendix A. `robots.txt` and `sitemap.xml` match the spec.
- Open todo: in Appendix A.9 (Reflection Room), heading casing, stage numbering and prompt-label punctuation do not match. This is a question for the client and has not been sent yet.
- **The UI does not use the content files yet.** `HomePage.tsx` hard-codes the same hero text ("Welcome to Ruhmaya – Come Back to Yours", "There is more to you than the roles you…", and 3 more paragraphs). So the text now lives in two places, which goes against the goal "every sentence lives once". The Agent 6 spec said not to build pages, so this is follow-up work for the UI.

### Agent 7: flow tests, hardening, runbook ⚠️
- Done: production startup stops if `RUHMAYA_ORIGIN` or `MONGODB_URI` is missing, or if booking notices are on with no mail provider (4 deployment tests). A missing `RUHMAYA_OWNER_EMAIL` logs a warning. Index creation is checked to be idempotent. Both Mongo flow tests pass (concurrent approve; clarity online with both reminders). `docs/stage1_runbook.md` has sections for config, schedule, owner setup, a ₹1 UPI test, rollback and items pending from the client.
- Problem: 5 flow tests depend on Agent 1. The wave plan said to start after Agent 1 was merged; this agent started earlier.
- Missing: the table of route → access action → test name. It was meant for the PR, and there is no PR.

## Process problems

1. **Nothing is committed.** All the work of Agents 2–7 sits uncommitted on `main`, mixed with unrelated UI work (`HomePage.tsx`, `home.css`, `NeuralCosmos.tsx`, `NeuralWaves.tsx`, `App.tsx`, assets) and the staged deletion of the old `agent*_ui.md` / `issue*.md` files. The specs asked for one branch and one PR per agent. As things stand, no single agent's work can be reviewed or reverted on its own.
2. **The wave order was not followed.** Agent 1 was meant to merge first. Instead, Agents 3B, 5 and 7 worked around it, which caused the workarounds above and the 5 failing tests.
3. **The PR notes were never written**, because there are no PRs:
   - Agent 1: the six offer names and prices, for the owner to check against the image
   - Agent 3: the form-text corrections (before → after), plus the new error message for client approval
   - Agent 6: the places where the Appendix sources disagree
   - Agent 7: the route → action → test table, plus the MongoDB run result

## Improvements needed (in priority order)

1. **Finish Agent 1 and merge it.** Rebase it onto the current work, resolve the 9 overlapping files, and keep one memory-store fixture. Then run `npm test -w server` again. The 5 `stage1-flow` failures should go away; if any stays, it is a real bug.
2. **Remove the temporary workarounds once Agent 1 is in:** use `offer.programme` in `booking/ruhmaya.ts:81` and the offer `format` in `booking/booking.ts:161`, and remove the `online()` option everywhere.
3. **Split the work into commits and PRs, one per agent**, as the specs asked. Keep the unrelated UI work in its own commit or PR. Write the missing PR notes listed above.
4. **Raise the open-file limit for the test MongoDB.** Add `--ulimit nofile=64000:64000` to the docker command in `docs/no_ui_backend_plan.md` §5.4 and in the runbook. Without it, the full Mongo test run crashes the database part-way through.
5. **Make `HomePage.tsx` (and later pages) import text from `client/src/modules/ruhmaya/content/`** instead of hard-coding it. This keeps the verbatim tests meaningful.
6. **Send the A.9 Reflection Room question to the client**, then remove the `test.todo` in `client/test/content.test.mjs`.
7. Nice to have: split `onboarding.test.ts` into one test per spec item, so failures point to the requirement that broke.
8. Small, older issue: test databases `ruhmaya_agent1_test_*` (`ruhmaya.test.ts:673,715`) and `ruhmaya_deployment_verify_*` are never dropped after the Mongo tests.
