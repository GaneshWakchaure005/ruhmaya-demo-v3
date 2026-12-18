# RUHMAYA → Module responsibilities

The three SOW modules define what RUHMAYA delivers. The API server, MongoDB, and access controls provide the foundation for the three modules. Brainer, Aladin, User Context, and R2 Store are shared components. Booking, Payments, and Email own their respective actions so the website, staff, and agents use the same validation and status rules.

## Project Foundations

### API Server → Run the backend and expose feature endpoints

- **Existing setup** → Reuse the Express and React workspaces, environment configuration, local startup, and Brainer health endpoint. Add RUHMAYA endpoints and any application readiness checks alongside the features they serve.
- **API conventions** → Follow the existing validation, error handling, and logging patterns. Keep private client data and credentials out of operational logs.
- **External callbacks** → Provide server endpoints for provider callbacks where needed. Verify callbacks before routing them to the owning feature for processing.

### MongoDB → Connect the server and persist application records

- **Shared database** → Use one MongoDB database per environment for RUHMAYA and Brainer. Both use `MONGODB_URI` and the application database name. Brainer creates its ten `brainer_` collections alongside RUHMAYA collections. Reuse the existing connection lifecycle and readiness patterns for RUHMAYA feature persistence.
- **Data conventions** → Establish stable record identifiers and conventions for links across features. Define collections, validation, and indexes alongside the features that own their records.

### Identity and Access → Authorise staff, client, and agent actions

- **Staff sign-in** → Establish staff authentication and server-side permissions for the owner area and private records.
- **Client access** → Enforce client access to their own records once the client sign-in and permissions model is approved.
- **Agent permissions** → Check the permissions of the staff member, client, or approved workflow on each request for private data or an action.

## Module 1 → Premium Website Development

### 1. Public Website → Present the brand and guide visitors to a session

- **Home and navigation** → Build the responsive experience around **“Come Back to Yourself.”** Retain the approved introduction, imagery, and calls to action for **“How we work”** and **“Start your Healing Journey with Ruhmaya.”** Provide clear navigation to offerings, FAQs, contact, and the Reflection Room.
- **Philosophy and founder** → Show the woman-focused philosophy image first and the still life second, followed by Snnehaa Johri’s approved portrait and biography. Explain the meaning of RUHMAYA and its themes of Awareness, Self-compassion, and Intentional choice.
- **Story and approach** → Publish **“Meet yourself beyond the noise”** and the complete **Our Story**, credited **“By Snnehaa Johri.”** Present the three foundations, five concepts, supplied practices, and closing reminder. Explain who the approach is for and the **Notice → Name → Pause → Choose → Reflect** process.
- **Offerings** → Show **Clarity at ₹999** for a 45-minute one-to-one session, **Self Discovery at ₹3,999** for four sessions over four weeks, and **Progress at ₹1,199**. Confirm Self Discovery session duration and the Progress duration, session count, eligibility, intake requirement, price basis, and public wording.
- **Visitor journey** → Give visitors direct access to all three offerings and guide them through service selection and the Module 2 booking flow in the approved order. Use labelled forms, visible prices, keyboard-operable controls, and layouts that work on phones, tablets, and desktops.

### 2. Reflection Room → Run the eight-stage private reflection experience

- **Guided flow** → Keep the supplied introduction, prompts, guidance, and closing copy. Start with **“I AM READY TO REFLECT”** and provide simple controls across all eight stages.

  1. **Arrive as you are** → Show the introduction and three reflection prompts.
  2. **Listen within** → Offer six emotional choices without scoring or diagnosis.
  3. **Understand yourself with kindness** → Present guidance on recognising patterns with compassion.
  4. **Return to your own voice** → Help visitors identify their needs and preferences.
  5. **The mirror moment** → Offer the optional exercise without requesting camera access or uploads.
  6. **Write what you need to hear** → Offer optional private writing.
  7. **Choose one small step** → Let visitors optionally write a next step.
  8. **Close with gratitude** → Show the complete supplied closing message.

