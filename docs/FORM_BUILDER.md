# YourBizz Forms Builder (Phase 3 slice)

Routes: `/dashboard/forms` (list) → `/dashboard/forms/[id]/builder`
(build/preview/mapping/endings/versions) → `/dashboard/forms/[id]/responses`
(analytics + submissions). Public: `/f/[slug]`, embed `/widget/[slug]`.
Form build projects live under Urbis AI (one prompt surface;
the old separate Studio list was merged Dec 19, `c7bdd69`).
Requires migration `20261219150000_forms_versions.sql` applied by ram
(after `20261219140000_builder_projects.sql`); code degrades truthfully
before it (drafts still never auto-publish — `is_active=false` on every
creation path).

## Lifecycle: draft → review → publish (never auto-publish)

- Every creation path starts as a **draft**: manual create, Urbis chat
  generate, build-project generate. (Before Phase 3, Urbis inserts defaulted
  `is_active=true` — AI forms went live immediately. Fixed.)
- `web_forms.fields`/`settings` are the **live published** schema;
  `draft_fields`/`draft_settings` are the working copy. Builder saves,
  build-project chat edits and version restores only touch the draft.
- **Publish** (`src/lib/forms/publish.ts`) is the only path live:
  registry validation → immutable `form_versions` snapshot (v1, v2, …)
  → draft copied to live → `status=published`, `is_active=true`,
  `published_version_id` set. Pause/resume only applies to published
  forms; archive closes the public link.
- Draft/archived forms are not publicly renderable or submittable,
  even via stale links/embeds.

## AI draft generation

`buildAiFormDraft` (`src/lib/forms/generate-draft.ts`) wraps the
existing Urbis purpose engine (11 purposes, industry services) and adds
deterministic prompt extras, each listed in `assumptions` for review:
company/website/budget/timeline/goals/target-locations/attachment
mentions, consent, **conditional branches** ("if they select SEO, ask
about current search traffic" → follow-up field shown only for that
option), multi-step page break, card (one-at-a-time) mode, default
thank-you ending, and the explicit CRM mapping. In a build project the draft
belongs to the builder project/thread (plan, messages, runs, builder
versions, `artifact_ref.form_id`); chat follow-ups ("add a budget
field", "make phone required", "rename …", "remove …") are preview
proposals applied to the draft only.

## Field registry & logic

- 40 field types in `src/lib/form-fields.ts` (unchanged registry);
  `validateFormSchema` (`src/lib/forms/validate.ts`) gates builder
  save, AI generation and publish: unknown types, duplicate ids,
  missing options/rows, bad ranges, broken/unreachable/cyclic
  conditional references, broken/non-numeric calculations, duplicate
  lead-slot mapping, required hidden fields, broken endings/consent.
  Errors block; warnings show in the builder.
- Conditional show/hide (single condition, multi-choice aware),
  calculations (sum × factor, **recomputed server-side**), quiz
  scoring, multi-step (page breaks in classic mode, card mode),
  hidden fields, **URL prefill** (`?prefill_<fieldId>=` or
  `?<fieldId>=`), **answer recall** (`{{fieldId}}`/`{{Label}}` in
  headings/descriptions/help), and **multiple endings** (conditional
  ending by answer, optional https redirect) are supported.
- Required checks respect visibility: a required field hidden by
  logic no longer deadlocks submission, and hidden answers are dropped
  rather than stored (both were audit defects).

## Submissions → CRM (explicit mapping, dedupe, consent)

- Mapping is reviewable before publish (builder card + build-project plan):
  per-field `mapTo` slots (name/email/phone/company/message) plus
  `settings.crmMapping` = target Lead, dedupe by email and/or phone,
  on-duplicate = update (fill blanks, keep history) / review (store
  submission, create no lead, notify) / create, consent field +
  require-consent gate.
- Phone dedupe normalises Indian formats (+91/0/spaces → last 10
  digits); email is case-insensitive. The unique email index race is
  handled by reusing the winner lead.
- Consent is recorded on the submission; when a consent field exists,
  the lead's WhatsApp opt-in follows it. With require-consent on, a
  submission without consent is rejected with a clear message.
- Submissions store `form_version_id` + `form_version_number`,
  `consent`, `lead_action` (created/updated/review/none), `ending_id`,
  `duration_seconds`, answers and quiz score. Responses render answer
  labels from the version each submission answered.
- `submission_limit` and `closes_at` are enforced (limit was
  previously selected but never checked). Honeypot, min-fill-time,
  per-IP rate limit, lead magnet, respondent confirmation
  (`respondent_email`), owner notify email (`notify_email`), admin
  notifications and the `form.submitted` webhook (now with
  slug/version/lead_action/consent) all run in `src/app/f/actions.ts`
  over the pure core in `src/lib/forms/submission.ts`.

## Analytics (only where instrumented)

Views (`view_count`, on public page load), **starts** (`start_count`,
beaconed once on first interaction via `/api/form-start`, rate-limited,
always-204), completions (stored submissions), view→start,
start→submit and view→submit rates, average completion time, and
per-question answer charts on the responses page. Per-question
drop-off is **not** instrumented and is not claimed.

## Honest limits / gaps

- Logic is single-condition show/hide: no AND/OR groups, skip/jump
  branching, required-if rules, or date/number comparison conditions.
- CRM mapping targets Lead/Contact/Desk ticket/Campaign
  subscriber/booking (Phase 4, `docs/CROSS_APP_INTEGRATIONS.md` §5);
  no Account/quote target. Field mapping slots are the existing five.
- Ending redirects must be https on a public host (Phase 7 SSRF
  validation, validator + normalizer agree).
- `payment` field is a numeric amount; there is no Razorpay checkout
  in forms (landing tagline no longer claims payments). `file` stores
  the file name and `signature` a capped data-URL in answers jsonb —
  no storage bucket or virus checks. (Record attachments elsewhere
  are allowlist-checked; see `docs/SECURITY_AND_PERMISSIONS.md`.)
- Success options edited from the Forms list card (redirect, lead
  magnet, landing copy, multi-step) still apply live immediately;
  fields/mapping/endings go through draft → publish.
- View/start counters are read-modify-write (best-effort, like the
  existing view counter) and starts can be inflated by bots that
  interact; submission-limit enforcement has a small race window.
- No save-and-resume, partial submissions, custom domains, or
  per-form asset/image library. Generation is the deterministic Urbis
  engine, not an LLM; complex conditional phrasing outside the
  "if they select X, ask about Y" pattern needs builder editing.
