# RUHMAYA → Production Stage 1 Feature Plan

Stage 1 takes RUHMAYA live with three things:

1. **Brand pages** → Home (landing), About Me, Our Story, Why Ruhmaya, How We Work, FAQ, Contact.
2. **Session offerings** → the three options from the approved offerings image, placed in the middle of the landing page, with exactly the same text.
3. **Booking with manual UPI payment** → choose offer + format → choose slot (held) → pay by QR → upload receipt → Client Onboarding Form → "confirmed within 1–2 hours" → owner verifies and confirms in the Owner Area (decided, D12).

Content for each brand page will be supplied page by page. Every place that needs it is marked **`CONTENT: to be supplied`**.

**Target:** fully functional by ~24 Dec 2026 (promised on 10/12 as "2 weeks"); the client starts her work in January 2027.

### Golden rule: client text is used word for word

> The client has emotion in her words. **No word of client-supplied text may be changed, shortened, "improved", re-punctuated, or summarised.**

- All client-supplied text lives in **Appendix A** and is copied from there character for character, including capitals, apostrophes (`’`), dashes (`–`, `—`), and `/-` after prices. Line breaks inside a paragraph may reflow; paragraph breaks may not.
- Each page's content module (`content/*.ts`) copies its strings from Appendix A. A snapshot test per page asserts the rendered text equals Appendix A.
- **Teasers** on the Home page quote client text verbatim (for example the first paragraph). Never write a new summary of client text.
- **Final images (confirmed 13/12):** the session offerings image, the "My Story" (About Me) image, and the Step 2 Online/In-Person screenshot are final. Where a PDF disagrees with them, the image wins (D13).
- **The only approved change to client text:** the "My Story" bottom line "RUHMAYA.COM" is shown as "RUHMAYA.LIFE", because the domain is ruhmaya.life (decided, D14).
- Text from our old demo (for example "Your journey begins with the Ruhmaya Client Intake form so your story is heard first…", "Gentle exploration of what is weighing on you right now", "Intended For") is **not client text and is removed**.
- Where the client has not supplied text, we may only write **functional UI text** (button labels, form errors, booking status, email notices). It must be in **very simple English**: the client said "not all clients will be well educated, few can be a little weak in English". Every such string is listed in the PR for the client to approve.
- Where two client sources disagree, nothing is guessed: it is listed in §11 as a decision.

---

## 0. Scope

### 0.1 In scope

- Seven public brand pages with shared header, navigation, and footer.
- Session Offerings section (landing page) and the `/services` page using the same component.
- Client Onboarding Form (renamed from "Client Intake Form"; questions unchanged).
- Online and In-Person formats for every offering, with format-specific prices.
- Manual UPI payment: QR display, receipt upload, owner verification, confirmation.
- Owner Area: bookings queue with receipt verification, offering prices, payment QR settings.
- Emails: receipt received (client), receipt to verify (owner), session confirmed (client + copy to owner), receipt rejected (client), session reminder (client).
- Logo on every page (the client noticed it was missing from the demo).
- Fix: Contact Number field must accept a full 10-digit mobile number (the demo allowed only 8 digits).

### 0.2 Out of scope for Stage 1

- Automatic payment gateway (Razorpay or similar). The `Gateway` interface stays and gets plugged in later without changing the booking flow.
- Refunds through the website. The owner handles refunds outside the site and records them in a note.
- New Reflection Room, Assistant, Private Chat, Recording, or Summary work. These already exist and stay as they are. (Reflection Room copy in `client/src/modules/aladin/reflection-copy.ts` and `ReflectionRoom.tsx` already matches Appendix A.9; only verify it with the snapshot test.)

### 0.3 What already exists and is reused (do not rebuild)

| Capability | Where | Stage 1 action |
|---|---|---|
| Service catalogue + owner price editing | `server/src/ruhmaya/catalogue.ts`, `client/.../staff-pages.tsx` | Extend to format-specific offers (§4.4) |
| Intake form matching the PDF (v2) | `server/src/ruhmaya/intake-form.ts` | Rename title, bump version, verify text (§5) |
| Intake submission, receipt token, claim on booking | `server/src/ruhmaya/submissions.ts`, `client/.../intake-receipts.tsx` | Reuse as-is |
| Purchase, slot hold (`expiresAt`), appointments, programme of 4 | `server/src/booking/booking.ts` | Reuse; hold rule for pending receipts (§6.5) |
| Payment attempt state machine, idempotent `apply(observation)` | `server/src/booking/payments.ts` | Add manual UPI method that feeds `apply()` (§6) |
| Confirmation → Google Calendar → Meet (online only) | `server/src/booking/calendar.ts`, `google-calendar.ts` | Reuse; `online=false` already skips Meet |
| Email with delivery tracking | `server/src/booking/email.ts` | Add 4 templates (§6.8) |
| Enquiry form (name, email, area of interest, message) | `submissions.ts`, `public-pages.tsx` | Reuse for Contact page (§3.7) |
| Staff sign-in, access checks, client Google sign-in | `server/src/ruhmaya/access.ts`, `staff.ts`, `google-account/` | Reuse |
| Owner bookings list and detail | `client/src/modules/booking/StaffBookings.tsx` | Extend with verification queue (§7) |
| Brand tokens (`--rm-ink`, `--rm-gold`, `--rm-bg`) | `client/src/modules/ruhmaya/ruhmaya.css` | Add the offering-card tokens (§4.3) |

---

## 1. Site map and navigation

### 1.1 Public routes