- **Privacy** → Allow visitors to progress without answering. Keep answers and writing in temporary browser memory and clear them on refresh or close. Explain this beside the writing fields. Exclude reflection content from analytics, intake, client records, and AI processing.

### 3. Owner Area → Give authorised staff one place to manage operations

- **Staff access** → Require sign-in and enforce permissions for private client records and staff actions.
- **Service and appointment management** → Manage descriptions, prices, availability, bookings, cancellations, and rescheduling. Route appointment changes through Booking.
- **Operational view** → Show Module 2 intake, enquiries, payment status, calendar and Meet details, email delivery status, and eligible summaries. Show linked client history and workflow controls as Module 3 becomes available.
- **Release and handover** → Test public and private journeys, keyboard access, responsive layouts, and failure cases. Publish the approved site at the agreed address and hand over owner access, agreed files and assets, and operating guidance.

## Module 2 → Intake, Enquiries, Payments, Booking, Calendar, Meet, and Automatic Summaries

### 4. Intake and Enquiries → Validate submissions and route them to staff

- **Intake** → Provide forms for Clarity and Self Discovery. Confirm whether Progress requires one. Apply the approved questions, required fields, and consent wording.
- **Enquiry form** → Collect name, email address, area of interest, and message. Confirm receipt and route the enquiry to the approved business email and private owner area.
- **Submission handling** → Identify missing fields and preserve entered information when validation fails. Acknowledge accepted submissions and make delivery failures visible to staff without losing the submission.
- **Access and retention** → Limit intake and enquiry access to authorised staff. Apply the approved recipient, retention, and deletion rules.

### 5. Payments → Verify payments and update the linked booking

- **Payment initiation** → Send the selected offering and displayed amount to the agreed gateway. Link the payment attempt to its booking or programme purchase. Let the provider handle payment details.
- **Payment verification** → Store successful, pending, failed, and cancelled outcomes. Mark a booking paid only after provider verification. Handle repeated notices without creating duplicate confirmations.
- **Visitor status** → Show the outcome and the applicable next step, including retry where allowed. Apply the agreed collection timing, unpaid-booking rules, and cancellation and refund policy.

### 6. Booking → Own availability and appointment state

- **Availability** → Offer slots using the agreed working hours, appointment durations, time zone, minimum notice, and Calendar availability.
- **Slot confirmation** → Recheck availability before confirming and prevent conflicting confirmed appointments. If a selected slot becomes unavailable or a verified payment cannot be matched to a confirmed appointment, show the actual status and route the case for resolution.
- **Programme scheduling** → Link four Self Discovery appointments to one ₹3,999 purchase. Track each appointment and its status across the four-week programme. Apply the approved rules for arranging and changing the four sessions.
- **Appointment changes** → Apply the same policy to visitor, staff, and agent requests. Coordinate Calendar, Meet, and email updates after a confirmed reschedule or cancellation.

### 7. Google Calendar and Meet → Maintain the event and joining details

- **Calendar events** → Create one event per confirmed session on RUHMAYA’s calendar. Use calendar availability when offering slots and update the linked event when the appointment changes.
- **Meet links** → Generate one joining link per confirmed online appointment and include it in visitor and staff session details and confirmation emails.
- **Failure handling** → Track event and meeting creation separately. Alert staff if either fails, retry without duplicating events, and show whether joining details were generated and sent.

### 8. Email → Deliver confirmations, reminders, and appointment changes

- **Transactional email** → Send visitor and staff confirmations when the applicable booking and payment requirements are met. Include the service, date, time, time zone, programme details where applicable, and joining instructions when available.
- **Reminders and changes** → Schedule reminders under the approved timing rules. Update or cancel pending reminders when appointments move or are cancelled. Send approved rescheduling and cancellation notices.
- **Delivery tracking** → Record send attempts and provider-reported status. Prevent duplicate messages when upstream events are retried, surface failures to staff, and keep email details consistent with the booking record.

### 9. Meeting Summaries → Attach key points and next steps to eligible sessions

