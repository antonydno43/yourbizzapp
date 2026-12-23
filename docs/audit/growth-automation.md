# Growth & Automation Audit — Forms, Campaigns, WhatsApp, Automation, Analytics/Reports, Templates, Import/Export

- **Scope:** Phase 0+1 audit, branch `feature-audit`, audited 2026-12-23. Docs only; no code changed.
- **Method:** verified against actual code — routes, server actions, `src/lib/*`, migrations/tables, tests — not docs or UI copy alone. Every feature below carries **exactly one** status from: `IMPLEMENTED AND VERIFIED` / `IMPLEMENTED BUT PARTIAL` / `UI ONLY` / `MISSING` / `DUPLICATED` / `BLOCKED BY INTEGRATION OR DATABASE` / `REQUIRES EXTERNAL PROVIDER`.
- **Verification run:** `node --test tests/automation-engine.test.ts tests/qa-automation.test.ts tests/error-hunt-automation.test.ts tests/unit.test.ts tests/responsive-forms.test.ts tests/page-automation-events.test.ts` → **72 pass / 0 fail**. "VERIFIED" below means code path exists end-to-end **and** is covered by a passing test or an unambiguous write path; it does **not** mean live-proven in production.
- **Not verified live:** whether pending Supabase migrations are applied in production, Resend/WhatsApp credentials, Meta template approval, Vercel Cron execution. Where code degrades pre-migration, that is called out; the applied-migration state is unconfirmed from the repo alone.
- **Benchmarks:** Zoho Forms / Jotform / Typeform (Forms); Zoho Campaigns / Mailchimp (Campaigns); WhatsApp Business Platform / Interakt (WhatsApp); Zoho Flow / Zapier / Make (Automation); Zoho Analytics / Power BI (Reports).

## Executive summary

The growth stack is real, not a mock: public forms create deduped CRM records with consent rules, campaign send is claim-then-send with suppression filtering, WhatsApp has a signed inbound webhook + shared inbox, and the workflow engine + domain-event outbox (retry/backoff/dead-letter, claim-first dedupe) is the strongest part of this audit area and is well tested. The weaknesses are concentrated in **measurement and finishing**: campaign open/click stats and WhatsApp delivered/read stats are displayed but nothing in the codebase ever writes those statuses (no Resend webhook, no Meta `statuses` handling); several surfaces are write-only (email templates, saved audience segments, social queue); campaign audience is leads-only and capped at 1,000; sequences/campaigns/automation/scheduled-messages are four overlapping send engines with different consent, scheduling and reporting rules; and the daily-only cron makes "scheduled", "delay" and sequence timing day-granular in practice. Two consent risks need attention: `whatsapp_opt_in` defaults to `true` in the migration, and the campaign send does not check any positive email opt-in (only suppression + do-not-contact).

---

## 1. Inventory

### 1.1 Routes (UI + public + API)

| Area | Route | File |
|---|---|---|
| Forms list/create/embed/QR/funnel | `/dashboard/forms` | `src/app/dashboard/forms/page.tsx` |
| Form builder + mapping/endings/versions | `/dashboard/forms/[id]/builder` | `src/app/dashboard/forms/[id]/builder/page.tsx`, `src/components/form-builder.tsx` |
| Form responses + charts + CSV | `/dashboard/forms/[id]/responses` | `src/app/dashboard/forms/[id]/responses/page.tsx` |
| Public form | `/f/[slug]` (+ `submitWebForm`) | `src/app/f/[slug]/page.tsx`, `src/app/f/actions.ts` |
| Form start beacon | `POST /api/form-start` | `src/app/api/form-start/route.ts` |
| Chat widget embed | `/widget/[slug]` | `src/app/widget/[slug]/` |
| Campaigns list + templates/segments/social | `/dashboard/campaigns` | `src/app/dashboard/campaigns/page.tsx`, `src/components/depth2/campaigns-depth.tsx` |
| Campaign builder/A-B/report | `/dashboard/campaigns/[id]` | `src/app/dashboard/campaigns/[id]/page.tsx`, `src/components/campaign-builder.tsx` |
| WhatsApp inbox/templates/broadcast | `/dashboard/whatsapp` | `src/app/dashboard/whatsapp/page.tsx`, `src/components/depth2/whatsapp-depth.tsx` |
| WhatsApp webhook | `GET/POST /api/webhooks/whatsapp` | `src/app/api/webhooks/whatsapp/route.ts` |
| Automation list/recipes/runs/outbox panel | `/dashboard/automation` | `src/app/dashboard/automation/page.tsx`, `runs.tsx`, `src/components/depth3/automation-depth.tsx` |
| Workflow builder/test/webhook trigger | `/dashboard/automation/[id]` | `src/app/dashboard/automation/[id]/page.tsx`, `src/components/workflow-builder.tsx` |
| Inbound workflow webhook | `POST /api/hooks/workflow/[id]` | `src/app/api/hooks/workflow/[id]/route.ts` |
| Sequences (Cadences) | `/dashboard/sequences` | `src/app/dashboard/sequences/page.tsx` |
| Reports/Analytics | `/dashboard/reports` | `src/app/dashboard/reports/page.tsx`, `src/components/depth3/reports-depth.tsx` |
| Templates gallery | `/dashboard/templates` | `src/app/dashboard/templates/page.tsx` |
| Import & export | `/dashboard/import` | `src/app/dashboard/import/page.tsx`, `import-form.tsx` |
| CSV export / full export | `GET /api/export`, `GET /api/export-all` | `src/app/api/export/route.ts`, `src/app/api/export-all/route.ts` |
| Unsubscribe | `/unsubscribe` | `src/app/unsubscribe/page.tsx`, `src/lib/unsubscribe.ts` |
| Daily engine | `GET /api/cron/daily` (Vercel Cron `30 3 * * *` UTC) | `src/app/api/cron/daily/route.ts`, `vercel.json` |
| Inbound lead/email | `POST /api/inbound/lead`, `POST /api/inbound/email` | `src/app/api/inbound/*/route.ts` |
| Public API (adjacent) | `/api/v1/{leads,contacts,deals,invoices}` | `src/app/api/v1/*/route.ts`, `src/lib/api-auth.ts` |

### 1.2 Server actions / lib entry points

