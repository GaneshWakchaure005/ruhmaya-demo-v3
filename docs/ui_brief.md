# RUHMAYA — UI brief (landing + public pages)

How to use this file:

1. You fill in the **✏️ Your notes** boxes (theme, look, feel). Plain words are fine: "softer gold", "hero image full width", "cards with rounded corners".
2. Claude reads this file and builds the UI from it.
3. Anything marked **🔒 Client — do not change** is what the client already told us. Claude will never change it, even if a note below asks for it. To change a locked item, the client must approve it first; then move it into the locked list with the date.

Full detail behind every locked item: `docs/production_stage_1_feature_plan.md` (§1–§4, Appendix A, Decisions D1–D17).

---

## 0. Ground rules 🔒 Client — do not change

- **Client text is used word for word.** No rewording, no new summaries, no "fixing" her grammar or capitals.
- Text lives in `client/src/modules/ruhmaya/content/*.ts`. UI work changes layout and styles only, never these strings.
- Teasers on the Home page quote her text exactly (e.g. the first paragraph), never a summary.
- **Final images (confirmed 13/12):** session offerings image, "My Story" image, Step 2 Online/In-Person screenshot. If a PDF disagrees, the image wins (D13).
- The still-life image (books, lily, cup) has been removed from Home at the client's request.
- The only approved text change: "RUHMAYA.COM" → **"RUHMAYA.LIFE"** (D14).
- Every session is **45 minutes**, prices as on the final offerings image (D13).
- Not used anywhere: Concepts content, the footer "Personal Growth" link (D16), old demo text ("Your journey begins with the Ruhmaya Client Intake form…", "Gentle exploration of what is weighing on you right now", "Intended For").
- Contact: WhatsApp only on 9185140062 (no call link), Instagram Ruhmaya.life, domain ruhmaya.life, email ruhmaya.life@gmail.com (D11). In-person address: **pending from client**.

---

## 1. Theme

### 🔒 Already fixed by the client