- **Source material** → Obtain authorised notes or a transcript using the agreed process. If source material is unavailable, record the reason in the owner view.
- **Generation** → Have Aladin call Brainer, validate that the output includes key points and next steps, and link the result and `inferenceId` to the session.
- **Owner view** → Show the summary and its status to authorised staff. Keep a failed or incomplete generation visible as a status so staff can distinguish it from a completed summary.

## Module 3 → Autonomous Client Management

### 10. Meeting Recording → Record eligible sessions with participant consent

- **Consent and eligibility** → Start automatic recording only when the meeting is eligible and the required participants have consented. Track consent and recording status against the session.
- **Recording access** → Link completed recordings to the relevant session and apply approved access, retention, and deletion rules. Show missing consent or recording failure in the owner view.
- **Scope dependency** → Obtain client sign-off for recording and confirm the transcription method and provider requirements. The draft SOW excludes recording and transcription, and automatic summaries need an approved source of session material.

### 11. Private Chat → Connect each client with their instructor

- **Private thread** → Provide one-to-one website messaging between the client and their assigned instructor using the agreed access model.
- **Message access** → Verify permission when opening a thread, sending a message, or retrieving history. Link the thread to the stable `clientId`.
- **Send status** → Show whether a message was accepted or failed. Support retries without duplicating messages. Confirm response hours and any additional notification channels.

## Shared Technical Components

### 12. Brainer → Run and log every AI inference

- **Existing SDK** → Reuse the inference runtime, attempt logging, usage and cost tracking, and payload capture. Implement RUHMAYA-specific request context, correlation, capture policy, and output checks in Aladin and its feature issues.
- **Single entry point** → Route model-backed visitor, client, and admin replies, meeting summaries, and AI-generated follow-ups through Brainer. Route transcription through Brainer if the approved process uses a model.
- **Input and model selection** → Accept the feature, `operationId`, `promptVersion`, input content or file references, expected output format, and authorised `clientId` or `sessionId` where applicable. Resolve the configured provider and model. Record the requested model and the provider and model that served each attempt.
- **Input and output logging** → Log every attempt, including failures and fallbacks. Store permitted inputs and outputs inline or as protected R2 references. Record the capture policy when only metadata may be retained. Exclude Reflection Room content.
- **Usage and cost** → Record available input, output, and cached tokens, plus audio duration where applicable. Store cost, currency, and whether the cost is provider-reported, estimated, or pending. Keep unknown costs pending.
- **Execution result** → Record the attempt ID, provider request ID, timestamps, latency, status, retry number, and error code. Validate the output against the expected format and return the result with its `inferenceId`.

### 13. Aladin → Decide and execute approved workflows

- **Visitor assistant** → Answer from approved RUHMAYA content and guide visitors to a suitable offering or booking step. Direct visitors to enquiry when the approved content does not answer the question.
- **Client agent** → Use the authenticated client’s permitted context to answer questions about their sessions, programme, and agreed next steps. Client access depends on the approved sign-in and permissions model.
- **Admin agent** → Let authorised staff retrieve session details, prepare follow-ups, and request scheduling actions within their permissions.
- **Meeting summary workflow** → Retrieve authorised source material, call Brainer, validate the response, and attach it to the session through the summary workflow. Show the reason when a source or generation is unavailable.
- **Routine automation** → Run agreed follow-up, reminder, scheduling, and record-update rules. Send actions through Booking, Email, or User Context so staff and agents use the same checks. Keep assistant guidance within approved RUHMAYA content and avoid automated counselling.
- **Staff override** → Record the trigger, rule version, action, result, and related inference IDs. Let staff pause or cancel pending actions. Recheck current booking state and override status before execution, and prevent a retried trigger from repeating a completed action.

### 14. User Context → Maintain one linked client history

- **Client record** → Link intake, bookings, payments, private chats, recordings, summaries, and follow-ups by stable `clientId`. Use `sessionId` for session-specific records and link the four programme appointments to the same purchase.
- **Programme history** → Show each Self Discovery appointment, date, status, summary, and pending next step.
- **Preferences and provenance** → Store explicitly provided preferences with their source and update time. Identify AI-generated observations as such.
- **Pre-session view** → Give the assigned instructor access to the relevant intake, previous summaries, and outstanding actions. Return only the fields the requesting staff member or agent may access.
- **Source ownership** → Keep references to the original records. Reflect payment corrections, reschedules, and summary corrections in client history without a second manual update.