| Area | Entry points |
|---|---|
| Forms | `createWebForm`, `toggleWebForm` (`src/app/dashboard/suite-actions.ts`); `saveFormBuilder` (`batch5-actions.ts`); `publishFormAction`, `archiveFormAction`, `restoreFormVersionAction`, `saveFormSettingsAction` (`src/app/dashboard/forms/actions.ts`); `updateFormOptions` (`batch-actions.ts`); lib: `src/lib/form-fields.ts`, `src/lib/forms/{schema,validate,publish,submission,generate-draft,edit-intents}.ts` |
| Campaigns | `createCampaign`, `deleteCampaign`, `duplicateCampaign` (`actions.ts`); `saveCampaignBlocks`, `sendCampaign` (`depth2-actions.ts`); `createEmailTemplate`, `scheduleMessage`, `addSegment`, `addSocialDraft` (`batch4-actions.ts`); lib: `src/lib/campaign-send.ts` (`sendCampaignCore`, `campaignAudienceFor`), `src/lib/campaign-blocks.ts` (`blocksToHtml`), `campaignAudience` in `src/lib/integration/insights.ts`, `subjectScore`/`spamWordsIn` in `src/lib/quality.ts` |
| WhatsApp | `sendWhatsAppMessage` (`actions.ts`); `replyWhatsApp`, `setConversationState`, `createQuickReply`, `createAutoReply`, `deleteAutoReply` (`depth2-actions.ts`); `createWhatsAppTemplate`, `deleteWhatsAppTemplate`, `broadcastWhatsAppTemplate` (`growth-actions.ts`); `sendWhatsAppCatalogue` (`batch2-actions.ts`); `toggleWhatsappOptIn` (`batch-actions.ts`); lib: `src/lib/whatsapp.ts` (`sendWhatsApp`, `isWhatsAppConfigured`, `normalizePhone`) |
| Automation | `createWorkflowFromBuilder`, `saveWorkflowSteps`, `setWorkflowActive`, `cloneWorkflow`, `installWorkflowRecipe`, `dryRunWorkflowPreview`, `testWorkflow`, `resubmitWorkflowRun`, `retryOutboxEvent`, `generateWebhookToken` (`depth3-actions.ts`); `deleteWorkflow` (`actions.ts`); dead/unreferenced: `createWorkflow`, `toggleWorkflow` (`actions.ts`), `installAutomationPreset` (`growth-actions.ts`); lib: `src/lib/workflows.ts` (1,780 lines; `fireWorkflows`, `runWorkflowActions`, `dryRunWorkflow`, `evaluateConditions`, `resumeWorkflowApproval`, `afterMutation`), `src/app/dashboard/automation/{flow,recipes,members}.ts` |
| Sequences | `createSequence`, `enrollInSequence`, `toggleSequence`, `updateSequence` (`growth-actions.ts`); execution in cron §1 |
| Reports | `saveDashboard`, `deleteDashboard`, `setKpiTarget` (`depth3-actions.ts`); `forecastPipeline` (`src/lib/ai-engine.ts`) |
| Templates | `applyTemplate` (`phase3-actions.ts`); `FORM_TEMPLATES` (`src/lib/form-fields.ts`); `RECIPES` (`automation/recipes.ts`) |
| Import/Export | `importRecords`, `loadSampleData` (`growth-actions.ts`); `parseCsv`/`toCsv`/`normalizeHeader` (`src/lib/csv.ts`) |
| Events/webhooks | `emitSafe` (`src/lib/integration/emit.ts`); `emitEvent`/`emitAndProcess`/`processOutbox` (`events.ts`); `EVENT_DEFS`, `WORKFLOW_TRIGGERS`, `nextOutboxState`, `backoffMs` (`events-core.ts`); `fireOutboundWebhooks` (`src/lib/outbound-webhooks.ts`); `createOutboundWebhook`/`deleteOutboundWebhook` (`phase-actions.ts`, UI in Settings) |
| Email | `sendEmail`, `emailShell`, `isEmailConfigured`, `buildSendPayload` (`src/lib/email.ts`, Resend SDK); `loadSenderIdentity` (`src/lib/email-identity.ts`); `isDoNotContact` (`src/lib/do-not-contact.ts`) |

### 1.3 Tables (migration that creates each)

| Table | Created in |
|---|---|
| `web_forms`, `form_submissions`, `campaigns`, `campaign_members`, `whatsapp_messages`, `workflows`, `workflow_runs`, `email_logs` | `20261215000000_yourbizz_core.sql` |
| `whatsapp_templates`, `sequences`, `sequence_steps`, `sequence_enrollments`, `email_suppressions` | `20261215150000_growth_batches.sql` |
| `outbound_webhooks` | `20261215160000_phases.sql` |
| `webhook_deliveries` | `20261215210000_groups_1_10.sql` |
| `email_templates`, `audience_segments`, `scheduled_messages`, `social_drafts` | `20261215220000_groups_200.sql` |
| `whatsapp_conversations` (+ quick/auto replies in depth batch) | `20261216210000_depth_batch2.sql` |
| `workflow_delayed_runs`, `analytics_dashboards`, `kpi_targets` | `20261216230000_depth_batch3.sql` |
| `form_versions` (+ `web_forms.status/draft_fields/settings/draft_settings/published_version_id/start_count`, submission version/consent/ending/duration columns) | `20261219150000_forms_versions.sql` |
| `domain_events`, `event_outbox`, `event_consumer_runs`, `tool_runs` (+ submission `mapped_*`) | `20261219160000_cross_app_events.sql` |
| Form depth columns (`fields`, `theme`, `display_mode`, `submit_label`, `closes_at`, `submission_limit`, `notify_email`, `respondent_email`; submission `answers`, `score`) | `20261215240000_forms_depth.sql` |
| Campaign depth columns (`subject`, `blocks`, `segment`, `ab_split_percent`, `sent_at`; `subject_b` earlier) | `20261216210000_depth_batch2.sql`, `20261215200000_batches_e_n.sql` |
| `whatsapp_opt_in` on leads/contacts (**default `true`**) | `20261215190000_batches_a_d.sql:36,39` |
| `do_not_contact` on leads/contacts | `20261215220000_groups_200.sql:8,12` |
| Workflow trigger widening / waiting status / overdue triggers | `20261222100000_workflow_triggers_widen.sql`, `20261222120000_workflow_run_waiting.sql`, `20261222130000_overdue_triggers.sql` |

### 1.4 Tests touching this area

`tests/automation-engine.test.ts` (12), `tests/qa-automation.test.ts` (16), `tests/error-hunt-automation.test.ts` (8), `tests/page-automation-events.test.ts` (13), `tests/responsive-forms.test.ts` (7), `tests/studio-forms.test.ts` (13), `tests/unit.test.ts` (CSV round-trip, unsubscribe tokens, honeypot/timing), `tests/integration-matrix.test.ts`, `tests/cross-app.test.ts`. No dedicated test file for campaign send, WhatsApp webhook, sequences cron, reports maths, or import/export actions — those paths are verified by code reading only.

---

## 2. Forms (benchmark: Zoho Forms / Jotform / Typeform)