- Logo: full lotus "R" logo with "Come Back to Yourself." (`client/src/modules/ruhmaya/assets/ruhmaya-logo.png`, light version `ruhmaya-logo-light.png`).
- Top bar: navy background, gold ✦, spaced capitals, gold rule under it (D17).
- Active nav link: gold underline (client's preview).

### Current theme (in `client/src/modules/ruhmaya/ruhmaya.css`) — you may change these

| Token | Now | Used for |
|---|---|---|
| `--rm-navy` | `#102951` | top bar, headings |
| `--rm-ink` | `#16263b` | body text |
| `--rm-muted` | `#505a66` | secondary text |
| `--rm-gold` | `#ebd6a7` | buttons, accents (too light for text on white) |
| `--rm-gold-deep` | `#a97c2f` | prices, offer names, gold text |
| `--rm-accent` | `#705019` | links |
| `--rm-bg` | `#f8f6f1` | page background |
| `--rm-surface` | `#fffefa` | cards |
| `--rm-ivory` | `#fbfaf6` | light sections |
| `--rm-line` | `#dfd9cb` | borders |
| `--rm-serif` | Playfair Display | headings |
| `--rm-script` | Cormorant Garamond (italic) | taglines, step numbers |
| `--rm-radius` | `1.15rem` | card corners |
| `--rm-width` | `76rem` | max content width |

> ✏️ **Your notes — colours, fonts, spacing, overall mood:**
>
>

---

## 2. On every public page

### 🔒 Client — do not change

- **Top bar:** "✦ A JOURNEY BACK TO YOURSELF ✦"
- **Header:** logo left (links to Home) · nav `Home · About Me · Our Story · Why Ruhmaya · How We Work · Reflection Room · FAQs · Contact` · button **Begin your journey** → `/services`.
- **Mobile (< 768px):** ☰ top right opens a full-height drawer, same links, same order.
- **Footer:** exactly Appendix A.10 — logo + footer text, Explore and Connect columns, "Come Back to Yourself.", "© 2026 RUHMAYA. All rights reserved.", "Self-awareness · Healing · Becoming". Text: `content/footer.ts`.

> ✏️ **Your notes — header / drawer / footer look:**
>
>

---

## 3. Pages

Section order and text are locked. Only the look is yours.

### 3.1 Home (landing) — `/`  · text: `content/home.ts`, `content/offerings.ts`

🔒 Section order:

1. Hero (A.1)
2. Welcome — "Welcome to Ruhmaya – Come Back to Yourself." + three paragraphs (A.2)
3. Philosophy banner — button "The Ruhmaya Philosophy" → `/our-story#philosophy`
4. Still-life image — **unchanged**
5. About Me teaser — portrait + first paragraph of "My Story" exactly
6. **Session Offerings** (`#sessions`) — the middle of the page, same component as `/services`
7. Why Ruhmaya teaser — first block of A.5 + "Discover our story →"
8. How we work teaser — Notice → Name → Pause → Choose → Reflect + "How we work"
9. FAQ teaser — first 3 FAQs as accordion + "FAQs"
10. Closing band — "Start your Healing Journey with Ruhmaya" → `#sessions`

> ✏️ **Your notes:**
>
>

### 3.2 Sessions — `/services`  · text: `content/offerings.ts`

🔒 Same offerings component as Home §6. Copy exactly as Plan §4.2 (Option 1 Clarity, Option 2 Self Discovery, Progress). Prices come from the catalogue.

> ✏️ **Your notes (cards, price rows, Online / In-Person tabs):**
>
>

### 3.3 About Me — `/about`  · text: `content/about.ts`

🔒 Section order:

1. Small spaced "RUHMAYA" → big "My Story" + short gold rule
2. Portrait of Snnehaa Johri (left on desktop, above text on mobile) — original photo **pending from client**
3. Full story, every paragraph, same order. Bold only "Snnehaa Johri" and "Ruhmaya"
4. Gold lotus + "HEAL. RISE. REDISCOVER. / YOUR JOURNEY STARTS HERE."
5. "RUHMAYA.LIFE" → https://ruhmaya.life
6. Band "Start your Healing Journey with Ruhmaya" → `/services`

> ✏️ **Your notes:**
>
>

### 3.4 Our Story — `/our-story`  · text: `content/our-story.ts`, `content/philosophy.ts`

🔒 1. Our Story (A.4, incl. closing "RUHMAYA / Come Back to Yourself / By Snnehaa Johri") · 2. The Ruhmaya Philosophy (`#philosophy`, A.6) · 3. Band → `/services`

> ✏️ **Your notes:**
>
>

### 3.5 Why Ruhmaya — `/why-ruhmaya`  · text: `content/why-ruhmaya.ts`

🔒 1. "Why RUHMAYA / Meet yourself beyond the noise." + 2 paragraphs · 2. "The RUHMAYA approach" + 3 numbered cards (01, 02, 03) · 3. "A reminder for your journey" · 4. Band → `/services`

> ✏️ **Your notes:**
>
>

### 3.6 How We Work — `/how-we-work`  · text: `content/how-we-work.ts`

🔒 1. "How we work" / "From awareness to *everyday action.*" (italic part as shown) + intro · 2. "The journey" — 01 Notice · 02 Name · 03 Pause · 04 Choose · 05 Reflect (gold numbers, gold top rule per card) · 3. "Who it may support" · 4. "A grounded note" · 5. Band → `/services`

> ✏️ **Your notes:**
>
>

### 3.7 FAQs — `/faq`  · text: `content/faq.ts`

🔒 Approved items from A.8 only. "How do I begin?" and "Does the contact form send my message?" stay out until the client sends new text. Booking/payment answers: **pending from client**.

> ✏️ **Your notes:**
>
>

### 3.8 Contact — `/contact`  · text: `content/contact.ts`

🔒 1. "Connect with RUHMAYA / Your next step can begin with a conversation. / Share what you would like to explore. Begin wherever you are." · 2. "Reach out / There is space for your story." + paragraph · 3. Contact details (WhatsApp, Instagram, email) · 4. Form: "Your name", "Email address", "I am interested in", "Your message", button "Send an enquiry". No prototype notes.

> ✏️ **Your notes:**
>
>

### 3.9 Reflection Room — `/reflect` (already built)

🔒 Text stays as it is (A.9). Open question with the client.

> ✏️ **Your notes (look only):**
>
>

---

## 4. Anything else

> ✏️ **Your notes — animations, images you will add, references you like:**
>
>