### 15. R2 Store → Manage files, recordings, and large AI payloads

- **Existing storage module** → Reuse its storage operations, scoped grants, and signed downloads. Add RUHMAYA file metadata and client/session authorisation alongside the features that own those files.
- **Bucket configuration** → One private R2 bucket per environment can serve RUHMAYA files, recordings, and encrypted Brainer objects. Point `R2_BUCKET` and `R2_BRAINER_BUCKET` at the same bucket and scope retention rules to the relevant prefixes. Production Brainer can run without R2 when payload capture and prompt templates are unused.
- **File operations** → Provide one backend interface for upload, download, authorised temporary access, and deletion.
- **File metadata** → Track `fileId`, object key, purpose, owner, related client or session, content type, size, checksum, and retention date.
- **Private access** → Check the caller’s permissions before issuing a short-lived link. Keep recordings, transcripts, and inference payloads private.
- **Upload and deletion** → Mark files ready only after upload verification. Track failed uploads, remove abandoned objects, and apply the approved retention and deletion rules.

## Decisions to close before sign-off

- **Booking and payments** → Direct booking versus appointment requests, step order, service durations and eligibility, programme scheduling rules, availability settings, unpaid-booking rules, gateway, and cancellation and refund policy.
- **Meetings and communication** → Manual Meet links as an alternative, recording consent, approved summary sources, transcription provider, email senders and recipients, reminder timing, and additional notification channels.
- **Access and data** → Client login, staff and client permissions, intake and consent wording, retention and deletion, client-record exports, chat or WhatsApp alternatives, and response hours.
- **Public launch** → Final menu labels and Concepts placement, contact and social details, approved imagery and credential wording, language or device requirements, and the live address.

The draft SOW exclusions still apply. Any questionnaire alternative or recording and transcription scope change needs explicit client approval before it becomes a committed feature.

## GitHub issue backlog

**27 issues** across Module 1 (8), Module 2 (10), Module 3 (6), and shared work (3). Reuse the existing client and server setup, Brainer's MongoDB connection implementation, the Brainer SDK, and R2 Store. Each feature issue includes the endpoints, data models, and integration it needs.

Use these numbers to order the backlog. The **Depends on** column refers to other rows. Issues can run in parallel once their prerequisites are ready.

