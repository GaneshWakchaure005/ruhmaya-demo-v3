# Stage 1 backend agents: index

Full plan: `docs/no_ui_backend_plan.md`. Each agent reads that file first, then its own file.

| Wave | Agent | File | Work |
|---|---|---|---|
| 1 | 1 | `agent1.md` | Offers model (Online / In-Person), migration, session hours |
| 1 | 2 | `agent2.md` | Emails + two reminders + payment emails |
| 1 → 1b | 3 | `agent3.md` | Client Onboarding Form (A); form after payment (B, after Agent 1) |
| 1 | 6 | `agent6.md` | Client text as data + verbatim tests + robots/sitemap |
| 2 | 4 | `agent4.md` | Manual UPI: start, receipt upload, storage, hold |
| 3 | 5 | `agent5.md` | Owner review, business settings, receipt retention |
| 4 | 7 | `agent7.md` | Full-flow tests, production hardening, staging runbook |

Merge order: 1 → (2, 6, 3) → 4 → 5 → 7. Rebase on `main` before starting each wave.
Baseline before any agent: `npm test -w server` = 104 pass, 0 fail, 9 skipped.