| Feature | Status | Evidence |
|---|---|---|
| 40 field types (basic/text/choice/date/rating/upload/legal/advanced/page elements) | IMPLEMENTED BUT PARTIAL | `FIELD_TYPES` in `src/lib/form-fields.ts`; rendered by `src/components/dynamic-form-fields.tsx`. Partial because several types are shallow (rows below). |
| Drag reorder, duplicate/delete field, per-field settings, live preview, classic/card mode, multi-step/page-break | IMPLEMENTED AND VERIFIED | `src/components/form-builder.tsx` (drag, `move`, preview tab); `public-form-fields.tsx`; `tests/responsive-forms.test.ts` (mobile stacking, 16px inputs). |
| Conditional logic (show-when) | IMPLEMENTED BUT PARTIAL | Single condition only (`whenField`/`whenEquals`, `isFieldVisible` in `src/lib/forms/schema.ts`); server drops hidden answers and only requires visible fields (`processSubmission`, `src/lib/forms/submission.ts`). No AND/OR groups, no skip-to-page, no field-to-field rules (Zoho/Jotform standard). |
| Calculations | IMPLEMENTED BUT PARTIAL | Sum of numeric fields × factor only (`computeCalculation`, re-computed server-side). No expression language, no date/string functions. |
| Quiz scoring | IMPLEMENTED BUT PARTIAL | `correctOption`/`points` summed in `processSubmission`, score badge on responses page. No pass/fail endings by score band, no answer key report. |
| Draft → publish, versioning, restore version, archive, pause/resume | BLOCKED BY INTEGRATION OR DATABASE | `publishForm`/`restoreFormVersion`/`archiveForm` (`src/lib/forms/publish.ts`), `form_versions` snapshot per publish, submissions stamped with version. Requires `20261219150000_forms_versions.sql` applied; code falls back to saving live pre-migration (`saveFormBuilder` in `batch5-actions.ts`), which silently loses draft safety. Applied state unconfirmed. |
| CRM mapping targets (lead/contact/ticket/subscriber/booking/store-only) with dedupe + consent rules | IMPLEMENTED AND VERIFIED | `MappingTarget`, `mappingDecision`, `findDuplicateLead` (`schema.ts`/`submission.ts`); executed in `submitWebForm` (`src/app/f/actions.ts`) incl. unique-email race reuse, subscriber consent+email gate, booking from first date answer, store-only creates nothing. |
| Conditional thank-you endings + https redirect, answer recall `{{field}}`, URL prefill | IMPLEMENTED BUT PARTIAL | `chooseEnding`, `recall`, `parsePrefill` (`schema.ts`); builder UI exposes only **one** default + **one** conditional ending (`saveFormSettingsAction`), though schema allows 10. |
| Spam defence (honeypot, min-fill timing, rate limit) | IMPLEMENTED AND VERIFIED | `src/app/f/actions.ts`, `HoneypotFields`, `tests/unit.test.ts` honeypot/timing tests. No CAPTCHA option (Zoho/Jotform offer reCAPTCHA/hCaptcha). |
| Embed iframe, chat widget iframe, QR code | REQUIRES EXTERNAL PROVIDER | Snippets generated in `forms/page.tsx`; QR image is hot-linked from `api.qrserver.com` (third-party, leaks the form URL to it, breaks offline). No JS embed with auto-resize, no popup/slide-in embed. |
| Views/starts/completions funnel | IMPLEMENTED BUT PARTIAL | `view_count` incremented on public page, `start_count` via `/api/form-start`, `formAnalytics` (`schema.ts`). **Bug:** Forms list computes completions from only the latest 20 submissions (`forms/page.tsx` `subs.filter(...)`), so conversion % is wrong for any form with >20 responses; responses page uses its loaded list. View increment is read-modify-write (race, lost counts) and counts bots/previews. |
| Responses list, per-field charts, CSV export | IMPLEMENTED BUT PARTIAL | `responses/page.tsx` (choice/rating aggregation, score badge), export via `/api/export?entity=form_submissions`. Export columns are fixed (`name,email,phone,company,message,score,created_at`) — **custom answers are not exported**. No response search/filter/edit/delete, no per-response detail route. |
| File upload field | UI ONLY | `dynamic-form-fields.tsx` file case stores only `file.name` in a hidden input; no upload, no storage bucket, no virus/size/type checks. Respondent believes a file was sent; it was not. |
| Payment field | UI ONLY | Renders a number input; no Razorpay/Stripe checkout, no order creation, no payment status on the submission (Jotform/Zoho payment forms collect money). |
| Signature field | IMPLEMENTED BUT PARTIAL | `SignaturePad` data-URL stored in answers; excluded from mapped fields; no typed-signature, audit trail (IP/timestamp is partial via submission row), or PDF. Large data-URLs ride in `answers` jsonb. |
| Image choice / ranking / matrix / subform / appointment | IMPLEMENTED BUT PARTIAL | Image choice is text options prefixed with 🖼 (no images); subform is a textarea ("one per line"); appointment is static time options (no availability/calendar sync, double-booking possible); matrix/ranking render but reporting is generic. |
| Form settings: close date, submission limit, notify email, respondent email, lead magnet | IMPLEMENTED BUT PARTIAL | Columns exist (`20261215240000_forms_depth.sql`) and `submitWebForm` enforces `closes_at`/`submission_limit` and sends notify/respondent/lead-magnet mail — but **no dashboard UI sets `closes_at`, `submission_limit`, `notify_email` or `respondent_email`** (grep: only setup-page probe). Reachable only via Urbis/DB. `updateFormOptions` covers redirect/lead-magnet/landing/success/multi-step, blank-keeps-value, not prefilled per form. |
| Theme/design customisation | MISSING | `web_forms.theme` jsonb exists and is snapshotted, but the builder has no colour/font/logo/background controls (Typeform/Zoho core feature). Only classic vs card mode. |
| Partial submissions / save-and-resume, offline forms, kiosk mode | MISSING | No draft-response persistence; start beacon only counts. |
| Response notifications to multiple recipients, autoresponder templates, PDF of submission | MISSING | Single `notify_email`; respondent mail is fixed copy or lead-magnet link. |
| Form-level A/B test, analytics by device/referrer/UTM breakdown | MISSING | UTM source/campaign captured onto lead/submission, but no UTM report; no device/referrer capture. |
| Duplicate/clone form, delete form | MISSING | Archive/unarchive only; no clone (campaigns/workflows have clone, forms do not), no hard delete. |
| Plan limit enforcement | IMPLEMENTED AND VERIFIED | `createWebForm` counts `web_forms` vs `planById(...).forms`; manager-only create/publish (`canManage`). |
| Urbis-generated forms | IMPLEMENTED BUT PARTIAL | `src/lib/forms/generate-draft.ts`, `edit-intents.ts`; drafts still require publish. Quality/variety is the Urbis audit's scope, not verified here. |

**Forms verdict:** closest to benchmark of the growth modules — mapping/dedupe/consent/versioning exceed basic Zoho Forms. Gaps that matter commercially: real file upload, real payments, theme editor, answers in CSV export, funnel-count bug, settings with no UI.

---

## 3. Campaigns (benchmark: Zoho Campaigns / Mailchimp)