| Order | Area | GitHub issue | Depends on | Scope |
|---:|---|---|---|---|
| 01 | Shared | **Implement RUHMAYA identity and access controls** | — | Provide staff sign-in, protect the Owner Area and Brainer management routes, and enforce record-level access for authorised staff, clients, and agents. Client sign-in depends on the approved access model. |
| 02 | Module 1 | **Build the home page and responsive site navigation** | — | Implement the brand introduction, primary calls to action, shared navigation and footer, and responsive layouts. |
| 03 | Module 1 | **Build the Owner Area shell and service settings** | 01 | Use shared staff access controls, provide private navigation, and allow authorised staff to edit service descriptions and prices. |
| 04 | Module 1 | **Build the Philosophy and About Me pages** | 02 | Present the two approved images in order, the meaning and themes of RUHMAYA, and the founder portrait and biography. |
| 05 | Module 1 | **Build the Our Story and Approach pages** | 02 | Publish the full attributed story, three foundations, five concepts, supplied practices, and closing reminder. |
| 06 | Module 1 | **Build the eight-stage Reflection Room** | 02 | Include the approved prompts and guidance, let visitors skip answers, and clear temporary browser state on refresh or close. |
| 07 | Module 1 | **Build the FAQ and Contact pages** | 02 | Publish the approved FAQs and contact details. Make space on Contact for the Module 2 enquiry form. |
| 08 | Module 1 | **Build the How We Work and session offerings pages** | 02, 03 | Explain the five-step process, display all three offerings and prices, and link visitors into Module 2 booking. |
| 09 | Module 2 | **Build the client intake form** | 01, 03 | Support Clarity and Self Discovery, validate required fields and consent, confirm submission, and make records available to authorised staff. Add Progress intake if approved. |
| 10 | Module 2 | **Add the enquiry form to the Contact page** | 01, 07 | Collect name, email, area of interest, and message. Save the submission, acknowledge receipt, and deliver it to the approved business inbox. |
| 11 | Module 2 | **Build the booking and time-slot selection page** | 08, 09 | Apply availability and time-zone rules, recheck the slot before confirmation, and explain when it is no longer available. |
| 12 | Module 2 | **Build checkout and verified payment processing** | 11 | Start gateway checkout at the displayed price, verify callbacks against the linked booking or programme, and handle repeated notices without duplicate confirmations. |
| 13 | Module 2 | **Integrate Google Calendar and Google Meet** | 11 | Sync availability, maintain one event and joining link per confirmed online appointment, and surface integration failures to staff. |
| 14 | Module 2 | **Schedule the four Self Discovery sessions** | 12, 13 | Link four appointments to one ₹3,999 purchase and track each appointment under the agreed programme rules. |
| 15 | Module 2 | **Send confirmations, reminders, and booking updates** | 12, 13 | Deliver visitor and staff emails, track delivery, update scheduled reminders when appointments change, and prevent duplicate notices. |
| 16 | Module 2 | **Build the booking result page** | 12, 13 | Show the applicable payment and booking states, give clear next steps, and display joining details when available. |
| 17 | Module 2 | **Build the owner booking workspace** | 03, 09, 10, 14, 15 | Display appointments, intake, enquiries, payment, joining, and email delivery details. Support availability management, rescheduling, and cancellation. |
| 18 | Shared | **Implement User Context and the linked client history** | 09, 14 | Link source records using stable client and session IDs, track all four programme appointments, and return only the history the requesting instructor or agent may access. |
| 19 | Shared | **Integrate Aladin with Brainer and approved feature actions** | 15, 18 | Reuse the existing SDK and attempt logging. Add RUHMAYA operation and inference identifiers, authorised feature context, prompt versions, capture rules, and output validation. Route actions through the owning feature APIs. |
| 20 | Module 3 | **Add consent-based Meet recording** | 13, 17 | Check consent and eligibility, link recordings to sessions, and apply approved access and retention rules through existing R2 operations where applicable. Requires client sign-off. |
| 21 | Module 2 | **Generate and display meeting summaries** | 17, 19 | Pass approved notes or transcripts through Aladin and Brainer, validate and attach key points and next steps, and show missing-source or generation failures in the owner view. |
| 22 | Module 3 | **Build the visitor assistant** | 08, 10, 19 | Answer from approved RUHMAYA content, guide visitors to offerings or booking, and route unanswered questions to enquiry. |
| 23 | Module 3 | **Build the client agent** | 18, 19 | Use the signed-in client's permitted history to answer questions about appointments and next steps. Depends on approval of the client access model. |
| 24 | Module 3 | **Build the admin agent** | 17, 18, 19 | Give authorised staff access to pre-session context, follow-up drafts, and permitted scheduling requests. |
| 25 | Module 3 | **Build private client–instructor chat** | 01, 18 | Provide an authorised one-to-one thread with message history, send status, and safe retries. |
| 26 | Module 3 | **Automate follow-ups and record updates with staff overrides** | 15, 17, 19 | Run approved workflow rules, recheck the current booking and override status before acting, and let staff pause or cancel pending actions. |
| 27 | Module 1 | **Test, launch, and hand over the website** | All issues approved for launch | Verify responsive and keyboard access, public and private journeys, and failure states. Publish at the approved address and hand over access, files, and guidance. |

- **Recording and summaries** → Issue 20 requires client sign-off. Issue 21 can use approved notes. It depends on issue 20 only when an approved recording provides the transcript.
- **Client access** → Confirm the client sign-in and permissions model under issue 01 before delivering the client agent and private chat.
- **Launch** → Issue 27 follows the approved release scope.
