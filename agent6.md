# Agent 6 — Client text as data + verbatim tests + robots/sitemap

**Wave 1.** No dependencies. The UI phase will read these files; it must not retype client text.
**Branch:** `stage1/agent6-content` · **Read first:** plan §5.3 (client text rule), stage plan §4.1–4.2, §8 (SEO), Appendix A (all), D10, D14, D16, D17.

## Goal
Every sentence the client gave us lives **once**, in typed content files. A test proves each file matches Appendix A of the stage plan, character for character. No page or component is built here.

## Owns
- New `client/src/modules/ruhmaya/content/` (one file per page/section)
- New `client/test/content.test.mjs`
- New `client/public/robots.txt`, `client/public/sitemap.xml`
- **Do not edit** `HomePage.tsx`, `App.tsx`, CSS, or the UI work in progress. The UI phase switches them to these files later.

## Steps
1. **Files** (one per Appendix A section):

   | File | Appendix |
   |---|---|
   | `home.ts` | A.1 Hero, A.2 Welcome, top bar (D17) |
   | `about.ts` | A.3 About Me ("My Story") |
   | `our-story.ts` | A.4 Our Story |
   | `why-ruhmaya.ts` | A.5 Why RUHMAYA |
   | `philosophy.ts` | A.6 The Ruhmaya Philosophy |
   | `how-we-work.ts` | A.7 How we work |
   | `faq.ts` | A.8 FAQs |
   | `reflection-room.ts` | A.9: re-export `client/src/modules/aladin/reflection-copy.ts`, do not copy it |
   | `footer.ts` | A.10 Footer |
   | `contact.ts` | A.11 Contact |
   | `offerings.ts` | §4.2 cards + A.12 Self-Discovery + A.13 Progress + A.14 |
   | `index.ts` | re-exports |
2. **Shape:** plain data, no JSX. Example:
   ```ts
   export const ourStory = {
     title: 'Our Story',
     paragraphs: ['…exact text…', '…'],
   } as const;
   ```
   Keep paragraphs and line breaks as the client wrote them. Buttons the client named (e.g. `How we work`, `Start your Healing Journey with Ruhmaya`, `The Ruhmaya Philosophy`) go in the same file.
3. **Rules inside the files:**
   - Exact characters: `’` `–` `—` `₹` `/-` and capitals as written. Small-caps headings are done later by CSS, so store the original casing.
   - Only change allowed: `RUHMAYA.COM` → `RUHMAYA.LIFE` (D14).
   - Offerings: prices **not** hard-coded as numbers for logic; keep the image text strings (e.g. `Amount – ₹3,999/-`) for display, and add `offerId` keys so the UI can swap in the live catalogue price.
   - Self Discovery details omit "Individual Session Duration: 60 minutes"; Progress details omit "Session Fee: ₹1,199 per session." (D13, stage plan §4.7).
   - FAQ: only the 3 supplied items. No refund question (D10). No "Personal Growth" link or concepts content (D16).
   - Footer must equal A.10 exactly. **No "Visitor assistant" link** (it is not in A.10).
   - Top bar text `✦ A JOURNEY BACK TO YOURSELF ✦` (D17).
4. **Verbatim test** (`client/test/content.test.mjs`, uses the existing `node --test` setup):
   - Read `docs/production_stage_1_feature_plan.md`, cut out each Appendix A section, and pull the quoted / block text.
   - For each content file, assert every string appears in its Appendix section **exactly**. Normalise only whitespace at line ends, nothing else.
   - Assert the reverse for key sections (hero, welcome, footer, FAQ): every Appendix paragraph is present in the file, so nothing is dropped.
   - Assert no straight `'` where the source has `’`, and no `-` where it has `–`.
   - Assert the forbidden strings are absent: `RUHMAYA.COM`, `Visitor assistant`, `Your journey. Your becoming.`, `Explore Ruhmaya`, `Individual Session Duration: 60 minutes`.
   - If Appendix A parsing is fragile, keep a small explicit map `{ file key → Appendix heading }` in the test. Do not copy the expected text into the test (that would let both drift together).
5. **robots.txt:** allow `/`; disallow `/owner`, `/staff`, `/booking`, `/onboarding`, `/api`; `Sitemap: https://ruhmaya.life/sitemap.xml`.
6. **sitemap.xml:** the public routes from stage plan §1 / `routes.ts` (`/`, `/about`, `/our-story`, `/why-ruhmaya`, `/how-we-work`, `/services`, `/faq`, `/contact`). A test checks every sitemap URL is a public path and no private path is listed.

## Tests (named)
- each content file matches its appendix section exactly
- hero welcome footer and faq keep every client paragraph
- curly apostrophes and en dashes are preserved
- forbidden demo and unapproved strings are absent
- RUHMAYA.LIFE replaces RUHMAYA.COM and nothing else changed
- robots blocks private paths and sitemap lists only public pages

## Done
- [ ] `npm test -w client` and `npm run check` pass.
- [ ] PR lists any place where the Appendix sources disagree, as questions for the client (do not guess).