| Feature | Status | Evidence |
|---|---|---|
| Create/duplicate/delete campaign, budget/dates/status/type | IMPLEMENTED AND VERIFIED | `createCampaign`/`duplicateCampaign`/`deleteCampaign` (`actions.ts`); duplicate copies content/segment/A-B, not members/stats. |
| Block email builder (heading/text/button/image/divider) + live preview | IMPLEMENTED BUT PARTIAL | `campaign-builder.tsx`, `blocksToHtml` (`campaign-blocks.ts`, 5 block types). No columns/layouts, no image upload (URL only), no merge tags/personalisation in subject or body, no plain-text version, no preheader, no test-send, no inbox preview. |
| Send to segment with suppression + do-not-contact exclusion, claim-then-send, per-recipient `email_logs` + `campaign_members` | IMPLEMENTED AND VERIFIED | `sendCampaignCore` (`src/lib/campaign-send.ts`): claims `sent_at` before mailing, releases only if 0 delivered, shared `campaignAudience` filter for stats/preview/send. |
| Email delivery itself | REQUIRES EXTERNAL PROVIDER | Resend via `sendEmail` (`src/lib/email.ts`); `isEmailConfigured()` gate returns honest "not configured" error. Sequential per-recipient sends inside the request — large lists risk serverless timeout mid-send with claim held (partial send, `sent_at` stays claimed, no resume). |
| Audience = leads only, segment = source/status/min-score, cap 1,000 | IMPLEMENTED BUT PARTIAL | `campaignAudienceFor` loads `leads` `.limit(1000)`; contacts/subscribers (incl. form/newsletter subscribers stored as contacts) **cannot be emailed by a campaign** — the subscriber pipeline feeds a list Campaigns cannot send to. No tags, lifecycle, city, engagement, or custom-field conditions. |
| Positive opt-in check before marketing send | MISSING | Only exclusions are `email_suppressions` + `do_not_contact`. A lead captured from any source with an email is mailable; no consent timestamp/source gate (Mailchimp/Zoho require permission-based lists). |
| A/B subject split | IMPLEMENTED BUT PARTIAL | `subject_b` + `ab_split_percent`, split by list order in `sendCampaignCore`, variant recorded on `campaign_members`. No winner selection, no significance, no send-to-winner — and winner cannot be judged because opens/clicks are never recorded (next row). |
| Open/click/bounce tracking and report | UI ONLY | Report UI reads `campaign_members.status` in {opened, clicked, bounced} (`campaigns/[id]/page.tsx`, `campaigns-depth.tsx`), but send writes only `sent`/`bounced` (bounced = immediate Resend API failure, not a real bounce). **No Resend webhook route exists** (`src/app/api/webhooks/` has only razorpay + whatsapp), no tracking pixel, no link rewriting. Open rate/CTR will read 0% forever. |
| Scheduled campaign send, send-time optimisation, resend to non-openers | MISSING | Send is "now" only; `start_date` is decorative. (`scheduled_messages` is a separate one-off scheduler — see Duplicates.) |
| Saved audience segments (`audience_segments`) | UI ONLY | `addSegment` saves lifecycle+city filter; nothing reads it for sending (`campaignAudience` uses the campaign's inline `segment` json). Only other reader is the page-flows newsletter marker segment. User saves a segment, cannot use it. |
| Email templates (`email_templates`) | UI ONLY | `createEmailTemplate` + list on Campaigns page; **no apply/use path** into a campaign, sequence, or workflow (grep: only insert, list, Urbis count). Write-only library. No edit/delete either. |
| Subject scorer + spam-word check | IMPLEMENTED BUT PARTIAL | `subjectScore`/`spamWordsIn` (`src/lib/quality.ts`) shown for first 3 campaigns on list page; heuristic word list, not a deliverability/spam-filter test. |
| Unsubscribe (signed link, suppression, sequence unenrol) | IMPLEMENTED AND VERIFIED | `src/lib/unsubscribe.ts` HMAC token, `/unsubscribe` confirm flow writes `email_suppressions` + unsubscribes enrollments; `tests/unit.test.ts`. No `List-Unsubscribe` header / one-click (RFC 8058) in `buildSendPayload`; no preference centre; fallback secret is a hardcoded dev string if neither env var is set. |
| Campaign types: WhatsApp / social / event / ads | UI ONLY | Type select exists (`campaigns/page.tsx`); send path is email-only regardless of type. A "WhatsApp campaign" emails leads. |
| Social post queue (`social_drafts`) | UI ONLY | `addSocialDraft` + list with scheduled status; **no publisher** — nothing in cron/API/lib ever posts or transitions status. Requires external provider per platform, none integrated. |
| Festive campaign calendar | UI ONLY | Hardcoded static list in `campaigns/page.tsx`; no dates computed, no click-to-create. |
| Landing pages / signup forms for campaigns | DUPLICATED | Served by Forms + Pages newsletter flows, not Campaigns; subscriber target exists in Forms mapping but campaign audience cannot use it (above). |
| Automation journeys (welcome/abandoned-cart/win-back) inside Campaigns | DUPLICATED | Split across Sequences, Automation workflows and page-flows newsletter — see §8. No journey builder in Campaigns itself. |
| Deliverability tooling (domain auth status SPF/DKIM/DMARC, bounce/complaint handling, list cleaning) | MISSING | Sender identity resolution exists (`email-identity.ts`); no domain-auth check UI, no bounce/complaint ingestion (no webhook), suppressions only from unsubscribe. |
| Campaign analytics beyond sent count (revenue attribution, geo/device, click map) | MISSING | `sent_count` + member rows only; UTM tip is copy text, no attribution report joins campaign → deal. |

**Campaigns verdict:** send mechanics and consent exclusions are sound; the module is not yet a Mailchimp/Zoho Campaigns peer because measurement (opens/clicks/bounces), scheduling, contacts-as-audience, usable segments/templates and journeys are absent or write-only.

---

## 4. WhatsApp (benchmark: WhatsApp Business Platform / Interakt)

| Feature | Status | Evidence |
|---|---|---|
| Send text message (Cloud API) | REQUIRES EXTERNAL PROVIDER | `sendWhatsApp` (`src/lib/whatsapp.ts`) → `graph.facebook.com/{version}/{phone_id}/messages`; needs `WHATSAPP_TOKEN` + `WHATSAPP_PHONE_NUMBER_ID`. Unconfigured: message saved `queued` (reply/broadcast) or honest error (direct send) — behaviour differs by entry point. |
| Per-workspace WhatsApp number / WABA onboarding (embedded signup) | MISSING | One global env credential for all workspaces (code comments acknowledge this). No per-org number, no BSP onboarding, no quality-rating/limit tier display (Interakt core). |
| Inbound webhook: verify handshake, HMAC signature, phone-number check, idempotency by `provider_message_id` | IMPLEMENTED AND VERIFIED | `src/app/api/webhooks/whatsapp/route.ts`: fail-closed without `META_APP_SECRET`, constant-time compare, duplicate-delivery drop, ambiguous multi-workspace sender dropped rather than guessed. |
| Inbound routing to lead/contact, conversation upsert, activity log | IMPLEMENTED BUT PARTIAL | Phone-variant matching (10-digit/+91/E.164), `attachInboundWhatsAppToContact`. Unknown sender is dropped unless exactly one workspace has a matching keyword auto-reply — new customers who just say "Hi" are lost, no lead auto-creation, no unassigned inbox. Only `text` messages parsed; image/audio/document/location/button replies are stored as empty body. |
| Delivery/read status receipts | UI ONLY | Webhook never reads `value.statuses`; outbound rows stay `sent`/`queued`/`failed`. Inbox "Delivered % / Read" stats (`whatsapp-depth.tsx`) therefore read ~0% delivered, and "read" counts inbound messages (inserted with status `read`), not read receipts. |
| Shared team inbox: thread view, reply, assign, labels, resolve | IMPLEMENTED BUT PARTIAL | `whatsapp-depth.tsx` + `replyWhatsApp`/`setConversationState` (`depth2-actions.ts`), assignee validated as workspace member. Thread list capped at 30 phones / 500 messages, no search, no unread counts, no SLA/first-response metrics, no internal notes/@mentions, no collision detection. |
| Quick replies | IMPLEMENTED AND VERIFIED | `createQuickReply`, one-click send in thread (`whatsapp_quick_replies`). No edit/delete UI. |
| Keyword auto-replies | IMPLEMENTED BUT PARTIAL | `whatsapp_auto_replies`, first-word exact match in webhook, reply sent + logged. No menu/flow builder, no fallback message, no business-hours reply, no handover-to-human state (Interakt chatbot-lite is far deeper). |
| Message templates: create/list/delete, category, approved flag | IMPLEMENTED BUT PARTIAL | `createWhatsAppTemplate` etc. (`growth-actions.ts`). Approval is **self-declared** in a select — no submission to Meta, no sync of approval status, no header/footer/buttons/variables, language fixed `en_US` in send payload. |
| Template broadcast to opted-in leads/contacts | IMPLEMENTED BUT PARTIAL | `broadcastWhatsAppTemplate`: approved-only, opt-in + do-not-contact filtered, cap 200, per-recipient `whatsapp_messages` rows. Template variables are never sent (payload has name+language only), so any Meta template with `{{1}}` parameters will fail at Meta. No scheduling, no segment beyond leads-vs-contacts, no broadcast report. |
| WhatsApp opt-in consent | IMPLEMENTED BUT PARTIAL | `whatsapp_opt_in` checked in broadcast/catalogue/Urbis (`whatsAppConsentDecision`), toggle exists — but migration defaults it **`true`** for every lead/contact (`20261215190000_batches_a_d.sql`), so "opted in" is presumed, not recorded. No opt-in source/timestamp, no STOP-keyword opt-out handling in webhook. Direct 1:1 send (`sendWhatsAppMessage`) checks do-not-contact only, not opt-in or 24-hour window. |
| 24-hour customer-service window enforcement | MISSING | UI copy warns about it; code sends free-text regardless and surfaces Meta's error. No window countdown per conversation. |
| Product catalogue send | IMPLEMENTED BUT PARTIAL | `sendWhatsAppCatalogue` (`batch2-actions.ts`): top-20 in-stock products as a text list to ≤100 opted-in contacts. Not a Meta catalogue/commerce message; no cart/order capture. |
| Media messages (image/document/audio), interactive buttons/lists, CTWA ads, payments | MISSING | `sendWhatsApp` supports text + template only. |
| Click-to-WhatsApp / wa.me link + QR generation | MISSING | Not in WhatsApp module (form QR exists, §2). |

**WhatsApp verdict:** credible inbox + broadcast skeleton on the real Cloud API, blocked commercially by single global number, self-declared template approval, no template parameters, no status receipts, and presumed opt-in.

---

## 5. Automation / Workflows (benchmark: Zoho Flow / Zapier / Make)

| Feature | Status | Evidence |
|---|---|---|
| Trigger catalogue with real producers only (23 triggers) | IMPLEMENTED AND VERIFIED | `WORKFLOW_TRIGGERS` (`events-core.ts`) offered in builder; `DEAD_WORKFLOW_TRIGGERS` empty; test "every offered workflow trigger routes to the workflows consumer" (`qa-automation.test.ts`). Includes form/lead/deal/case/custom-record/POS/inventory/invoice/campaign/booking/subscriber + cron-produced `task.overdue`, `invoice.overdue`, `leave.requested`. |
| Conditions v2: AND/OR groups, 13 operators, legacy shapes, unenforced-note honesty | IMPLEMENTED AND VERIFIED | `evaluateConditions` (`src/lib/workflows.ts`), builder model `automation/flow.ts`; `tests/automation-engine.test.ts`. Builder UI exposes flat all/any rules (no nested groups in UI). |
| 16 actions (email, WhatsApp, task, notify, ticket, activity, lead status, deal stage, webhook POST, delay, assign owner, create deal/invoice-draft/project, update field, approval) | IMPLEMENTED AND VERIFIED | `WORKFLOW_ACTION_TYPES` + `ACTION_CATALOG` (all `engine:"live"`); org-scoped writes, `update_field` allowlist with coercion (`UPDATE_FIELD_ALLOWLIST`), consent + do-not-contact gates on sends; tested incl. approval pause/resume and loop guard. |
| Merge tags with missing-value reporting | IMPLEMENTED AND VERIFIED | `renderMergeTags`; empty render + reported, never literal `{{tag}}`. |
| Delay steps | IMPLEMENTED BUT PARTIAL | Parks remainder in `workflow_delayed_runs`, resumed by cron claim (`cron/daily` §0). Granularity is the cron schedule — daily in `vercel.json` — so "wait 1 hour" fires at next daily run unless an external pinger hits the cron URL more often. No wait-until-date/time-of-day, no wait-for-event. |
| Approval step (pause, approver task, resume/cancel) | IMPLEMENTED AND VERIFIED | `resumeWorkflowApproval`; parked behind far-future `run_at` so cron cannot fire unapproved; concurrent double-resume runs once (tested). Run status `waiting` needs `20261222120000_workflow_run_waiting.sql`, else falls back to `processing` + detail flag. |
| Loop/self-trigger guard, max depth | IMPLEMENTED AND VERIFIED | `workflowLoopGuard`, `MAX_WORKFLOW_DEPTH=3`, own-write echo suppression; tested. |
| Recipes (5) install as paused drafts; clone; pause/resume; delete | IMPLEMENTED AND VERIFIED | `RECIPES` (`automation/recipes.ts`), `installWorkflowRecipe`, `cloneWorkflow`, `setWorkflowActive`. Recipes carry honest limitation notes (e.g. no calendar-write action, coupon code is just text). |
| Dry-run simulation + real test run | IMPLEMENTED AND VERIFIED | `dryRunWorkflow`/`dryRunWorkflowPreview`, `testWorkflow` (real steps, empty contact — sends skip, tasks/tickets created; UI warns). |
| Run history with per-step results; resubmit run | IMPLEMENTED BUT PARTIAL | `workflow_runs` + `RunList` (list 30, detail 20), `resubmitWorkflowRun`. No run search/filter by status/date, no payload inspector beyond step lines, no retention policy. |
| Inbound webhook trigger per workflow (token, shown once) | IMPLEMENTED BUT PARTIAL | `generateWebhookToken`, `POST /api/hooks/workflow/[id]` runs steps with posted record. No payload schema/mapping UI, no test-event capture (Zapier/Make standard), token rotation = regenerate only. |
| Outbound webhook action + outbound webhook subscriptions (4 events) | IMPLEMENTED BUT PARTIAL | `webhook_post` action (https public-host SSRF guard); `fireOutboundWebhooks` HMAC-signed, `X-YourBizz-Event-Id` dedupe header, bounded concurrency, `webhook_deliveries` log. Subscriptions limited to `lead.created`, `deal.won`, `invoice.paid`, `form.submitted`; no delivery-log UI, no test ping, no secret rotation UI. |
| Branching (if/else paths), iterators, aggregators, data transformation/formatting steps | MISSING | Linear step list only; conditions gate the whole workflow, not a branch. No formatter/math/date steps (Make/Zapier core). |
| Third-party app connectors (Google Sheets, Slack, Shopify, etc.) | MISSING | Actions are YourBizz-internal + generic webhook POST. No connector catalogue, no OAuth connections — the largest gap vs Zoho Flow/Zapier/Make. |
| Schedule trigger (cron-style "every Monday 9am") | MISSING | Only event triggers + overdue/leave producers; no user-defined schedule trigger. |
| Error handling per step (retry/ignore/route-to-error-handler), execution quotas/alerts | IMPLEMENTED BUT PARTIAL | Outbox-level retry/dead-letter exists (§7); a failing step is recorded in run detail, no per-step retry policy or failure notification to owner. |
| Versioning of workflows | MISSING | Edit overwrites `actions`/`conditions`; no history/rollback (Forms has this, Automation does not). |
| Dead duplicate entry points | DUPLICATED | `createWorkflow`/`toggleWorkflow` (`actions.ts`) and `installAutomationPreset` + 5 `PRESETS` (`growth-actions.ts`) have no UI references — superseded by builder + recipes but still exported server actions. |

**Automation verdict:** engine quality (conditions, consent gates, loop guard, approval, dry-run, outbox) is genuinely strong for an internal automation tool; it is not a Zapier/Make replacement until connectors, branching, schedule triggers and sub-daily execution exist.

---

## 6. Analytics / Reports (benchmark: Zoho Analytics / Power BI)

| Feature | Status | Evidence |
|---|---|---|
| Saved KPI dashboards (pick from 8 fixed metrics) + monthly targets with % of target | IMPLEMENTED BUT PARTIAL | `analytics_dashboards`, `kpi_targets`, `saveDashboard`/`setKpiTarget`, `reports-depth.tsx` (`revenue_month`, `leads_month`, `deals_won_month`, `open_tickets`, `csat`, `pipeline_value`, `pos_today`, `conversion`). Widgets are fixed metric cards — no chart type choice, filters, date range, or drill-down. |
| Sales funnel, lead source×status pivot | IMPLEMENTED BUT PARTIAL | Hardcoded funnel (leads→deals→won→paid invoices, all-time counts, not cohort-based) and one fixed pivot (8 sources × 6 statuses) in `reports-depth.tsx`. No user-defined pivot/dimensions/measures. |
| Pipeline forecast, forecast by rep, win rate, deals/leads by source, lead source ROI | IMPLEMENTED BUT PARTIAL | `reports/page.tsx` + `forecastPipeline` (`ai-engine.ts`, probability-weighted). "ROI" is won-value per lead by source with no spend input. Stage matching partly by name regex (`/won/i`) alongside `deal_stages` flags. |
| Cohorts + anomaly watch | IMPLEMENTED BUT PARTIAL | Lead counts by signup month (last 6) + latest-vs-previous % flag in `reports/page.tsx`. Not retention/revenue cohorts; anomaly is a threshold message, no statistical model. |
| Custom-module reporting | IMPLEMENTED BUT PARTIAL | `reports/page.tsx` reads `custom_modules`/`custom_records` counts. No field-level aggregation. |
| Date-range filtering, comparison periods, filters/slicers | MISSING | All reports are all-time or current-month; no range picker anywhere on `/dashboard/reports`. |
| Report builder (choose table/fields/group-by/chart), SQL/query reports | MISSING | No ad-hoc builder (Zoho Analytics/Power BI core). |
| Scheduled report email / subscriptions | IMPLEMENTED BUT PARTIAL | Weekly owner report email in cron §5 (fixed content, Mondays UTC) + `sendOnce` dedupe. Not user-schedulable, no PDF/CSV attachment, no per-report recipients. |
| Export report to CSV/PDF, share/embed dashboard link | MISSING | Only entity CSV exports (§9); reports page itself has no export. |
| Data volume correctness | IMPLEMENTED BUT PARTIAL | Several queries have no explicit limit (deals/leads in `reports/page.tsx`) so PostgREST default row cap silently truncates aggregates at scale; others cap at 1,000 (`activities`, POS). Numbers will quietly undercount for large workspaces. |
| Cross-app/growth analytics (campaign→revenue, form→deal conversion, WhatsApp response time) | MISSING | No joins across growth modules; form funnel lives on Forms, campaign stats on Campaigns, inbox stats on WhatsApp — no unified growth dashboard. |
| Goals/OKR + contracts widgets on reports page | DUPLICATED | `okrs`/`contracts` read in `reports/page.tsx` duplicate People/Projects surfaces; not analytics depth. |

**Reports verdict:** a useful fixed KPI page, not a BI tool. Date ranges, a real report builder, export/share and truncation-safe aggregation are the gaps vs Zoho Analytics/Power BI.

---

## 7. Event / outbox / webhook state

| Piece | Status | Evidence |
|---|---|---|
| Domain-event vocabulary + consumer routing (`workflows`, `outbound_webhooks`, `timeline`) | IMPLEMENTED AND VERIFIED | `EVENT_DEFS` (~60 event types, schemaVersion 1) in `events-core.ts`; payload minimisation (`minimizePayload`, secrets stripped — tested). Many `consumers: []` events persist an audit row only. |
| Outbox: at-least-once, atomic claim, retry/backoff, dead-letter, stale-lock reclaim | BLOCKED BY INTEGRATION OR DATABASE | `processOutbox` (`events.ts`), `nextOutboxState`/`backoffMs`/`isClaimable`; concurrency + dead-letter + manual-retry tested (`qa-automation.test.ts`). Requires `20261219160000_cross_app_events.sql`; pre-migration emitters fall back to inline firing (form path) or no-op with honest banner (import path). Applied state unconfirmed. |
| Inline happy-path delivery + cron sweep | IMPLEMENTED BUT PARTIAL | `emitAndProcess` delivers immediately; cron §0a sweeps ≤100 rows/run. With daily cron, a failed delivery's first retry can wait ~24h despite backoff maths assuming frequent runs. |
| Workflow claim dedupe on `(event_id, workflow_id)` | IMPLEMENTED AND VERIFIED | `event_consumer_runs`; concurrent processors execute once (tested). |
| Delivery-health UI + manual retry | IMPLEMENTED AND VERIFIED | `AutomationOutboxPanel` (failed/dead, attempts, last error), `retryOutboxEvent` (service-role write after org+role check). Shows migration hint when table unreadable. |
| Producers coverage | IMPLEMENTED BUT PARTIAL | Forms, CRM actions (`afterMutationSafe` — event **or** audit, never both, to avoid double-fire), Urbis tool-service, custom apps, POS/inventory/invoice/case/campaign emitters, cron schedule producers with per-day idempotency keys. Some mutations still audit-only; import events capped at 100/import (`IMPORT_EVENT_CAP`) with honest banner. |
| Outbound webhook subscriptions + signing | IMPLEMENTED BUT PARTIAL | §5 row: 4 subscribable events, HMAC-SHA256, SSRF guard, no-redirect, delivery log table but no UI. |
| Inbound webhooks (WhatsApp, Razorpay, workflow hook, inbound lead/email) | IMPLEMENTED BUT PARTIAL | WhatsApp + workflow hook verified above; inbound lead fires `lead.created`. No generic inbound-webhook mapping UI; each is a bespoke route. |
| Email provider webhooks (bounce/complaint/open/click) | MISSING | No Resend webhook route — root cause of §3 measurement gap. |
| WhatsApp status webhooks | MISSING | `statuses` array ignored — root cause of §4 stats gap. |

---

## 8. Templates & duplicates

### 8.1 Template systems inventory

| System | Status | Evidence |
|---|---|---|
| Industry starter packs (salon/clinic/agency/trader) → canned replies + sequence | IMPLEMENTED AND VERIFIED | `applyTemplate` (`phase3-actions.ts`): idempotent per workspace, checked writes with rollback of canned replies/sequence on partial failure. Only 4 packs; applied-state detected by sequence name. |
| Form templates (6) | IMPLEMENTED AND VERIFIED | `FORM_TEMPLATES` applied in builder (`form-builder.tsx`). Code-defined, not user-savable; no template gallery page. |
| Automation recipes (5) | IMPLEMENTED AND VERIFIED | §5. Paused-draft install is the right pattern. |
| Email templates | UI ONLY | §3: saved/listed, never applied. |
| WhatsApp templates | IMPLEMENTED BUT PARTIAL | §4: self-declared approval, no parameters. |
| Quick replies / canned replies | DUPLICATED | Two near-identical snippet libraries: `whatsapp_quick_replies` (WhatsApp) and `canned_replies` (Desk), plus email templates — three places to maintain "price list" copy, none shared. |
| Project templates | IMPLEMENTED BUT PARTIAL | `createProjectTemplate`/`createProjectFromTemplate` (`depth2-actions.ts`) — outside growth scope, noted for template sprawl. |
| User-saved templates for campaigns/workflows/forms (save-as-template, share) | MISSING | Clone/duplicate exists for campaigns/workflows; no named template library with categories/search beyond the 4 packs. |

### 8.2 Duplicate / overlapping engines (the requested sequences-vs-campaigns-vs-automation analysis)

| Overlap | Status | Analysis |
|---|---|---|
| Sequences (Cadences) vs Automation workflows vs Campaigns vs Scheduled messages | DUPLICATED | Four send engines, four rule sets. **Campaigns**: one-shot bulk email to lead segment, suppression+DNC, claim-then-send, A/B. **Sequences**: per-enrollee drip (≤5 steps, email/call/WhatsApp/task kinds; non-email steps become owner tasks in cron §1), suppression+DNC checked at enrol + each send, unsubscribe footer, day delays. **Automation**: event-triggered single-record email/WhatsApp with conditions/merge tags/consent basis, delay+approval. **Scheduled messages**: one-off email/WhatsApp to a raw recipient at a datetime (cron §11), **no suppression/DNC/opt-in check at all**, no subject control, no log row in `email_logs`/`whatsapp_messages`. Same user intent ("email these people later / follow up automatically") has four homes with different safety properties — scheduled messages is the unsafe one. |
| Sequences vs Automation delay+email chains | DUPLICATED | A welcome drip can be built either way; sequences enrol by raw email (not linked to lead/contact lifecycle — replying/converting does not stop a sequence; no exit conditions), automation triggers off records. No enrol-in-sequence workflow action, so the two cannot compose. |
| Campaign audience vs saved segments vs newsletter subscribers | DUPLICATED | Three audience definitions (§3): inline campaign segment (leads), saved `audience_segments` (unused), contacts-as-subscribers (unreachable by campaigns). |
| Automation presets vs recipes | DUPLICATED | Dead `PRESETS`/`installAutomationPreset` vs live `RECIPES` (§5). |
| Workflow create/toggle actions vs builder actions | DUPLICATED | Dead `createWorkflow`/`toggleWorkflow` vs `createWorkflowFromBuilder`/`setWorkflowActive`. |
| Form success options vs endings | DUPLICATED | `updateFormOptions` (success_message/redirect_url on the form row, edited from list page, blank-keeps) overlaps draft settings endings (builder, publish-gated). Two places set the thank-you/redirect with different publish semantics. |
| Weekly report email vs Reports page vs KPI targets | DUPLICATED | Cron §5 fixed weekly mail recomputes its own numbers; no shared report definition. |
| Urbis send tools vs UI send paths | IMPLEMENTED AND VERIFIED | Positive case: campaign send and audience filter are explicitly one core (`campaign-send.ts`) shared by UI + Urbis; form submission logic is one pure module. This is the pattern the duplicates above should follow. |

---

## 9. Import / Export

| Feature | Status | Evidence |
|---|---|---|
| CSV import: leads/contacts/accounts/products, header-alias matching, preview row count, paste or file | IMPLEMENTED AND VERIFIED | `importRecords` (`growth-actions.ts`), `ImportForm`, `parseCsv` (RFC-4180 subset, BOM, quoted newlines — `tests/unit.test.ts`). Cap 2,000 rows / 2MB text, batched inserts of 200, zero-row (RLS) inserts not counted as success. |
| Dedupe on import | IMPLEMENTED BUT PARTIAL | Leads/contacts dedupe by email (existing ≤5,000 + in-file), accounts by name; **products not deduped at all** (re-import duplicates catalogue), no phone dedupe, no update-existing mode, skipped rows reported as a count only (no downloadable error file with reasons). |
| Column mapping UI | MISSING | Alias matching only (`ALIASES`); unrecognised columns silently dropped, no mapping screen, no saved mappings, custom fields not importable. |
| Import entities beyond 4 (deals, tickets, invoices, employees, form responses) | MISSING | Zoho/Jotform-class importers cover these; here deals/invoices cannot be migrated in. |
| XLSX / Google Sheets / Zoho/Tally direct import | MISSING | CSV only, despite "from Excel, Zoho, Tally" copy (user must export CSV first). Bank-statement CSV reconcile exists separately (`reconcileBankCsv`). |
| Plan-limit + event firing on import | IMPLEMENTED AND VERIFIED | Record limit checked pre-import; created events capped at 100 with honest banner (§7). |
| Import history / undo | MISSING | Audit event only; no batch record, no rollback of an import. |
| CSV export: 13 entities | IMPLEMENTED BUT PARTIAL | `/api/export` allowlist (leads, contacts, accounts, products, invoices, cases, employees, attendance, audit, form_submissions, gstr1, statement, hsn), auth+org scoped, 10,000-row cap. Fixed column sets (no custom fields, form answers excluded §2), silent truncation at cap, no date/filter params except statement customer, no scheduled export. Import page links only 5 of 13. |
| Full workspace JSON export (owner/admin) | IMPLEMENTED BUT PARTIAL | `/api/export-all`: 16 tables, 5,000 rows each, silent per-table truncation and silent failure (`data ?? []`), excludes forms' submissions, sequences, workflows, WhatsApp, templates — not a complete backup/restore format, and no import counterpart. |
| Tally XML / GST e-invoice JSON export | MISSING | Code exists in `/api/export/route.ts` but is **unreachable**: `EXPORTS[entity]` check returns 400 for `tally`/`einvoice` before the branch that handles them. Dead code presented as a feature in comments. |
| CSV injection sanitisation on export | MISSING | `toCsv` escapes quotes/commas/newlines but not leading `= + - @` formula cells — exported leads named `=cmd...` execute as spreadsheet formulas on open. |
| API access for data movement | IMPLEMENTED BUT PARTIAL | `/api/v1/{leads,contacts,deals}` GET+POST, invoices GET only; API keys via Settings (`createApiKey`). No pagination contract documented in code, no forms/campaigns/whatsapp endpoints, no bulk endpoints. |

---

## 10. Missing / partial register (consolidated, by severity)

**P0 — correctness / trust / consent**
1. Campaign open/click/bounce and WhatsApp delivered/read stats displayed with no producer (no Resend webhook, Meta `statuses` ignored; WhatsApp "read" counts inbound). Users will make decisions on 0% numbers. (§3, §4, §7)
2. `whatsapp_opt_in` defaults `true`; broadcast "opt-in only" claim is therefore nominal. No STOP opt-out. (§4)
3. Scheduled messages send with no suppression/DNC/opt-in check — bypasses every consent gate the other engines enforce. (§8.2)
4. Form file-upload and payment fields collect nothing while appearing to. (§2)
5. Forms-list funnel completions counted from latest 20 submissions — wrong conversion %. (§2)
6. Campaign send is sequential in-request with claim held — timeout = partial send, no resume, resend blocked as "already sent". (§3)

**P1 — depth gaps vs benchmark**
7. Campaign audience leads-only ≤1,000; subscribers/contacts unmailable; saved segments and email templates write-only; no scheduled campaign; no positive opt-in gate. (§3)
8. Single global WhatsApp number; self-declared template approval; no template parameters; unknown inbound senders dropped; media/interactive messages absent. (§4)
9. Automation: no third-party connectors, branching, schedule trigger, formatters; delay/sequence/scheduled timing day-granular on daily cron. (§5)
10. Reports: no date range, report builder, export/share; silent truncation at row caps. (§6)
11. Forms: no theme editor, real upload/payment, partial-save; settings columns with no UI; answers missing from CSV export; one conditional ending in UI. (§2)
12. Import: 4 entities, no mapping UI, no update mode/error file/undo; export truncation silent; tally/e-invoice export unreachable; CSV formula injection. (§9)

**P2 — duplication / hygiene**
13. Four send engines with divergent consent/reporting; sequences cannot be enrolled from workflows and have no exit conditions. (§8.2)
14. Dead code: `createWorkflow`, `toggleWorkflow`, `installAutomationPreset`/`PRESETS`, tally/e-invoice branch. (§5, §9)
15. Three snippet libraries (email templates, canned replies, quick replies); form success-options vs endings overlap. (§8)
16. QR codes hot-linked to `api.qrserver.com`. (§2)
17. No dedicated tests for campaign send, WhatsApp webhook, sequence cron, reports maths, import/export actions. (§1.4)

## 11. Priority gaps (recommended order)

1. **Measurement honesty:** add Resend webhook (delivered/bounced/complained/opened/clicked → `campaign_members`/`email_logs`/`email_suppressions`) and Meta `statuses` handling; until then, label open/click/delivered/read stats as not-yet-tracked instead of 0%.
2. **Consent integrity:** default `whatsapp_opt_in` to false for new records with recorded source/timestamp, STOP-keyword opt-out, and apply suppression/DNC/opt-in checks to scheduled messages (or fold scheduled messages into sequences/automation and delete the fourth engine).
3. **Campaign audience unification:** send to contacts/subscribers as well as leads, wire saved segments into the send, raise/remove the 1,000 cap with queued/batched sending (outbox-style) so timeouts cannot strand a claimed campaign.
4. **Forms finishing:** real file upload to storage, payment field wired to Razorpay or removed, answers in CSV export, funnel count fix, UI for close-date/limit/notify settings, theme controls.
5. **Execution cadence:** sub-daily cron (or queue worker) so delays, scheduled sends, sequence steps and outbox retries honour their stated times; add workflow schedule trigger + branching before chasing third-party connectors.
6. **WhatsApp platform depth:** per-workspace number onboarding path, template submission/status sync + parameters, unknown-sender lead capture, 24-hour window indicator.
7. **Reports basics:** date-range + comparison on existing widgets, truncation-safe aggregation (count/sum queries instead of row pulls), CSV export of reports.
8. **Import/export completeness:** mapping UI + error file, deals/invoices import, fix or remove tally/e-invoice branch, formula-injection escaping, honest truncation notices.
9. **De-duplication pass:** delete dead actions/presets, merge snippet libraries, one thank-you/redirect setting for forms, enrol-in-sequence as a workflow action with exit conditions.

## 12. What is genuinely strong (keep)

- Domain-event outbox with claim-first dedupe, backoff, dead-letter, manual retry and delivery-health UI — tested under concurrency. (§7)
- Workflow engine consent gates, `update_field` allowlist, loop guard, approval parking, dry-run honesty. (§5)
- Form mapping/dedupe/consent/subscriber/booking/store-only decision logic as one pure, tested module; versioned publish. (§2)
- Campaign claim-then-send + one audience filter shared by preview/stats/send/Urbis. (§3, §8.2)
- WhatsApp webhook fail-closed signature verification and ambiguous-workspace drop. (§4)
- Honest-degradation pattern throughout (pre-migration fallbacks, "queued — connect keys" states, capped-import banners) — the audit's complaints are about the few places this honesty is missing (stats with no producer, write-only libraries, presumed opt-in), not the general standard.