| Page | Route | Nav label | Notes |
|---|---|---|---|
| Home (landing) | `/` | Home | Contains the Session Offerings section in the middle |
| About Me | `/about` | About Me | Founder page ("My Story", Appendix A.3) |
| Our Story | `/our-story` | Our Story | Our Story text + The Ruhmaya Philosophy (`#philosophy`) |
| Why Ruhmaya | `/why-ruhmaya` | Why Ruhmaya | |
| How We Work | `/how-we-work` | How We Work | Replaces the current `#how-we-work` home anchor |
| Reflection Room | `/reflect` | Reflection Room | Existing page; the client keeps it in her menu |
| FAQ | `/faq` | FAQs | Label "FAQs" as in the client's menu |
| Contact | `/contact` | Contact | Replaces `/enquiry`; `/enquiry` redirects here |
| Sessions | `/services` | Begin your journey (header CTA, client's preview wording) | Same offerings component as the landing page |
| Client Onboarding Form | `/onboarding/:offerId` | — | Replaces `/intake/:serviceId`; old path redirects |
| Book | `/book/:offerId` | — | Existing route, now keyed by offer |
| Payment | `/booking/pay/:purchaseId` | — | New: QR + receipt upload |
| Booking status | `/booking/result/:purchaseId` | — | Existing route; new manual-payment states |

Assistant (`/assistant`) stays reachable from the footer.

**"Our Concepts" is removed from the menu**: the client crossed it out on the preview screenshot (see D16 for the concepts content).

### 1.2 Implementation

- Add the paths to `client/src/modules/ruhmaya/routes.ts` (`paths` object) and register pages in the existing route table. Do not add a router library.
- **Header (all public pages)**
  - **RUHMAYA logo** (the full lotus "R" logo with "Come Back to Yourself.", as in the client's preview) on the left, links to `/`.
  - Nav: Home · About Me · Our Story · Why Ruhmaya · How We Work · Reflection Room · FAQs · Contact.
  - Primary button on the right: **Begin your journey** → `/services`.
  - Mobile (< 768px): menu button (☰, top right, as in the client's preview) opens a full-height drawer listing the same links in the same order. Reuse `shared/ui/Drawer.tsx`. Focus is trapped while open, `Esc` closes it, and focus returns to the menu button.
  - The current page link has `aria-current="page"` and the gold underline shown in the client's preview.
  - **Top announcement bar** "✦ A JOURNEY BACK TO YOURSELF ✦" above the header on every public page, as in the client's preview: navy background, gold ✦, spaced capitals, gold rule underneath (decided, D17). Text is static, not a link.
- **Footer (all public pages)**: exactly Appendix A.10.
  - Logo + the client's footer text, Explore and Connect columns, "Come Back to Yourself.", "© 2026 RUHMAYA. All rights reserved.", "Self-awareness · Healing · Becoming".
  - Link targets: Our Story → `/our-story`, How We Work → `/how-we-work`, Reflection Room → `/reflect`, FAQs → `/faq`, Contact → `/contact`. The preview's "Personal Growth" link is **removed** (decided, D16).
  - Contact details from Appendix A.11 (WhatsApp, Instagram, email).
  - Disclaimer line (verbatim from the onboarding form disclaimer): "RUHMAYA offers emotional wellness and personal growth support. These sessions are not a substitute for professional medical or mental health diagnosis or treatment."
- **Per-page metadata**: unique `<title>` and meta description per page (`CONTENT: to be supplied`, or derived from the page intro), Open Graph image = logo.
- **Redirects**: `/enquiry` → `/contact`, `/intake/:serviceId` → `/onboarding/:offerId` (map the legacy id to its online offer, see §4.4.3).

### 1.3 Acceptance

- [ ] Every page is reachable from the header on desktop and from the drawer on mobile.
- [ ] Keyboard-only: every link and button can be reached in order, with a visible focus ring.
- [ ] No horizontal scroll at 360px, 768px, 1024px, or 1440px widths.
- [ ] Old `/enquiry` and `/intake/...` links still resolve.

---

## 2. Shared page building blocks

Build these once in `client/src/modules/ruhmaya/` and use them on all brand pages, so pages differ only in content:

| Block | Purpose | Props |
|---|---|---|
| `PageHero` | Page title, optional eyebrow, intro paragraph, optional image | `eyebrow?`, `title`, `intro?`, `image?` |
| `ContentSection` | Heading + rich paragraphs, optional image left/right | `heading`, `body[]`, `image?`, `align` |
| `QuoteBlock` | Pulled quote with attribution | `quote`, `by?` |
| `CardGrid` | 2–5 short cards (values, foundations, steps) | `items[{title, body, icon?}]` |
| `StepList` | Numbered process (e.g. Notice → Name → Pause → Choose → Reflect) | `steps[{title, body}]` |
| `Accordion` | FAQ items | `items[{question, answer}]` |
| `CtaBand` | Closing call to action | `heading`, `body?`, `action{label, href}` |

- Keep page copy in one typed content module per page (`content/home.ts`, `content/about.ts`, …), so supplied text drops in without touching layout code.
- Images: WebP/AVIF, explicit `width`/`height`, `loading="lazy"` below the fold, meaningful `alt` text (supplied with the image, or written from it and confirmed).

---

## 3. Brand pages

For each page: purpose → section order → content source → acceptance. **All client text comes from Appendix A, word for word** (Golden rule above). The drafts in `docs/old_website.md` and the current `HomePage.tsx` are superseded by Appendix A wherever they differ.

### 3.1 Home (landing) — `/`

**Purpose:** introduce RUHMAYA, show what clients get, show the session offerings and their rates, and move visitors to booking.

The order follows the client's flow from 10/12: "first platform, where we mention this is women transformation through neuroscience → then what all we give them … what do they get in our session → then the modules which are available and their rates". It also follows her 29/10 sequence: hero → philosophy picture → still life → "After this i want to add 'About me'".

**Section order:**

1. **Hero**: Appendix A.1, verbatim.
   - **Remove** the small eyebrow line "A JOURNEY BACK TO YOURSELF" above the headline (the client marked it "Cut").
   - Headline "Come Back to Yourself." in the client's colours: "Come Back to" navy, "Yourself." gold italic ("will come in the same way blue and Golden").
   - Paragraph unchanged ("Written matter under it will be same").
   - Exactly two buttons, with labels from the client:
     - **How we work** (navy filled, the old "Discover your inner tools" position) → `/how-we-work`.
     - **Start your Healing Journey with Ruhmaya** (gold outline, the old "The RUHMAYA philosophy" position) → scrolls to Session Offerings (`#sessions`). The client said these are "Tabs to direct them to the above 3 options".
2. **Welcome**: Appendix A.2 (supplied 13/12), verbatim. "Welcome to Ruhmaya – Come Back to Yourself." is the heading and the three paragraphs follow unchanged.
3. **Philosophy banner**
   - Image: **one realistic photo of an Indian woman** showing freedom and inner happiness. **Not an AI image** (client: "Need a more realistic image here of an Indian women. Not an AI image."). `CONTENT: to be supplied` (photo).
   - **Remove** the banner text "Your journey. Your becoming." and the line "COME BACK TO YOURSELF" (both crossed out by the client).
   - "1 and only 1" button: **The Ruhmaya Philosophy** → `/our-story#philosophy` (replaces "Explore Ruhmaya").
4. **Still-life image** (books "Self awareness / Healthy living / Inner peace / A fulfilling you", lily, cup, journal "A calmer Happier Stronger Me"): **unchanged** ("The below pic needs to be same").
5. **About Me teaser**: the founder portrait, plus the first paragraph of Appendix A.3 verbatim ("Hi, I’m Snnehaa Johri. My journey has been a beautiful mix of love, learning, challenges, and deep transformation."). Link "About Me" → `/about`.
6. **Session Offerings** (`id="sessions"`): exactly as specified in §4. **This is the middle of the page.**
7. **Why Ruhmaya teaser**: Appendix A.5 first block ("Why RUHMAYA / Meet yourself beyond the noise." + its two paragraphs) verbatim, + "Discover our story →" → `/our-story` (client's preview link text).
8. **How we work teaser**: Appendix A.7 "The journey" (Notice → Name → Pause → Choose → Reflect), verbatim, + "How we work" → `/how-we-work`.
9. **FAQ teaser**: the first 3 approved FAQ items (§3.6) as an accordion + "FAQs" → `/faq`.
10. **Closing CTA band**: heading "Start your Healing Journey with Ruhmaya" → `#sessions`.

**Changes to existing code:** split the long sections currently in `HomePage.tsx` (Philosophy, Founder, Our Story, How we work, concepts) out into their own pages. Home keeps only the sections above.

**Acceptance:**
- [ ] Hero, Welcome and teaser text match Appendix A exactly (snapshot test).
- [ ] No "A JOURNEY BACK TO YOURSELF" eyebrow, no "Your journey. Your becoming.", no "Explore Ruhmaya" on the page.
- [ ] Session Offerings sits in the middle, after the About Me teaser and before the Why/How teasers.
- [ ] "Start your Healing Journey with Ruhmaya" scrolls to `#sessions` and moves focus to the section heading.
- [ ] Largest Contentful Paint < 2.5s on a mid-range phone over 4G (hero image preloaded and sized).

### 3.2 About Me — `/about`

**Purpose:** Snnehaa Johri's own story, in her words. **The client rejected two rewritten versions** ("The ‘about me’ needs to be same as to what i have given … that’s more like a narrative story which reaches the audience specially women", and later "Again about me is not right").

**Layout (follow the client's "My Story" design):**
1. Small spaced heading "RUHMAYA".
2. Large heading **"My Story"** with the short gold rule under it. (The nav label stays "About Me"; the page heading is the client's "My Story".)
3. Portrait of Snnehaa Johri: on the left on desktop, above the text on mobile. Use the original photo, not a crop of the poster. `CONTENT: to be supplied` (original high-resolution portrait file).
4. Story text: **Appendix A.3, every word, every paragraph, in the same order.** Bold only "Snnehaa Johri" (first line) and "Ruhmaya" (last paragraph), as in her design.
5. Gold lotus icon + "HEAL. RISE. REDISCOVER. / YOUR JOURNEY STARTS HERE." (spaced capitals, as in her design).
6. The design's bottom line is shown as **"RUHMAYA.LIFE"**, linking to `https://ruhmaya.life` (decided, D14).
7. `CtaBand` → `/services`, heading "Start your Healing Journey with Ruhmaya".

**Not on this page:** no credentials block, no extra quote, no summary, unless the client supplies them.

**Rule:** spell the name **Snnehaa Johri** everywhere.

**Acceptance:**
- [ ] The rendered story equals Appendix A.3 character for character (snapshot test).
- [ ] The client signs off on the page before launch (she has rejected it twice).

### 3.3 Our Story — `/our-story`

**Purpose:** the brand-origin story and The Ruhmaya Philosophy.

**Sections:**
1. **Our Story**: Appendix A.4, verbatim. It includes the heading "OUR STORY", the line "A journey back to yourself.", all paragraphs, and the closing "RUHMAYA / Come Back to Yourself / By Snnehaa Johri."
2. **The Ruhmaya Philosophy** (`id="philosophy"`, the target of the Home banner button): Appendix A.6, verbatim.
   - "The journey back to yourself." + intro line.
   - "The meaning / Beyond the roles. Beneath the noise." + both paragraphs.
   - "What guides us / Our values, in practice." + the three value cards: Awareness, Self-compassion, Intentional choice.
3. `CtaBand` → `/services`.

### 3.4 Why Ruhmaya — `/why-ruhmaya`

**Purpose:** why reflection and a relationship with oneself matter beyond everyday roles. Source: the client's preview HTML (Appendix A.5).

**Sections (all verbatim from Appendix A.5):**
1. "Why RUHMAYA / Meet yourself beyond the noise." + both paragraphs.
2. "The RUHMAYA approach / Awareness is the beginning. / Choice is the turning point." + intro line + three numbered cards (01 Understand your patterns, 02 Reconnect with your needs, 03 Choose a new response).
3. "A reminder for your journey" block.
4. `CtaBand` → `/services`.

The concepts content ("Explore your inner world" and the five concepts with "Try this" prompts) is **not used** (decided, D16).

### 3.5 How We Work — `/how-we-work`

**Purpose:** explain the approach and the process. The client sent these screens as "How we work 1, 2, 3" (Appendix A.7).

**Sections (all verbatim from Appendix A.7):**
1. `PageHero`: "How we work" eyebrow, "From awareness to *everyday action.*" ("everyday action." in italic), intro line.
2. "The journey / A gentle structure for meaningful change." + `StepList` 01 Notice · 02 Name · 03 Pause · 04 Choose · 05 Reflect (gold numbers, gold top rule per card, as in the screenshots).
3. "Who it may support / For those ready to understand themselves a little better." + paragraph.
4. "A grounded note / Growth at your pace." + paragraph.
5. `CtaBand` → `/services`.

Session logistics (Online via Google Meet / In-Person address) are **not** added here as new marketing text. They appear only as functional text in the booking flow and the confirmation email (simple English, client approves).

### 3.6 FAQ — `/faq`

**Purpose:** answer questions before visitors contact the owner.

**Layout:** `Accordion`. Each question is a `<button aria-expanded>` that controls its answer region. Several items can be open at once. Answers come from the content module.

**Items:**
- **From the client's preview (Appendix A.8), verbatim:**
  - "What is RUHMAYA?"
  - "What topics does RUHMAYA explore?"
  - "Is this therapy or medical advice?"
- **Not usable as-is:** "How do I begin?" (its answer points to the old enquiry-only flow) and "Does the contact form send my message?" (a prototype note). Both need replacement text from the client.
- **Booking/payment questions to propose to the client.** Answers `CONTENT: to be supplied` by the client, or written by us in simple English and approved by her:
  - How do I book?
  - How do I pay? (UPI QR + upload receipt)
  - When is my session confirmed? (within 1–2 hours of uploading the receipt)
  - Online or In-Person?
  - Can I reschedule or cancel?
  - Refund policy. **Pending** (D10): hide this question until the client supplies the policy.

**Extras:** add FAQPage JSON-LD for search engines, generated from the same content module.

### 3.7 Contact — `/contact`

**Purpose:** a way to reach the owner without booking.

**Sections:**
1. Heading block, verbatim from Appendix A.11: "Connect with RUHMAYA / Your next step can begin with a conversation. / Share what you would like to explore. Begin wherever you are."
2. "Reach out / There is space for your story." + the enquiry paragraph, verbatim.
3. **Contact details** (Appendix A.11):
   - **WhatsApp only: 9185140062** → `https://wa.me/919185140062`, label "WhatsApp: 9185140062" with the WhatsApp icon. **No `tel:` call link** and no "Call us" wording anywhere (decided, D11). The same applies in the footer and in emails.
   - Instagram **Ruhmaya.life** → `https://instagram.com/ruhmaya.life`.
   - Email: see D11.
   - Working hours: "Monday to Friday, 12 pm to 5 pm" (decided, §6.9).
   - In-person address: **pending** (`CONTENT: to be supplied`).
4. **Contact form**: reuse the existing enquiry submission. Fields: "Your name", "Email address", "I am interested in", "Your message"; button "Send an enquiry". "I am interested in" changes from today's free-text "Area of interest" (`enquiry-validation.ts`, `public-pages.tsx`) to a select with the client's five options from Appendix A.11; the server accepts only those values. It keeps the existing validation, preserves input on error, shows a receipt confirmation, and makes submissions visible in Owner Area → Enquiries.
5. Do **not** copy the preview's prototype notes ("Before launch, add your official email…", "Prototype only — messages are not transmitted…").
6. Spam protection: the existing per-IP rate limit, plus a hidden honeypot field (submissions that fill it are dropped silently).

### 3.8 Reflection Room — `/reflect` (existing)

Already built. The copy must equal Appendix A.9, which is the 8 stages from 29/10, including the button "I AM READY TO REFLECT". Add a snapshot test only, no redesign. Add it to the header nav (§1.2).

---

## 4. Session Offerings section

### 4.1 Rule

**Text is reproduced exactly as in the approved image.** No rewording, no added descriptions, same punctuation (en dashes, `/-` after prices, straight quotes around the programme name). Only the visual theme adapts to the site. The image layout is followed closely.

### 4.2 Exact copy

Top of section: RUHMAYA logo, "Come Back to Yourself." (part of the logo), short gold divider line below.

**Card 1**
- Heading: `Option 1 – ` + *`Ruhmaya Clarity Session`*
- Bullets:
  - `Ruhmaya Client Intake Form.`
  - `Choose your preferred format for a one-on-one session:`
- Price rows:
  - `One-on-One Session – 45 minutes (Online)` · `₹999/-`
  - `One-on-One Session – 45 minutes (In-Person)` · `₹1,200/-`

**Card 2**
- Heading: `Option 2 – ` + *`Ruhmaya Self Discovery Session`*
- Bullets:
  - `A complete 4-week program with 4 sessions of 45 minutes each.`
  - `Choose your format: Online / In-Person.`
  - `Amount – ₹3,999/-`
  - `Program Name – "Ruhmaya Self Discovery Session"`

**Card 3**
- Heading: `Option 3 – ` + *`Ruhmaya Progress Session (Follow-Up)`*
- Bullets:
  - `For continued support, choose your preferred format:`
- Price rows:
  - `Ruhmaya Progress Session – 45 minutes (Online)` · `₹1,199/-`
  - `Ruhmaya In-Person Progress Session – 45 minutes` · `₹1,400/-`

Store this copy in `content/offerings.ts`, with prices rendered from the catalogue (§4.4). A snapshot test asserts the rendered text equals this list character for character.

### 4.3 Visual spec (from the image)

| Element | Spec |
|---|---|
| Section container | Max width ~680px, centred, white page background |
| Logo | Centred, ~200px wide; gold rule ~80px × 2px, 24px below |
| Card | Background light grey-blue (≈ `#F2F5F8`), radius 16px, padding 32px, 20px gap between cards |
| Heading "Option N – " | Serif display (Playfair Display, bold), navy (≈ `#1F2A44`), ~28px |
| Offering name | Same serif, **italic**, deep gold (≈ `#B98A3E`) |
| Bullets | Sans (Inter), slate (≈ `#475569`), ~17px, disc bullets, 1.5 line-height |
| Price row | White background, radius 10px, padding 14px 18px, label left / price right on one line |
| Price row label | Inter semibold, navy |
| Price | Inter bold, deep gold, right-aligned |
| Mobile (< 480px) | Card padding 20px; price row wraps the price under the label only if the label wraps |

- Add tokens to `ruhmaya.css`: `--rm-card-tint`, `--rm-gold-deep`, `--rm-slate`. The existing `--rm-gold #ebd6a7` is too light for text on white, so the price and offering name use `--rm-gold-deep`.
- Check the gold-on-white contrast for price text (≥ 4.5:1 at body size, or ≥ 3:1 if ≥ 18.66px bold). Darken `--rm-gold-deep` slightly if it fails.
- Sample the final hex values from the source image during build.
- Logo asset: **`CONTENT: to be supplied`** as SVG (preferred) or a transparent PNG ≥ 600px wide.

### 4.4 Data model: offers with format

The image has **format-specific prices**, but the catalogue today has one price per service. Each bookable item becomes an **offer** = programme + format:

| `offerId` | Programme | Format | Price (minor INR) | Sessions × minutes | Intake required | Meet |
|---|---|---|---:|---|---|---|
| `clarity-online` | clarity | online | 99 900 | 1 × 45 | yes | yes |
| `clarity-in-person` | clarity | in_person | 120 000 | 1 × 45 | yes | no |
| `self-discovery-online` | self-discovery | online | 399 900 | 4 × 45 over 4 weeks | yes | yes |
| `self-discovery-in-person` | self-discovery | in_person | 399 900 | 4 × 45 over 4 weeks | yes | no |
| `progress-online` | progress | online | 119 900 | 1 × 45 | only if none on file (D3) | yes |
| `progress-in-person` | progress | in_person | 140 000 | 1 × 45 | only if none on file (D3) | no |

#### 4.4.1 Server changes (`catalogue.ts`, owner of prices)
- Replace `serviceId` enum values with the six `offerId`s. Add `programme` and `format` fields to `Service`.
- Self Discovery: set `durationMinutes: 45`, `schedulingEligible: true`, clear `pendingTerms`.
- `Catalogue.initialize()` seeds the six rows. Owner price editing works per offer (existing `service:edit`).
- `online` in the booking integration (`server/src/booking/ruhmaya.ts`, `options.online`) becomes `service.format === 'online'`. Calendar already skips the Meet conference when `online` is false.
- Configure `policy.programme` for Self Discovery: 4 sessions, one per week, each picked at booking (existing programme path in `booking.ts`).

#### 4.4.2 Client changes
- The `Offerings` component reads `/services` from the API and renders the cards with the **static copy** from §4.2. Only the price strings come from the catalogue, so an owner price edit updates the card.
- Price format: `₹` + `Intl.NumberFormat('en-IN')` + `/-` → `₹1,200/-`.
- If the API is down, the section still renders the static copy with the image prices. Booking links stay usable, and the next step shows the error.

#### 4.4.3 Migration (existing Mongo records)
- Settings rows: `clarity` → `clarity-online`, `self-discovery` → `self-discovery-online`, `progress` → `progress-online`. Copy the edited price/description if the owner changed them, otherwise use the seed.
- Intakes and purchases already stored with legacy ids: keep the legacy ids readable (`z.enum` accepts legacy values for reads only). Map legacy → online offer when displayed. Never rewrite historical purchase snapshots.
- Write the migration as an idempotent startup step with a log line. Test it against a copy of the current database before release.

### 4.5 Interaction (no text changes)

- **Each price row is a link** (the whole row) → `/book/:offerId`. It gets hover (lift + border in `--rm-gold-deep`) and focus-visible ring styles. Its accessible name is the row text, e.g. "One-on-One Session – 45 minutes (Online), ₹999/-".
- **Card 2** has no price rows. In the bullet "Choose your format: Online / In-Person.", the words **Online** and **In-Person** render as inline links → `/book/self-discovery-online` and `/book/self-discovery-in-person`. The visible text stays identical. See decision D1.
- The landing page and `/services` use the same component.

### 4.6 Acceptance
- [ ] The rendered text matches §4.2 exactly (snapshot test).
- [ ] All six offers can be reached by mouse, keyboard, and touch.
- [ ] A price edited in the Owner Area shows on the card after a reload.
- [ ] The layout matches the image at 390px and 1280px widths (visual review against the image).

### 4.7 Offer details on the booking page (`/book/:offerId`)

The top of the booking page shows what the visitor is buying, **using only client text**:

| Offer | What is shown |
|---|---|
| Clarity (Online / In-Person) | Card 1 text from §4.2, with the chosen format row highlighted. The format is the "Step 2" choice the client asked for on 10/12 ("In the step 2 we need to add online/offline"). |
| Self Discovery (Online / In-Person) | Card 2 text from §4.2 + the client's programme details, Appendix A.12, verbatim, **without** the line "Individual Session Duration: 60 minutes" (the final image says 45 minutes, D13). |
| Progress (Online / In-Person) | Card 3 text from §4.2 + the client's session details, Appendix A.13, verbatim, **without** the line "Session Fee: ₹1,199 per session." (it is the Online price only; the price shown comes from the card row for the chosen format, D13). |

- A **format switch** (Online / In-Person) at the top of the booking page lets the visitor change format without going back. It changes `offerId`, and the price updates from the catalogue.
- The old demo detail copy ("Your journey begins with…", "What is included", "Gentle exploration…", "One practical, manageable next step…", "Intended For…") is **removed**. None of it was written by the client.
- A sticky bottom bar on mobile shows the offer name and format price (e.g. "Clarity Session · ₹1,200/-") with the next-step button.

---

## 5. Client Onboarding Form

### 5.1 Naming
- Every user-facing title and link becomes **"Client Onboarding Form"**: page `<h1>`, step label in the booking flow, Owner Area menu ("Onboarding Forms"), and email subject lines.
- The body copy stays verbatim from the supplied form: "Your first step towards understanding yourself better.", "Welcome to RUHMAYA" + paragraph, sections, questions, disclaimer, closing.
- The Card 1 bullet "Ruhmaya Client Intake Form." stays as it is (exact image text). See decision D2.
- Bump `intake-form.ts` `version` to `v3` (title change), so each stored submission records the wording the client saw.

### 5.2 Fields (only these; verify against `intake-form.ts`)

| # | Field | Type | Required | Rule |
|---|---|---|---|---|
| 1 | Full Name | short text | yes | 1–200 chars |
| 2 | Age | single choice (5) | yes | Below 25 · 25–35 · 36–45 · 46–55 · Above 55 |
| 3 | Occupation | single choice (5) | yes | Homemaker · Working Professional · Business Owner / Entrepreneur · Student · Other |
| 4 | Contact Number / Email | short text | yes | Must be a valid email **or** a phone number. Accept a 10-digit Indian mobile (`9185140062`), the same with `+91` / `91` / `0` in front, spaces or dashes inside, or an international `+` number of 8–15 digits. **Bug fix:** the demo accepted only 8 digits (reported 10/12); today `intake-form.ts` has no format check at all. Error text in simple English: "Please enter a valid mobile number or email." The label stays exactly "Contact Number / Email". |
| 5 | What brings you to RUHMAYA? | multi choice (8) | yes, ≥1 | "Select all that apply." |
| 6 | How long have you been experiencing these concerns? | single choice (5) | yes | |
| 7 | Which emotions do you experience most often? | multi choice (8) | yes, 1–3 | "Select up to three." |
| 8 | Which areas of your life would you like to improve? | multi choice (8) | yes, ≥1 | "Select all that apply." |
| 9 | What would you most like to achieve through these sessions? | multi choice (8) | yes, 1–3 | "Select up to three." |
| 10 | What do you feel is stopping you…? | multi choice (8) | yes, 1–3 | "Select up to three." |
| 11 | One change you would love to see in yourself | paragraph | yes | 1–2000 chars |
| 12 | Anything else before our first session? | paragraph | **no** | 0–2000 chars |
| 13–20 | Eight self-assessment ratings | 1–10 scale | yes | Integer 1–10 |

**Behaviour:**
- "Select up to three": once three are checked, the remaining checkboxes are disabled and the hint "You can choose up to three." is shown. The server enforces the same limit.
- "Other" (Q3, Q5) is a plain option with **no extra text box**, because the form has only these fields. See decision D4.
- Q7 option "I generally feel emotionally balanced" is not exclusive (the source form does not say so).
- Ratings use a radio group of 1–10 (keyboard: arrow keys), labelled with the area title. The help text is the question's sub-line. The rating scale legend shows once above Q13.
- Layout: the four sections are shown on one page with sticky section headings. Progress indicator "Section N of 4". No answer is lost on a validation error, and the page scrolls to the first error, which has an inline message.
- **Disclaimer and closing** are shown as text after Q20, before submit. Consent handling: decision D5.
- The form is filled **after the receipt upload** (D12). Submit → existing `Submissions.submitIntake` → receipt token stored in the browser (`intake-receipts.tsx`) → `POST /api/booking/purchases/:id/intake` attaches it to the purchase (§6.1) → booking status page.

### 5.3 Email for confirmations
Q4 can be a phone number, so the **booking email comes from client sign-in** (the existing Google sign-in handoff before booking). Q4 is stored only as a contact detail for the owner.

### 5.4 Acceptance
- [ ] Every label and option matches the supplied text (snapshot test of the form definition).
- [ ] Server rejects >3 selections on Q7/Q9/Q10, ratings outside 1–10, and a missing required answer, returning field-level errors.
- [ ] Owner Area shows the submission with section headings and the rating values.

---

## 6. Booking and manual UPI payment

### 6.1 Visitor journey

> **Decided (D12):** slot → pay → form. This follows the client's 10/12 order (package → payment → slot → Meet → reminders → intake form), except that the slot is chosen before payment so it can be held while the receipt is checked.

```
Offer card (landing / services)
  → /book/:offerId
     1. Sign in (Google)                        [existing handoff]
     2. Choose Online / In-Person (Step 2) if not already chosen on the card
     3. Choose slot (or 4 weekly slots for Self Discovery)   [existing SlotPicker]
     4. Review: offer, format, date/time (IST), price
        → creates purchase, slot held          [existing]
  → /booking/pay/:purchaseId
     5. Pay via UPI QR, upload receipt
  → /onboarding/:offerId?purchase=:purchaseId
     6. Client Onboarding Form                  [if required for the offer; skipped if one is already accepted]
        Top note: "Thank you! We have received your payment receipt. Your session will be confirmed in the next 1–2 hours."
  → /booking/result/:purchaseId
     7. Status page
     … owner approves …
     8. Confirmed: email + calendar invite (+ Meet link if Online, address if In-Person), copy to owner, reminders
```

**Server change for this order** (`server/src/booking/booking.ts`): today `create()` rejects a booking without an accepted intake (`accepted_intake_required`, lines ~149–161). Change:
- `create()` no longer requires `intakeId`. It still accepts one (and checks it with `acceptedIntake()`) if the client already has a form on file.
- New `attachIntake(principal, purchaseId, intakeId, receiptToken)` with route `POST /api/booking/purchases/:id/intake`. It reuses the same `acceptedIntake()` check, requires `checkout` access to the purchase, and stores `purchase.intakeId`. Calling it again with the same intake is a no-op.
- `nextAction` gets `fill_onboarding_form` when the offer requires the form and the purchase has none.
- **The form never blocks payment review or confirmation.** The owner can approve without it. Until it is submitted: the Owner Area shows a "Form pending" badge, the confirmation email and each reminder include a "Fill your Client Onboarding Form" link, and the first-session reminder repeats it. Both client PDFs say the form is needed "before the first session".

### 6.2 Payment page `/booking/pay/:purchaseId`

**Shows:**
- Summary: offer name, format, date/time, amount (e.g. `₹1,200/-`).
- **UPI QR image**, uploaded by the owner (§7.3). Below it: UPI ID (copy button) and payee name.
- On mobile, a "Pay with UPI app" button with a `upi://pay?pa=<id>&pn=<name>&am=<amount>&cu=INR&tn=<reference>` deep link pre-fills the amount and note.
- **Payment reference**: a short code `RM-XXXXXX` derived from the purchase id. Text: "Add this reference in the UPI note."
- Hold timer: "Your slot is held until HH:MM." (from `expiresAt`).

**Upload receipt form:**
- File: screenshot or PDF. Accept `image/jpeg, image/png, image/webp, application/pdf`, max **5 MB**, one file. Shows a preview for images.
- UPI transaction ID / UTR: **optional** short text (12 digits if provided). See decision D6.
- Submit → "Submit payment receipt".

**After submit (result page):**
> **Thank you! We have received your payment receipt.**
> Your session will be confirmed in the next 1–2 hours. You will receive a confirmation email at `<email>`.

The exact wording is subject to decision D7 (uploads outside working hours).

### 6.3 Server design: extend `Payments`, keep one state machine

The manual payment method lives in `server/src/booking/payments.ts`. All status changes go through the existing `apply(observation)`, so idempotency, amount checks, mismatch flags, and the confirmation queue (Calendar → Meet → email) are reused unchanged.

- Config: `PAYMENT_MODE=manual_upi` (Stage 1). If a `Gateway` is configured later, the gateway mode uses the existing `checkout()`.
- **`startManual(principal, purchaseId, accepted)`**
  - Same price and terms checks as `checkout()`.
  - Creates a `PaymentAttempt` with `method: 'manual_upi'`, `status: 'pending'`, `providerAttemptId: 'manual:' + attemptId`, `reference: 'RM-…'`.
  - Does not call a gateway.
  - Returns the QR view (UPI ID, payee, amount, reference, `expiresAt`).
- **`submitReceipt(principal, purchaseId, attemptId, file, utr?)`**
  - Requires `checkout` access to the purchase.
  - Validates file size and magic bytes (JPEG/PNG/WebP/PDF; the declared MIME type is not trusted), and stores the file (§6.6).
  - Sets `attempt.receipt = { fileId, uploadedAt, utr?, contentType, size, sha256 }`.
  - Extends the hold (§6.5), flags the purchase `attention: 'receipt_to_verify'`, and queues the owner email.
  - Re-upload is allowed while the attempt is pending and not yet reviewed. It replaces the file, and the old file is deleted.
- **`reviewReceipt(staff, purchaseId, attemptId, decision, reason?)`**
  - Requires `staff:payment`.
  - `approve` → `apply({ eventId: 'manual:' + attemptId + ':approved', status: 'successful', amountMinor/currency from the attempt, … }, true)`.
  - `reject` → `apply({ …, status: 'failed' })` + `attempt.review = { decision, by, at, reason }` + rejection email. The client can upload again on a new attempt within `maxPaymentAttempts`.
  - Repeating the same decision is a no-op (same `eventId`). A conflicting second decision returns `409 payment_already_reviewed`.
- `nextAction` (`booking.ts`) gets two new values:
  - `upload_receipt`: attempt pending, no receipt.
  - `awaiting_verification`: receipt uploaded, not reviewed.
  - Existing `retry_payment` follows a rejection.

### 6.4 State table

| Purchase / attempt state | Client sees | Owner sees | Slot |
|---|---|---|---|
| Created, no attempt | Payment page | Bookings → Awaiting payment | Held until `expiresAt` |
| Attempt pending, no receipt | QR + upload | Awaiting payment | Held until `expiresAt` |
| Receipt uploaded | "Confirmed within 1–2 hours" | **To verify** (top of list) | Held until review deadline |
| Approved | "Confirmation in progress" → "Confirmed" | Confirmed + Calendar/Meet status | Booked |
| Rejected | Reason + "Upload a new receipt" | Rejected (history) | Held until `expiresAt` (if still valid) |
| Expired without receipt | "Hold expired, book again" | Expired | Released |
| Approved after slot lost | "We'll contact you" | **Needs resolution** (existing path) | — |

### 6.5 Holds and expiry
- Initial hold: `policy.unpaidMinutes = 30` (decision D8).
- **When a receipt is uploaded, the hold extends to `uploadedAt + reviewWindowMinutes`** (default 24 h). The expiry sweep must not release a purchase whose latest attempt has an unreviewed receipt.
- Late approval: if the owner approves after the slot was released or taken, the existing "verified payment cannot be matched" path flags **Needs resolution**. The owner then reschedules from the Owner Area.

### 6.6 Receipt storage
- Store receipt bytes in a private MongoDB collection `paymentReceipts`: `{ _id: fileId, purchaseId, attemptId, contentType, size, sha256, data: Binary, createdAt, deleteAfter }`. Max 5 MB, well under BSON's 16 MB limit. This needs no new infrastructure.
- Read-only for staff via `GET /api/booking/staff/purchases/:id/attempts/:attemptId/receipt`. Headers: `Content-Disposition: inline`, `X-Content-Type-Options: nosniff`, `Cache-Control: private, no-store`, and a `Content-Security-Policy: sandbox` header for PDFs.
- Clients cannot download receipts back (not needed).
- Retention: decision D9. Default: delete receipt bytes 180 days after review and keep the metadata and decision.
- Never log file contents or UTR values.

### 6.7 API endpoints (new)

| Method | Path | Who | Purpose |
|---|---|---|---|
| POST | `/api/booking/purchases/:id/manual-payment` | client (owner of purchase) | Start the attempt and return QR details |
| POST | `/api/booking/purchases/:id/attempts/:attemptId/receipt` | client | Upload the receipt (multipart, 5 MB limit at the parser) |
| POST | `/api/booking/purchases/:id/intake` | client (owner of purchase) | Attach the submitted Client Onboarding Form `{ intakeId, receiptToken }` (§6.1) |
| GET | `/api/booking/staff/purchases?status=to_verify` | staff | Verification queue (extends the existing list) |
| GET | `/api/booking/staff/purchases/:id/attempts/:attemptId/receipt` | staff | View the receipt |
| POST | `/api/booking/staff/purchases/:id/attempts/:attemptId/review` | staff | `{ decision: 'approve' \| 'reject', reason? }` |
| GET | `/api/ruhmaya/payment-settings` | public | UPI ID, payee name, QR image URL |
| PUT | `/api/ruhmaya/staff/payment-settings` | staff (`service:edit`) | Update UPI ID, payee name, QR image |

Rate limit receipt uploads per purchase (e.g. 10/hour) and per IP.

### 6.8 Emails (existing `email.ts` delivery tracking)

| Trigger | To | Subject (draft) | Content |
|---|---|---|---|
| Receipt uploaded | Client | We've received your payment receipt | Offer, format, date/time, "confirmed in the next 1–2 hours" |
| Receipt uploaded | Owner (`ruhmaya.life@gmail.com`) | Payment receipt to verify – RM-XXXXXX | Client, offer, amount, link to Owner Area booking |
| Approved + confirmed | Client | Your RUHMAYA session is confirmed | Date/time IST, **Meet link (Online)** or **address + directions (In-Person)**, calendar invite |
| Approved + confirmed | Owner | Session confirmed – client name, date/time | Same details + Meet link. The client asked that the Google Meet message goes "to them also, and to me". The owner is also an attendee on the calendar event. |
| Rejected | Client | Action needed for your RUHMAYA booking | Reason, link to upload again, hold time remaining |
| 24 hours before each session | Client | Reminder: your RUHMAYA session is tomorrow | Date/time IST, Meet link or address, onboarding form link if still pending. |
| 1 hour before each session | Client | Reminder: your RUHMAYA session starts in 1 hour | Date/time IST, Meet link (Online) or address (In-Person). |

- **Two reminders per session: 24 hours and 1 hour before** (decided, D15). For Self Discovery, each of the 4 sessions gets both.
- **Small change to the existing reminder code** (it supports one reminder time today):
  - `server/src/booking/contracts.ts`: `reminderBeforeMinutes?: number` → `reminderBeforeMinutes?: number[]`, set to `[1440, 60]`.
  - `server/src/booking/index.ts`: validation becomes "1–3 unique whole numbers, each 1 to 180 × 1440".
  - `server/src/booking/email.ts` `queueNotice()`: for `kind === 'reminder'`, loop over the offsets. Add the offset to the email id hash (`['booking', session._id, session.revision, kind, recipientKey, before]`) so the two reminders are separate emails, and pass `reminderBeforeMinutes` in the notice so the template can say "tomorrow" or "in 1 hour".
  - **Skip a reminder whose time has already passed** (today the code sends it at once). Example: a session confirmed 3 hours before it starts gets only the 1-hour reminder; one confirmed 30 minutes before gets none (the confirmation email is enough).
  - Rescheduling already bumps `session.revision`, so the old reminders are cancelled and new ones are queued; cancellation removes them (existing behaviour, keep the tests).
- All email text is simple English and is approved by the client before launch.

Email delivery failures are already shown in the Owner Area. A failed email never blocks confirmation.

### 6.9 Session hours (decided)

- **Monday to Friday, 12 pm to 5 pm IST, 5 sessions a day.** No sessions on Saturday or Sunday.
- Session start times: **12:00, 1:00, 2:00, 3:00 and 4:00 pm**. Each session is 45 minutes, which leaves 15 minutes between sessions. The last one ends at 4:45 pm.
- **No code change:** this is the existing business schedule (`server/src/booking/availability.ts`, record `schedule/business`), set to:
  ```json
  { "zone": "Asia/Kolkata", "stepMinutes": 60,
    "hours": [
      { "weekday": 1, "startMinute": 720, "endMinute": 1020 },
      { "weekday": 2, "startMinute": 720, "endMinute": 1020 },
      { "weekday": 3, "startMinute": 720, "endMinute": 1020 },
      { "weekday": 4, "startMinute": 720, "endMinute": 1020 },
      { "weekday": 5, "startMinute": 720, "endMinute": 1020 }
    ] }
  ```
  (`weekday` 0 = Sunday, so 1–5 = Monday to Friday; `720` = 12:00, `1020` = 17:00.) With a 60-minute step and one owner, the slot checks already allow at most 5 sessions a day, and Online and In-Person share the same 5 slots, so the owner is never double-booked.
- Keep the existing `noticeMinutes` and `horizonDays` unless the client asks otherwise.
- Self Discovery: all 4 weekly sessions use the same hours.
- The owner can still block days (holidays, leave) with the existing instructor `blocked` list.

### 6.10 Acceptance
- [ ] A Clarity Online booking goes end to end: slot → QR → upload → Client Onboarding Form → owner approve → confirmed email with Meet link → calendar event.
- [ ] A client who skips the form still gets confirmed; the owner sees "Form pending", and the confirmation email and reminder carry the form link. A client with a form already on file is not asked again.
- [ ] In-Person booking: confirmation contains the address and no Meet link, and the calendar event has no conference.
- [ ] Self Discovery: 4 weekly slots held, one payment of ₹3,999, all 4 confirmed on approval.
- [ ] The hold does not expire while a receipt is awaiting review. It does expire if no receipt arrives.
- [ ] The slot picker shows only Mon–Fri 12:00, 1:00, 2:00, 3:00 and 4:00 pm (IST); a booked slot disappears for both Online and In-Person.
- [ ] Reject → client re-uploads → approve works. A double-click on approve confirms once.
- [ ] Spoofed file (HTML renamed `.png`) → 422. A 6 MB file is rejected before it is stored.
- [ ] Another client cannot upload to, or view, someone else's purchase (403).

---

## 7. Owner Area

### 7.1 Bookings (extend `StaffBookings.tsx`)
- **Tabs/filters:** To verify (count badge) · Awaiting payment · Confirmed · Needs resolution · Expired/Cancelled · All. The default tab is **To verify** when it is non-empty.
- **List columns:** Reference (RM-XXXXXX), client name (Q1), offer, **format** badge (Online / In-Person), first session date/time (IST), amount, status, receipt uploaded ago ("35 min ago"; amber after 60 min, red after 120 min, so the 1–2 hour promise stays visible).
- **Booking detail:**
  - Client: name, sign-in email, Q4 contact, link to the full Client Onboarding Form.
  - Offer, format, price paid, session(s) with status.
  - **Receipt viewer:** image inline / PDF in a sandboxed frame. UTR, uploaded time, SHA-256 short hash (helps spot duplicate receipts; warn if the same hash exists on another purchase).
  - Expected amount and reference shown next to the receipt, for comparison.
  - **Approve** (primary) and **Reject** (needs a reason; preset reasons: "Amount does not match", "Receipt unclear", "Payment not received", Other).
  - After approval: Calendar event and Meet status (existing), email delivery status (existing).
  - Notes field for the owner (refunds handled offline, etc.).
- Reschedule/cancel stays on the existing Booking actions.

### 7.2 Services (extend the existing service settings page)
- Six offer rows grouped by programme, each with an editable price (INR) and description. Copy on the public cards stays static per §4.1. Only the price comes from here.

### 7.3 Payment settings (new small page)
- UPI ID, payee name, QR image upload (PNG/JPEG ≤ 2 MB, stored like receipts in a `paymentSettings` record), preview.
- Validation: UPI ID pattern `^[\w.\-]{2,}@[a-zA-Z]{2,}$`.
- Payment pages show "Payments are temporarily unavailable, please contact us" until a QR is configured.

### 7.4 Onboarding Forms (rename of "Intakes")
- Same existing list/detail; the title becomes "Client Onboarding Forms". The detail renders the four section headings and the ratings as a compact 1–10 bar.

### 7.5 Acceptance
- [ ] The owner can verify a receipt, approve it, and see the confirmation complete without leaving the booking detail page.
- [ ] Only signed-in staff can reach any Owner Area page or receipt URL.

---

## 8. Cross-cutting requirements

- **Accessibility:** WCAG 2.2 AA. Labelled fields, error text linked with `aria-describedby`, status changes announced (`role="status"`), headings in order, 44×44px touch targets.
- **Performance:** fonts self-hosted with `font-display: swap` (Playfair Display, Inter). Images optimised. No layout shift from late-loading prices (reserve the space).
- **SEO:** per-page titles/descriptions, canonical URLs, `sitemap.xml` and `robots.txt` (disallow `/owner`, `/staff`, `/booking`, `/onboarding`), FAQPage JSON-LD, LocalBusiness JSON-LD with the address once supplied.
- **Security:** CSRF protection on the existing session cookies for all new POST/PUT routes. Upload size limit enforced at the parser. No private data in logs. Owner routes stay behind staff auth.
- **Time zone:** all dates shown in IST (`Asia/Kolkata`) with the "IST" label (existing `timezone.ts`).
- **Analytics** (if enabled): page views and booking-step events only. Never onboarding answers, receipts, or Reflection Room content.

---

## 9. Testing

| Layer | Tests |
|---|---|
| Server unit | Catalogue offers + migration idempotency; manual payment `startManual` / `submitReceipt` / `reviewReceipt`; magic-byte validation; hold extension and expiry sweep; repeated and conflicting reviews; access checks |
| Server integration | Full flow with an in-memory Mongo and a fake Calendar: approve → confirmation queue → calendar/Meet/email; reject → re-upload → approve; late approval → needs resolution |
| Client | Offerings snapshot (exact text); price formatting `en-IN`; onboarding "up to three" limits; payment page states per `nextAction`; nav drawer keyboard behaviour |
| Manual QA | Real UPI payment of ₹1 on staging with a test QR; mobile Safari + Chrome Android; screen reader pass on the onboarding form and offerings |

Run `npm run check` and `npm test` (root) before each PR.

---

## 10. Delivery order (issues / PRs)

| # | Work item | Depends on | Size |
|---|---|---|---|
| 1 | Offers model: catalogue six offers, `format`, migration, booking `online` from format, Self Discovery duration (D13) + programme policy | — | M |
| 2 | Shared layout: header with logo, mobile drawer, footer (Appendix A.10), page blocks (§2), routes + redirects, "Our Concepts" removed from nav | — | M |
| 3 | Session Offerings component (exact copy, visual spec) on landing + `/services` | 1, 2 | S |
| 4 | Home landing page restructure (§3.1): hero edits, Welcome text, philosophy banner, still life, About Me teaser | 2, 3 + photo | S |
| 5 | About Me ("My Story" layout), Our Story + Philosophy, Why Ruhmaya, How We Work pages; content modules copied from Appendix A; snapshot test per page | 2 | M |
| 6 | FAQ (accordion + JSON-LD) and Contact (reuse enquiry, interest select, phone + Instagram) | 2 | S |
| 7 | Client Onboarding Form rename + v3 + validation check + **Contact Number fix (10-digit mobile)** (§5) | 1 | S |
| 8 | Manual UPI payment server: attempt, receipt storage, review, hold extension, endpoints | 1 | L |
| 9 | Booking page offer details + format switch (§4.7), payment page + result states (client) | 8 | M |
| 10 | Owner Area: verification queue, receipt viewer, approve/reject, payment settings, offer prices | 8 | M |
| 11 | Emails (6 templates + owner copy) and two reminders (24 h + 1 h) via `reminderBeforeMinutes: [1440, 60]` (D15) | 8 | S |
| 12 | SEO, sitemap, performance pass, accessibility pass, staging QA with real ₹1 UPI | all | M |
| 13 | Client review on staging: she signs off About Me, Home and all functional (non-client) text | all | S |

Items 1–2 can run in parallel. Most page text is already supplied (Appendix A), so 5–6 are no longer blocked on content; only photos, address, hours, and FAQ answers remain.

---

## 11. Decisions needed

| # | Decision | Recommendation |
|---|---|---|
| D1 | Card 2 (Self Discovery) has no price rows. How does a visitor pick a format? | Make the words "Online" and "In-Person" in the existing bullet into links. No text change. |
| D2 | Card 1 says "Ruhmaya Client Intake Form." but the form is now named "Client Onboarding Form". | Keep the image text exactly (as instructed); name the form page "Client Onboarding Form". Confirm with the client. |
| D3 | Progress update form. | ✅ **Decided:** removed. No progress update form. Progress needs the Client Onboarding Form only if the client has none on file; anyone signed in can book it. |
| D4 | "Other" in Q3/Q5 has no text box ("only these fields"). | Keep it as is. |
| D5 | The current form has a consent checkbox that is not in the supplied fields. | Keep one required acknowledgement under the disclaimer ("I have read the disclaimer above"), for data-protection consent. Remove it only if the client explicitly declines. |
| D6 | Make the UTR / transaction ID required? | Optional. The receipt image is the evidence. |
| D7 | "Confirmed within 1–2 hours" for uploads outside working hours (Mon–Fri, 12 pm to 5 pm). | Keep the 1–2 hours message. For uploads outside working hours, add one line under it: "Our working hours are Monday to Friday, 12 pm to 5 pm." The owner gets the receipt email immediately either way. |
| D8 | Unpaid hold length before a receipt is uploaded. | 30 minutes. |
| D9 | Receipt retention. | Delete the image 180 days after review; keep the decision record. |
| D10 | Cancellation / refund policy text (FAQ + emails). | ⏳ **Pending** (see §12). Until supplied: no refund/cancellation text on the site or in emails, and the FAQ refund question stays hidden. |
| D11 | Contact details. | ✅ **Decided:** WhatsApp only on 9185140062 (no call link); Instagram Ruhmaya.life; domain ruhmaya.life; business email `ruhmaya.life@gmail.com` for now. Working hours decided (§6.9). **Pending:** in-person address. |
| D12 | **Booking order.** | ✅ **Decided:** offer + format → slot (held) → pay by QR + upload receipt → Client Onboarding Form → owner approves → confirmation + Meet + reminders (§6.1). |
| D13 | **Session length and fees.** The Self-Discovery PDF says 60 minutes; the final offerings image says 45. | ✅ **Decided:** follow the final image: 45 minutes for every session and the image prices. PDF lines that conflict with the image are not shown (§4.7, Appendix A.12/A.13). |
| D14 | "My Story" ends with "RUHMAYA.COM"; the domain is ruhmaya.life. | ✅ **Decided:** show "RUHMAYA.LIFE" (the only approved change to client text). |
| D15 | Reminder timing. | ✅ **Decided:** two reminders, 24 hours and 1 hour before each session (§6.8). |
| D16 | Concepts content and the footer's "Personal Growth" link. | ✅ **Decided:** no. Neither is used. |
| D17 | Top bar "✦ A JOURNEY BACK TO YOURSELF ✦". | ✅ **Decided:** yes, keep it on every public page (§1.2). |

---

## 12. Content checklist

**Already supplied (in Appendix A, use word for word):** hero, Welcome text, About Me / My Story, Our Story, The Ruhmaya Philosophy, Why RUHMAYA, How we work, Reflection Room, footer, 3 FAQ items, Contact headings, the session offerings image, Self-Discovery and Progress details, the Client Onboarding Form (the 20-question version pasted by you; the 22/11 PDF in the chat is the older 19-question version, so **do not use it**).

### Pending (still needed from the client)
- [ ] Logo files (SVG or transparent PNG ≥ 600px) and favicon. She sent the logo by email on 29/10; check the inbox before asking again.
- [ ] Realistic (not AI) photo of an Indian woman for the philosophy banner and hero
- [ ] Still-life image in original resolution
- [ ] Original high-resolution portrait for About Me
- [ ] **Refund and cancellation policy** (D10)
- [ ] FAQ answers for booking/payment questions; replacement text for "How do I begin?"
- [ ] In-person address (D11)
- [ ] Payment: UPI ID, payee name, QR image
- [ ] Per-page SEO titles and descriptions (optional; derived from her text if not supplied)

---

## Appendix A. Client-supplied copy (verbatim, do not edit)

Copy each block exactly. Text inside the code fences is the client's. Notes outside the fences are ours. Short eyebrow lines (e.g. "The meaning", "How we work", "Explore") are displayed in spaced capitals by CSS (`text-transform: uppercase`), as in the client's screenshots; the stored text keeps the casing below. Line breaks inside a paragraph may reflow on screen; words, punctuation, capitals and paragraph order may not change.

### A.1 Hero (Home)

Source: client's preview HTML + her annotated screenshot (29/10). Eyebrow "A JOURNEY BACK TO YOURSELF" is cut.

```text
Come Back to Yourself.

There is more to you than the roles you play, the patterns you repeat, and the expectations you carry. RUHMAYA helps you pause, understand your inner world, and choose how you want to move forward.
```

Buttons (client's labels): `How we work` · `Start your Healing Journey with Ruhmaya`
Philosophy banner button (client's label): `The Ruhmaya Philosophy`

### A.2 Welcome (Home)

Source: client, 13/12.

```text
Welcome to Ruhmaya – Come Back to Yourself.

Ruhmaya is a space for self-discovery and personal transformation, where we use the understanding of neuroscience and emotional awareness to help you recognise your thought patterns, understand emotional triggers and work through the beliefs and experiences that may be holding you back.

Through guided conversations, practical techniques, EFT tapping and mindful practices, we help you build self-confidence, emotional balance, and a deeper understanding of yourself.

The goal is simple: To help you move from living on autopilot to consciously creating a life that feels happier, healthier and more fulfilling.
```

### A.3 About Me ("My Story")

Source: client's "My Story" design (image, 29/10; re-confirmed 10/12). Bold in her design: "Snnehaa Johri" and "Ruhmaya".

```text
RUHMAYA

My Story

Hi, I’m Snnehaa Johri.
My journey has been a beautiful mix of love, learning, challenges, and deep transformation.

I got married at 19 and became a mother at 21 with my first daughter, and at 25 with my second daughter. I have lived in a joint family, where life taught me the true meaning of relationships, adjustment, patience, and strength from a young age.

In my early 30s, I faced several health challenges like vertigo, migraines, trigeminal neuralgia, varicose veins, and a lot of stress. There were times when I had to miss family functions, flights, and celebrations because my health just didn’t support me.

Those years were not easy, but they became my biggest teachers. They made me realise how deeply our mind, emotions, and body are connected. They also gave me the push to slow down, heal, rebuild, and rediscover myself from within.

Today, through Ruhmaya, I intend to guide women on their own journey of healing, self-discovery, and personal growth, helping them build confidence, emotional freedom, and a life they truly love.

HEAL. RISE. REDISCOVER.
YOUR JOURNEY STARTS HERE.
```

Bottom line (her design says "RUHMAYA.COM"; shown as the domain we own, decided D14):

```text
RUHMAYA.LIFE
```

### A.4 Our Story

Source: client, 29/10.

```text
OUR STORY

A journey back to yourself.

RUHMAYA was born from a simple belief: while we spend so much of our lives caring for others and meeting expectations, we must also learn to care for ourselves.

My own journey through life, relationships, responsibilities and personal challenges helped me realise how easily a woman can lose touch with her own needs, confidence and dreams while trying to be everything for everyone.

I began to understand that growth is not always about becoming someone new. Sometimes, it is about reconnecting with the person we have always been beneath the expectations, self-doubt and everyday pressures.

That understanding became the heart of RUHMAYA.

RUHMAYA is a space created to help women build greater self-awareness, emotional understanding, self-worth and healthier everyday habits. Through reflection, simple practices and mindful guidance, we encourage women to understand themselves better and make choices that feel more aligned with who they are.

We believe that meaningful change does not have to happen all at once. It can begin with one honest realisation, one kinder thought, one healthy boundary or one small promise you keep to yourself.

Because coming back to yourself is not about changing who you are. It is about learning to understand, value and nurture your inner true self.

RUHMAYA
Come Back to Yourself
By Snnehaa Johri.
```

### A.5 Why RUHMAYA

Source: client's preview HTML (29/10).

```text
Why RUHMAYA
Meet yourself beyond the noise.

Life teaches us how to perform, provide, achieve and keep going. Sometimes, in the process, we lose touch with what we feel, need and believe.

RUHMAYA offers a grounded way to return to yourself — through reflection, emotional awareness, self-trust and everyday practices that help you move from automatic reactions to intentional choices.
```
Link: `Discover our story →`

```text
The RUHMAYA approach
Awareness is the beginning.
Choice is the turning point.

Simple frameworks. Honest reflection. Small actions that can make personal growth feel possible in real life.

01
Understand your patterns
Notice what repeats, what activates you, and what you may have learned to believe about yourself.

02
Reconnect with your needs
Make space for your feelings, values, boundaries and voice — without judging yourself for having them.

03
Choose a new response
Practise a pause, make one conscious choice and build evidence that you can trust yourself.
```

```text
A reminder for your journey
You do not need to become someone else. You can come back to yourself.
Begin with awareness. Meet yourself with compassion. Take the next step with intention.
```
Link: `Start a conversation` → `/contact`

The preview's concepts content ("Explore your inner world" and the five concepts) is not used (decided, D16).

### A.6 The Ruhmaya Philosophy

Source: client's "Content 1" and "Content 2 for 'The Ruhmaya Philosophy'" (29/10) and the preview HTML. "yourself." in the first heading is italic.

```text
The journey back to yourself.
RUHMAYA is built around a simple belief: self-understanding creates room for more intentional living.

The meaning
Beyond the roles. Beneath the noise.

RUHMAYA is a personal-development space for people who want to understand their inner patterns, reconnect with their own voice and practise choices that feel aligned with who they are.

Our approach brings together guided reflection, practical tools and small exercises. The aim is not perfection or reinvention overnight — it is a more honest relationship with yourself, built one moment at a time.

What guides us
Our values, in practice.

Awareness
Notice what is happening without rushing to judge or fix it.

Self-compassion
Meet your learning edges with honesty and kindness.

Intentional choice
Choose the next useful step, even when it is small.
```

### A.7 How we work

Source: client's "How we work 1, 2, 3" (29/10) and the preview HTML. "everyday action." in the heading is italic.

```text
How we work
From awareness to everyday action.
RUHMAYA translates self-discovery into clear, practical steps that can fit into real life.

The journey
A gentle structure for meaningful change.

01
Notice
Recognise the pattern, moment or feeling that needs attention.

02
Name
Put words to the emotion, need, belief or expectation.

03
Pause
Create a little space before reacting automatically.

04
Choose
Identify one response that reflects your values and needs.

05
Reflect
Notice what you learned and what you want to practise next.

Who it may support
For those ready to understand themselves a little better.

Explore these tools if you want to recognise recurring patterns, respond more thoughtfully to emotional moments, strengthen boundaries, reconnect with your values or build consistency through small commitments.

A grounded note
Growth at your pace.

Every person’s experience is different. RUHMAYA's frameworks are personal-development and reflection tools, not a diagnosis or a replacement for mental-health treatment. Professional support is important when you need it.
```

### A.8 FAQs

Source: client's preview HTML. Items 1, 2 and 4 are used verbatim. Items 3 and 5 are prototype text and need replacement (§3.6).

```text
Frequently asked questions.
Helpful details about RUHMAYA and its reflective approach.

What is RUHMAYA?
RUHMAYA is a self-discovery and personal-development brand focused on self-awareness, reflection, emotional clarity and intentional choices.

What topics does RUHMAYA explore?
The public website introduces themes such as emotional awareness, mindful living, healthy boundaries, values, purpose and everyday personal growth. Guided methods may be shared in the appropriate setting.

Is this therapy or medical advice?
No. The concepts are presented as personal-development tools, not diagnosis or treatment. They do not replace qualified mental-health care.
```

Not usable as-is: "How do I begin?" (old enquiry-only answer) · "Does the contact form send my message?" (prototype note).

### A.9 Reflection Room

Source: client, 29/10. Already implemented in `client/src/modules/aladin/reflection-copy.ts` / `ReflectionRoom.tsx`; snapshot-test against this.

```text
THE RUHMAYA REFLECTION ROOM

A quiet, personal space where you can pause, understand what is happening within yourself and take a small step towards them.

Pause. Reflect. Reconnect. Begin again.

01. ARRIVE AS YOU ARE

Before you begin, give yourself a moment.

Put aside the roles you play, the expectations you carry and the things you still need to do.

For these few moments, you don’t have to be the perfect parent, partner, professional, friend or caretaker.

You are allowed to simply be you.

Your reflection:

● What am I feeling right now?
● What has been occupying most of my mind lately?
● What would it feel like to give myself a few moments of undivided attention?

Button: I AM READY TO REFLECT

02. LISTEN WITHIN

What is happening beneath the surface?

We often move through our days responding to situations, meeting expectations and carrying on with responsibilities. In the process, we may forget to ask ourselves what we are actually experiencing.

This is your invitation to listen without immediately trying to fix, explain or dismiss what you discover.

Choose what feels closest to you today:

● I feel overwhelmed.
● I feel disconnected from myself.
● I feel emotionally tired.
● I am looking for clarity.
● I feel ready for a new beginning.
● I am not sure what I feel, and that is okay.

03. UNDERSTAND YOURSELF WITH KINDNESS

You can acknowledge your patterns without becoming your patterns.

Sometimes we react before we understand what has affected us. We may say yes when we mean no, remain silent when something matters to us, or judge ourselves for not meeting expectations.

Noticing these moments is not about blaming yourself. It is an opportunity to understand yourself with greater compassion.

04. RETURN TO YOUR OWN VOICE

Somewhere beneath the noise, your needs matter too.

The opinions of others, social expectations and the desire to keep everyone happy can sometimes make it difficult to hear our own preferences.

This space invites you to consider what feels meaningful and right for you, while remaining respectful of the people around you.

05. THE MIRROR MOMENT

Meet yourself with the kindness you so freely offer others.

If you feel comfortable, look into a mirror. Take a moment to notice yourself without searching for something to correct.

You are more than your appearance, your achievements, your responsibilities or the approval you receive from others.

You are a person worthy of care, respect and understanding — including from yourself.

06. WRITE WHAT YOU NEED TO HEAR

Let your thoughts have a place to land.

You do not need beautiful words, perfect sentences or a complete explanation. Write what comes naturally. You can keep it brief.

07. CHOOSE ONE SMALL STEP

Awareness becomes meaningful when we bring it into everyday life.

You don’t need to transform your entire life in one day. Sometimes, a small and thoughtful choice is a meaningful place to begin.

08. CLOSE WITH GRATITUDE

Before you return to the world, acknowledge yourself.

You made space to pause. You gave yourself an opportunity to notice what was happening within you.

Perhaps something became clearer. Perhaps you found a question you are not ready to answer. Perhaps you simply gave yourself a moment of quiet.
```

### A.10 Footer

Source: client's preview (screenshot + HTML). "Personal Growth" is removed from Explore (decided, D16).

Top bar (every public page, decided D17):

```text
✦ A JOURNEY BACK TO YOURSELF ✦
```

Footer:

```text
A journey back to yourself through self-awareness, emotional clarity and intentional living.

Explore
Our Story
How We Work
Reflection Room

Connect
FAQs
Contact

Come Back to Yourself.

© 2026 RUHMAYA. All rights reserved.
Self-awareness · Healing · Becoming
```

### A.11 Contact

Source: client's preview HTML (prototype-only lines excluded) + contact details from the chat (22/11, 30/11, 13/12).

```text
Connect with RUHMAYA
Your next step can begin with a conversation.
Share what you would like to explore. Begin wherever you are.

Reach out
There is space for your story.
For enquiries about the signature frameworks, guided reflection, workshops or collaborations, use the form to start a conversation.
```

Form labels: `Your name` · `Email address` · `I am interested in` · `Your message` · button `Send an enquiry`
"I am interested in" options: `Self-discovery journey` · `Signature concepts` · `Workshop or group session` · `Collaboration` · `General enquiry`

Contact details:
- WhatsApp only: `9185140062` (no calls, decided D11)
- Instagram: `Ruhmaya.life`
- Domain: `ruhmaya.life`
- Email: `ruhmaya.life@gmail.com` (business email for now, decided D11)

### A.12 Self-Discovery programme details

Source: client PDF "Website details for Ruhmaya self-discovery session" (22/11). The line marked ✂ is **not shown**: it conflicts with the final offerings image (45 minutes), decided D13.

```text
RUHMAYA SELF-DISCOVERY PROGRAMME

Description:
A personalised four-week programme designed to help individuals understand their emotions, thoughts, behavioural patterns, limiting beliefs, strengths, and areas of personal growth through guided conversations and self-reflection.

Programme Duration: 4 Weeks

Number of Sessions: 4 individual sessions (1 per week)

✂ Individual Session Duration: 60 minutes

Programme Fee: ₹3,999 (complete four-week programme)

Intake Requirement: Mandatory completion of the Ruhmaya Client Intake Form before the first session.

Session Structure:
● Week 1: Understanding Yourself
● Week 2: Understanding Emotional Patterns
● Week 3: Reconnecting With Yourself
● Week 4: Moving Forward With Intention

Session Includes:
● Personalised one-to-one guidance.
● Emotional awareness and self-reflection exercises.
● Journaling and practical activities.
● Personal growth exercises.
● Final progress review and action plan.

Disclaimer: This programme offers personal development and well-being support. It is not a substitute for clinical therapy, psychological assessment, or medical treatment.
```

### A.13 Progress session details

Source: client PDF "Website designing details for Ruhmaya progress session" (22/11). Lines marked ✂ are **not shown**: "Session Fee" because ₹1,199 is only the Online price and the final offerings image has ₹1,400 for In-Person (D13); "Intake Requirement" because the progress update form is removed (D3).

```text
RUHMAYA PROGRESS SESSION

Description:
A personalised one-to-one follow-up session designed to review client progress, address ongoing challenges, understand recurring emotional patterns, and strengthen positive changes through guided conversations and practical exercises.

Session Duration: 45 minutes

Session Count: One individual session per booking.

✂ Session Fee: ₹1,199 per session.

Session Includes:
● Progress review.
● Emotional check-in.
● Identification of ongoing challenges and triggers.
● Guided reflection and practical exercises.
● Personalised action steps.

✂ Intake Requirement: Short progress update form to be completed before the session.

Eligibility: Primarily for existing Ruhmaya clients who have completed an initial consultation or programme.

Disclaimer: This service offers personal development and well-being support. It is not clinical therapy or medical treatment.
```

### A.14 Session offerings and Client Onboarding Form

- Session offerings: §4.2 is the verbatim copy of the approved offerings image.
- Client Onboarding Form: the 20-question text you pasted (it adds Q10 "What do you feel is stopping you…", per the client's 06/12 revision) is the source; `server/src/ruhmaya/intake-form.ts` already matches it. The client: "We need same questions and same options. No change in language." Only the form title changes to "Client Onboarding Form" (§5.1).

---

## Appendix B. Where each instruction came from

| Date | Source | What it settled |
|---|---|---|
| 29/10/26 | Group chat + `RUHMAYA_Mobile_Website_Preview_Final.html` | Baseline sequence and colours; hero edits; philosophy banner; "About me" after philosophy; Our Story text; Reflection Room text; How we work screens; "Start your healing session" tabs go to the 3 options and payment |
| 29/10/26 | Annotated screenshots | "Our Concepts" crossed out of the menu; "Your journey. Your becoming." removed; realistic, non-AI image of an Indian woman |
| 22/11/26 | Group chat | Self-Discovery and Progress PDFs; contact number 9185140062; Instagram Ruhmaya.life |
| 30/11/26 | Group chat | Domain ruhmaya.life bought; all three modules approved |
| 02/12/26 | Group chat | Theme preference: `arobix-pratiks-workspace.netlify.app/1/`; concepts are "around neuroscience" |
| 06/12/26 | Group chat | Intake form revised: Q10 added (20 questions); the enquiry form is the intake form |
| 10/12/26 | Group chat | In-Person Clarity ₹1,200; payment gateway later (Razorpay/Stripe); logo missing; About Me must be her text; same questions/options, no language change; mobile number limited to 8 digits; simple English; online/offline in Step 2 |
| 10/12/26 | Private chat | Fully functional in 2 weeks; site can start without a gateway, payment adjusted personally; client's booking flow (D12); Meet message to client and owner + reminders |
| 13/12/26 | Private chat | Welcome text (neuroscience, EFT tapping); ruhmaya.life@gmail.com created |
| 13/12/26 | Your decisions | Booking order slot → pay → form (D12); the three images are final and 45 minutes wins (D13); "RUHMAYA.LIFE" (D14); ruhmaya.life@gmail.com is the business email for now (D11) |
| 13/12/26 | Your decisions | WhatsApp only on 9185140062 (D11); reminders 24 h and 1 h before (D15); no concepts content and no "Personal Growth" link (D16); keep the top bar (D17) |
| 13/12/26 | Your decisions | Session hours Mon–Fri 12 pm to 5 pm, 5 sessions a day (§6.9); progress update form removed (D3); refund/cancellation policy pending (D10) |
