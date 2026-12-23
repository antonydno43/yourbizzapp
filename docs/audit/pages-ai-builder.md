# Pages / Urbis AI / Custom-App Builder — Phase 0+1 Audit

Scope: Pages website builder, Urbis AI on every surface, Custom
Modules/Custom Apps builder, Studio/build projects. Benchmarks: Zoho
Sites / Wix / Webflow (sites), Zoho Creator / Microsoft Power Apps
(apps), Zoho Zia / Wix AI (prompt building). Method: code read/grep
of routes, actions, `src/lib/urbis/*`, `src/lib/page-flows/*`,
`src/lib/custom-apps/*`, `src/lib/studio/*`, migrations and tests —
not docs. No live DB/browser verification was done in this audit, so
"verified" below means implemented in code **and** covered by tests in
the repo; live behaviour additionally depends on which migrations ram
has applied (see §6). A targeted run during this audit passed 34/34
(`tests/studio-projects.test.ts`, `tests/custom-apps.test.ts`,
`tests/page-edit-rename.test.ts`, `tests/urbis-variety.test.ts`).

Status vocabulary (exactly one per inventory row):
`IMPLEMENTED AND VERIFIED` · `IMPLEMENTED BUT PARTIAL` · `UI ONLY` ·
`MISSING` · `DUPLICATED` · `BLOCKED BY INTEGRATION OR DATABASE` ·
`REQUIRES EXTERNAL PROVIDER`.

## 1. Architecture audit — what Urbis actually is

### 1.1 Deterministic compositional engine, not an LLM

Urbis is a hand-built deterministic engine. There is no model, no
embeddings, no external AI call anywhere in the generation path:

- Understanding = lexicon + scoring: stemming, Damerau edit-distance
  fuzzy match, synonym/concept graph, object-of-verb proximity
  (`src/lib/urbis/semantics.ts:normalizeText/stem/tokenize/editDistance/
  semanticEntityScores/isAmbiguous`, header states "NOT transformer
  embeddings"). Routing/intent = regex + concept scores
  (`parser.ts:parsePrompt/isBuildBrief/honestRedirect`,
  `route.ts:routePrompt/ENTITY_DESTINATIONS`, `do-route.ts:routeDoPrompt`).
- Generation = composition from a knowledge base: industry catalogues
  with services/prices/FAQs/headline+sub+about copy banks/CTAs/themes/
  fonts/layouts/Unsplash image IDs (`knowledge.ts:INDUSTRIES`,
  ~22 industries incl. a generic fallback; `getIndustry`,
  `detectIndustryKey`, `findForeignIndustryTerms` coherence guard).
  `generate.ts:analyzePrompt/generatePageDraft/generateGuidedPage`
  (3,853 lines) composes blocks; `brief-spec.ts:extractBriefSpec/
  extractFlows` parses long briefs (palette, fonts, sections, nav,
  bracket slots, requested flows); `site-plan.ts:buildSitePlan/
  generateSiteFromPlan/generateSiteWithLiveImages` is the multi-page
  plan→build path; `validate-site.ts:validateSite` is the quality
  gate (coherence, gibberish, missing flows, nav exactness).
- Copy is therefore template-bank text with `{name}/{location}/
  {audience}` substitution. It cannot write novel copy about an
  unlisted business, reason about a brief's implications, or answer
  open questions. Unknown industries fall back to generic/derived
  services (`generate.ts:effectiveIndustry/derivedServices`). This is
  the honest ceiling vs Zia/Wix AI and must be stated to users as
  such; it is not a bug to "fix" without a provider decision (§1.2).
- A second, separate deterministic scorer exists for CRM intelligence
  (`src/lib/ai-engine.ts:scoreLead/winProbability`, "ZERO calls to
  external AI services") — see duplicates, §5.

### 1.2 Provider interface: env-gated stub, generation refuses

`src/lib/studio/provider.ts` defines `StudioProvider` with two
implementations:

- `localProvider` — wraps `generatePageDraft`, validates via
  `src/lib/studio/validate-output.ts:validateStructuredOutput`
  (allowlisted section types, schema_version "1.0", rejects unsafe
  HTML/URLs). **But nothing in production calls it**: `getProvider`/
  `localProvider` are referenced only by `tests/studio-projects.test.ts`.
  Real generation calls the engine directly from actions
  (`src/app/dashboard/pages/actions.ts:createGuidedPage`,
  `src/app/dashboard/urbis-actions.ts:executeUrbis`,
  `src/app/dashboard/studio/build-actions.ts:buildSiteAction`).
- `externalProvider` — `providerState()` reports configured only when
  both `URBIS_LLM_PROVIDER` and `URBIS_LLM_API_KEY` are set; even then
  `generate()` **throws** `ProviderNotConfiguredError` ("live external
  generation is not enabled in Studio Phase 1… nothing was generated
  or charged"). Without the key: same throw with a setup hint. The
  only production use of the module is display:
  `src/app/dashboard/ai/page.tsx:BuildProjects` renders provider
  label/cost note/setup hint from `providerState()`.
- Trap: if ram sets both env vars expecting an LLM, `providerState()`
  flips `active:"external"` and the AI page labels it "External LLM:
  <name>", yet every generation path still runs the local engine
  (provider is never invoked) — the UI would claim a provider that
  did no work. `semantics.ts` header similarly promises a future
  LLM re-ranker behind `semanticEntityScores()`; no such code exists.
- `GenerateRequest.context?: ContinuationContext` is accepted by the
  interface and ignored by `localProvider.generate` — the provider
  seam does not yet carry project memory (§2).

Verdict: provider interface is a truthful-refusal stub, not an
adapter. Enabling a real LLM is `REQUIRES EXTERNAL PROVIDER` plus
new code (HTTP client, structured-output enforcement, cost/quota,
fallback), not a config change.

### 1.3 Generation pipeline (three parallel paths)

1. **Pages guided path**: `src/components/guided-page.tsx:
   GuidedPageCreator` (routePrompt → non-page intents hand off to
   `UrbisPanel`; page intents → `GuidedQuestionFlow` in
   `src/components/urbis.tsx`, slots from `questions.ts:
   questionsForRequest` + legacy variant/goal/style) →
   `pages/actions.ts:createGuidedPage` → `generateGuidedPage` →
   `images.ts:enrichPageDraftImages` → `insertPageDraft` into
   `pages` (draft_blocks/draft_design, DB-safe theme fallback).
2. **Universal Urbis path**: console/panel/floating →
   `urbis-actions.ts:previewUrbis` (parse, guided questions, confirm
   card, duplicate-name check) → `executeUrbis` (3,476-line action
   file; per-entity executors, `ai_actions` log + undo payload,
   quota via `src/lib/urbis-quota.ts:checkUrbisQuota`).
3. **Studio project path**: `/dashboard/ai#projects` create →
   `studio/actions.ts:createStudioProject` → `builder_projects` row →
   detail `/dashboard/studio/[id]` → `build-actions.ts:
   generatePlanAction` (`buildSitePlan`, plan stored in
   `builder_projects.plan`) → review → `buildSiteAction`
   (`generateSiteWithLiveImages`, inserts sibling `pages`, version
   snapshot) → `publishSiteAction`; form/app variants in
   `form-actions.ts`/`app-actions.ts`.

All three converge on the same block JSONB (`pages.blocks/
draft_blocks`, block registry in `generate.ts:BLOCK_TYPES/
FUNCTIONAL_BLOCK_TYPES/BLOCK_PALETTE/BLOCK_VARIANTS`) and one public
renderer (`src/app/p/[orgSlug]/[pageSlug]/page.tsx`, 1,380 lines) —
that part is genuinely non-duplicated. The entry/questioning/confirm
layers around it are duplicated (§5).

### 1.4 Variety limits

`variety.ts` is real anti-template machinery: 24 composition
archetypes, stratified sampling with coprime strides
(`stratifiedIndex/stratifiedPick`) so consecutive generations of the
same prompt differ in layout/theme/copy until pools exhaust; 24
themes (`generate.ts:PAGE_THEMES`), hero 6 layouts, per-block
variants. Explicit seed = reproducible (`resolveSeed`,
`freshGenerationSeed`); tests prove same-prompt-5× distinctness
(`tests/urbis-variety.test.ts`, passed in this audit).

Limits that remain, by construction:

- Finite pools: 24 archetypes × 24 themes × small copy banks per
  industry (headlines/subs/abouts are single-digit lists in
  `knowledge.ts`). Two different businesses in one industry get the
  same sentences with name/location swapped; regeneration cycles
  back once a pool is exhausted (stride visits every entry, then
  repeats).
- Brief fidelity vs variety trade-off is hard-coded: detailed briefs
  pin sections/flows (`brief-spec.ts`), so variety shrinks to
  styling; open prompts vary more but say less that is specific.
- Services/prices/FAQs for a known industry are the catalogue's, not
  the user's, unless named in the prompt (`parsePromptServices`).
  Invented catalogue prices on a real business site are a trust risk
  the plan/assumptions must surface (partially done via
  `SitePlan.assumptions`).

### 1.5 Image sourcing

`images.ts` (750 lines): live search at generation time from Openverse
+ Wikimedia Commons (no key), commercial-licence filter
(`licenceAllowed`: CC0/PD/CC BY/CC BY-SA only, NC/ND rejected),
relevance scoring (`imageMatchesQuery/imageRelevance`), URL
verification with browser-Referer semantics, blocked-host list
(StockSnap hotlink failure), ~3s shared budget, 6h cache, attribution
stored in blocks. Fallback chain: live → curated Unsplash IDs from
`knowledge.ts` → gradient/letter placeholder in renderer.
`site-plan.ts` only places verified images (no gallery rather than
letter tiles). Honest limits: anonymous Openverse rate limits,
relevance is keyword-based (wrong-but-plausible photos possible),
hotlinked third-party URLs can rot after publish (no re-hosting/
storage copy), and pre-existing pages keep broken images until
regenerated. No image generation, no user upload pipeline in Pages
editor evidence, no alt-text authoring flow beyond generated values.

## 2. Continuation / editing failure analysis

### 2.1 Project memory: stored, mostly not read back into generation

- Persisted: `builder_projects` (brief/plan/summary/page_id/
  artifact_ref/active+published version), `builder_threads`,
  `builder_messages`, `builder_runs`, `builder_versions`
  (migration `20261219140000_builder_projects.sql`, RLS member-read/
  editor-write). Rolling summary capped at 12 lines × 240 chars
  (`studio/types.ts:rollSummary`), folded only from brief + user
  follow-ups (`projects.ts:createProjectFromBrief/appendFollowUp`) —
  assistant outcomes, applied edits and publish events are **not**
  folded in, so the summary drifts from actual state.
- `projects.ts:loadContinuationContext` (brief+plan+summary+20 recent
  messages+page blocks) exists and is tested, but **has no production
  caller** (grep: only definition + tests). Follow-up handling in
  `studio/actions.ts:sendStudioMessage` does not load it; it reads
  current draft blocks / form draft / app plan directly and runs
  regex edit intents. So "memory" = current artifact state + chat
  transcript display, not context-aware generation. A follow-up like
  "make it like we discussed, but cheaper" has nothing to resolve
  against.
- Pages editor chat is a second memory: turns in `builder_messages`
  via `pages/editor-actions.ts:loadPageChat/appendPageChat` (project
  auto-created on first chat, linked by `page_id`), with localStorage
  mirror/fallback (`page-builder.tsx` chatKey). Pre-migration,
  history is device-local and only new turns sync up later. The
  editor chat does not read Studio plan/summary, and Studio chat does
  not read editor-chat turns as context (same tables, different
  thread selection: editor uses first thread of the page's project;
  Studio uses `getOrCreateThread` — they can diverge or collide
  depending on creation order).
- Universal Urbis has no conversational memory at all: `ai_actions`
  is an audit/undo log; each prompt is parsed standalone
  (`previewUrbis/executeUrbis`), chips/suggestions are derived from
  workspace data (`suggestions.ts:buildUrbisChips`), not dialogue.

### 2.2 Versioning

- Studio: immutable snapshots in `builder_versions` on build,
  publish, chat-edit apply and rollback (`projects.ts:createVersion`;
  `build-actions.ts:rollbackVersionAction` restores snapshot into
  **draft** and records a new version; app equivalent
  `app-actions.ts:rollbackCustomAppAction`). Rollback is
  draft-only — publish gate still applies. Good model.
- Gaps: snapshot content is partial (site rollback restores
  blocks/theme/design per page id; deleted pages fail per-page with
  a count message; SEO/slug/nav/redirects/form bindings outside
  blocks are not in the snapshot). Chat-edit apply snapshots only
  the one edited page. Manual canvas edits in Pages create **no**
  version — a page edited only in the canvas has draft vs live and
  in-session undo/redo (`page-builder.tsx` undoStack, cap 50) but no
  durable history/rollback. Version numbers are read-max+1 without a
  transaction (`createVersion`), so concurrent creates can collide
  on `unique(project_id, version_number)`.

### 2.3 Small-edit preservation

- Engine level: `edit-intents.ts:applyEditIntent` clones blocks,
  never mutates input, returns summary + `changedSectionIds`;
  ambiguous targets return `needsClarification` + did-you-mean
  `choices` with blocks unchanged (`rankSectionMatches/
  sectionChoices/applySectionAction`); `page-ai.ts:applyPagePrompt`
  splits multi-clause prompts (`splitEditClauses`) and layers
  improve-copy/layout transforms. Editor shows confirm card before
  apply; Studio stores a pending proposal in `builder_messages.
  payload` and applies on tap. This is the strongest part of the
  builder and is well tested (`tests/page-edit-rename.test.ts`,
  `tests/editor-did-you-mean.test.ts`, `tests/pages-canvas.test.ts`).
- Preservation risks at write time: apply writes the **whole**
  `draft_blocks` array captured at proposal time
  (`build-actions.ts:applyProposalAction`) with no check that the
  draft changed since (no updated_at/version guard) — a canvas edit
  made between proposal and Apply is silently overwritten. Same
  last-write-wins shape in canvas autosave (`pages/actions.ts:
  savePageDraft`, whole payload). No optimistic concurrency anywhere
  in Pages/Studio writes.
- Surface asymmetry (concrete failure mode): editor chat calls
  `applyPagePrompt(blocks, text, selectedId, {pageTitle})` —
  multi-clause, selected-section aware. Studio chat calls
  `applyEditIntent(blocks, content)` with **no options**: no
  pageTitle (so a rename's `result.pageTitle` is dropped — the
  proposal payload in `sendStudioMessage` stores blocks/theme/design
  only, and `applyProposalAction` never writes `title`), no phone/
  email (WhatsApp/call buttons get no real target), no formSlug, no
  customModules list, no multi-clause splitting. The same sentence
  therefore works in the editor and half-works in Studio. Rename
  SRIA→SRI class failures live exactly in this seam.
- Unknown phrasing dead-ends: unrecognised edit → `applyPagePrompt`
  returns null → editor "couldn't tell" + chips; Studio appends a
  "could not turn that into a page change" ack. There is no
  fallback interpretation layer (by design, §1.1), so vocabulary
  coverage in `edit-intents.ts` (2,234 lines of regex) is the
  ceiling; every new phrasing is a code change + test.
- Continuation state machine (`studio/types.ts:
  detectContinuationIntent/resolveContinuationAction`) is regex on
  affirmations/continue/add/connect/edit verbs. "yes, but change the
  heading first" is excluded from build by the change-verb guard and
  falls to edit; "add a form" inside a website project routes by
  artifact word but `sendStudioMessage` then tries page→form→app
  proposals in fixed order, so intent and execution can mismatch
  when a project has both a page and a form/app plan.

### 2.4 Known failure modes evidenced in code/tests

- Theme constraint: generation emits 24 themes, DB check originally
  allowed 4; writes retry with DB-safe theme and carry true tokens in
  design JSONB (`generate.ts:dbSafePageTheme/pageThemeDesign/
  pageThemeWriteAttempts`, migration `20261221200000` widens).
  Until that migration is applied, correctness depends on every
  write path using the retry helper — rollback/apply paths do;
  any new path that forgets reintroduces `pages_theme_check` errors.
- Duplicate names: `pages/actions.ts:checkDuplicateName` +
  structured warning in creators; slug collisions auto-suffix.
  Duplicate *business* names across sibling pages of one site are
  still possible via separate creates (no site entity — §3).
- Junk input: `parser.ts:isJunkName`, title validation in Studio
  create; but guided Pages path relies on routePrompt classification
  — a misclassified prompt creates the wrong artifact type, with
  undo (`undoUrbis`) as the remedy rather than prevention.
- Quota/rate: `urbis-quota.ts` fail-closed counting from
  ai_actions/tool_runs/builder_runs; cross-instance race documented
  in-file. A missing audit table pauses Urbis execution entirely —
  correct but user-visible as "AI stopped working" after a missed
  migration.

## 3. Pages builder vs Zoho Sites / Wix / Webflow

What exists is a section/block builder over JSONB, not a free-form
canvas: ~26 palette blocks (`generate.ts:BLOCK_PALETTE`) grouped
Embed-an-app / Sell-&-book / Content / Media-&-style, each with
variants, align/bg/card-style tokens (`sectionStyleFor`), inline text
editing, drag reorder, device frames (desktop/tablet 768/mobile 390
with logical-width scaling in `page-builder.tsx`), draft autosave →
publish, private draft preview route
(`dashboard/pages/[id]/preview`), templates gallery, blank create,
duplicate/soft-delete/restore, multi-page sites as sibling `pages`
rows with shared nav sync (`pages/actions.ts:addSitePage/
listSitePages/syncSiteNavToSiblings`, `site-pages-panel.tsx`),
redirects (`page_redirects`, migration `20261222140000`, public route
permanent-redirects), SEO title/description/noindex/social image +
`generateMetadata` on the public route, views counter + enquiry/order
counts (`editor-actions.ts:loadPageAnalytics`, `page-flows/
analytics.ts`), and genuinely wired functional blocks: live menu/
order/reservation/enquiry/catering/support/reviews/newsletter/
WhatsApp/custom-list (`src/lib/page-flows/*`, `src/app/p/actions.ts`,
idempotency + `page_flow_submissions/page_flow_events`, migration
`20261219200000`). Cross-app embeds reference owning records rather
than copying (`cross-app-embeds.ts:embeddedFormSlugs/
resolveEmbeddedForm`; form quick-edit in canvas writes the same
`web_forms` row via `pages/embed-actions.ts:quickEditEmbeddedForm`,
inline→Forms conversion exists). That integration depth is ahead of
Zoho Sites for this suite's own apps and is the differentiator.

Against the benchmark bar, missing/partial: no custom domain/SSL
(public URL is `/p/<orgSlug>/<pageSlug>` only; parser even redirects
"custom domain" prompts to Settings where no such feature is
evidenced in Pages), no blog/CMS collections, no member areas/
password pages, no multilingual, no A/B testing/heatmaps, no custom
CSS/JS/embed-code block, no per-breakpoint style editing (device
frames preview one responsive layout), no global styles/design
system beyond theme+design JSONB, no site entity (a "website" is
sibling pages + nav sync by convention; no site settings, favicon,
header/footer as shared objects), no page version history outside
Studio, no collaboration/comments, analytics is counters not
sessions/sources/funnels. Webflow-class layout control (grid/flex,
classes, interactions) is absent by design; Wix-class app market/
media manager absent. Positioning must be "business pages wired into
YourBizz", not a Wix/Webflow replacement.

## 4. Custom app builder vs Zoho Creator / Power Apps

Model: an app = `custom_modules` rows sharing `app_key`, records in
`custom_records.values` JSONB (migrations `20261216170000` core,
`20261219170000` draft/publish/test-env, `20261223170000` RLS
hardening). Plan generation `custom-apps/plan.ts:planCustomApp`:
8 domain packs (rental, library, fleet, clinic, school, asset,
event, recruiting) matched by regex, else explicit entities parsed
from the brief ("track X, Y and Z", max 6), else single tracker;
`enrichFromPrompt` adds computed totals/visibility/approval-ish
fields when the brief implies them. Lifecycle in
`studio/app-actions.ts` + `custom-apps/service.ts`: plan review →
draft modules (`draft_fields/draft_config`) → sample records in
isolated test env → publish (destructive diff gate
`plan.ts:diffSchema/publishDecision`: remove entity/field, type
change, dropped option, tightened required, widened permissions need
explicit approval) → rollback to snapshot as draft. Screens are
URL-driven list/detail/form/dashboard over `/dashboard/modules/
[slug]` (`screens.ts:parseScreen/screenHref/groupApps`,
`custom-app-editor.tsx` visual editor, manual module create in
`dashboard/modules/*`).

Capability assessment:

- **Schemas**: 14 field types (text/textarea/number/currency/date/
  datetime/select/multi-select/checkbox/email/phone/lookup/user/
  computed), required/unique/defaults, validation spec (min/max/
  length/pattern/message) enforced in `plan.ts:validateRecordValues`
  and again in `service.ts:validatePowerAppRecord`. No file/image
  field (deliberately omitted — no storage wiring, stated in
  `plan.ts` header), no rich text, no signature/barcode/location,
  no subform/repeating section, no auto-number.
- **Relationships**: single lookup per field → `related_record_id`
  (one FK column per record, so effectively one primary relation is
  stored relationally; other lookups live in values JSONB),
  related-records lists (`screens.ts:relatedRecords/lookupLinks`),
  contact/account links with org-integrity trigger. No many-to-many,
  no rollup/aggregate fields across relations, no cascade rules.
- **Formulas**: computed fields = safe arithmetic over sibling
  numeric fields (`expressions.ts:parseFormula/evaluateFormula`,
  allowlisted AST, no eval). No string/date functions, no cross-
  record lookup in formulas, no Power Fx-style function library.
  Validation rules + field visibility use the same expression AST
  (`visibleIf`, `$field/$user/$this` refs, fail-closed).
- **Visibility**: field `visibleIf` + role-based `visibleRoles`/
  `fieldVisibility`; hidden fields dropped on submit. Screen specs
  (list/detail/form/dashboard widgets count/group_by/sum) in config;
  no free-form screen designer, no per-role screens, charts limited
  to widget kinds.
- **Permissions**: per-entity view/edit/delete role lists + record
  scope own/team/org, enforced in app layer (`plan.ts:
  canModuleAccess`, `service.ts:moduleAccessConfig/scopeOwnerIds`)
  **and**, since `20261223170000`, in RLS (`custom_module_can/
  custom_record_access` + guard trigger). Honest limits stated in
  that migration: RLS cannot strip restricted field keys from
  `values` JSONB for a role that may view the record (direct
  PostgREST read leaks field values); `team` scope has no team table
  and fails closed to own-only in RLS. No per-user sharing, no
  field-level edit (only view) permission, custom roles not modelled
  (fixed owner/admin/manager/rep/viewer).
- **Publish/rollback**: draft/published/archived per module, version
  counter bumped on publish, snapshot rollback via Studio versions.
  No environment promotion beyond test/live records, no solution
  export/import, no ALM/packaging, publish is per-app not atomic
  across entities (partial publish states possible; service reports
  per-entity results).
- **Sample isolation**: samples are `environment='test'` +
  `is_sample`, DB check forbids sample+live, excluded from live
  lists/search/analytics, never fire workflows; seed/clear actions
  exist. Test records are manager-only under hardened RLS.
- **Automation/connectors**: `custom_record.created/updated`
  workflow triggers (existing Automation engine), suggested workflows
  installed inactive on publish. No Creator-style Deluge scripting,
  no custom functions, no external connectors/APIs from an app, no
  public/portal access to a custom app (Pages custom-list embed is
  read-only display of allowlisted public fields), no offline/mobile
  app — web only, consistent with the standing web-only rule.

Vs Creator/Power Apps this is a credible departmental tracker builder
with unusually good publish safety, not a low-code platform: the gaps
are scripting, connectors, file fields, many-to-many, and screen
design freedom.

## 5. Inventory

### 5.1 Pages

| Feature | Status | Evidence |
|---|---|---|
| Block/section builder, palette, variants, inline edit, drag reorder | IMPLEMENTED AND VERIFIED | `components/page-builder.tsx`, `generate.ts:BLOCK_PALETTE/createPaletteBlock`, `tests/pages-canvas.test.ts` |
| Draft autosave → publish, private draft preview | IMPLEMENTED AND VERIFIED | `pages/actions.ts:savePageDraft/publishPageDraft`, `pages/[id]/preview/page.tsx`, `tests/page-multipage.test.ts` |
| Device preview desktop/tablet/mobile | IMPLEMENTED BUT PARTIAL | logical-width frames in `page-builder.tsx:DEVICE_LOGICAL/deviceVisualWidth`; one responsive layout, no per-breakpoint styles; `tests/page-analytics-device.test.ts` |
| Multi-page site, shared nav, add page | IMPLEMENTED BUT PARTIAL | `pages/actions.ts:addSitePage/syncSiteNavToSiblings`, `components/site-pages-panel.tsx`; no site entity/settings object |
| Redirects for renamed/retired slugs | IMPLEMENTED AND VERIFIED | `page_redirects` (`20261222140000`), `pages/actions.ts:createPageRedirect`, public route `permanentRedirect` |
| Templates gallery, blank page, duplicate, soft-delete/restore | IMPLEMENTED AND VERIFIED | `components/pages-list/*`, `pages/actions.ts:createFromTemplate/duplicatePage/deletePage/restorePage` |
| SEO title/description/noindex/social image, metadata | IMPLEMENTED BUT PARTIAL | `pages` columns (`20261218190000`), public `generateMetadata`; no sitemap/robots/canonical/schema evidenced |
| Functional blocks (menu/order/reservation/enquiry/catering/support/reviews/newsletter/WhatsApp) | IMPLEMENTED AND VERIFIED | `src/lib/page-flows/*`, `src/app/p/actions.ts`, `page_flow_submissions`; `tests/storefront-flows.test.ts`, `tests/page-enquiry.test.ts` |
| Cross-app embeds referencing owning records (Forms/Inventory/Reviews/custom-list) | IMPLEMENTED AND VERIFIED | `cross-app-embeds.ts`, `pages/embed-actions.ts:quickEditEmbeddedForm/convertInlineFormToForms`, `tests/page-embed-style.test.ts` |
| Page analytics (views/enquiries/orders) | IMPLEMENTED BUT PARTIAL | `pages.views`, `editor-actions.ts:loadPageAnalytics`, `page-flows/analytics.ts`; counters only, QA orders included |
| Page version history / rollback in Pages | MISSING | versions only via Studio `builder_versions`; canvas has in-session undo only |
| Custom domain + SSL | MISSING | public route `/p/[orgSlug]/[pageSlug]` only; no domain table/UI in Pages |
| Blog / CMS collections | MISSING | no collection/post tables or routes in Pages scope |
| Member areas / password-protected pages | MISSING | public route serves published pages to anyone; RLS `pages_select` published=public |
| Multilingual pages | MISSING | no locale columns/routes |
| Custom CSS/JS / embed-code block | MISSING | block registry is closed (`BLOCK_TYPES`); structured-output validator rejects unsafe HTML |
| A/B testing, heatmaps, funnel analytics | MISSING | no experiment/event-model beyond flow events + counters |
| Collaboration, comments, presence | MISSING | no such tables/UI; last-write-wins saves |
| Media manager / image upload & re-hosting | IMPLEMENTED BUT PARTIAL | live-search + curated URLs (`images.ts`); no upload/storage copy, hotlink rot risk |

### 5.2 Urbis AI (all surfaces)

| Feature | Status | Evidence |
|---|---|---|
| Deterministic NL routing to destination app (create/update/delete/search/report) | IMPLEMENTED AND VERIFIED | `parser.ts:parsePrompt`, `route.ts:ENTITY_DESTINATIONS`, `semantics.ts`; `tests/urbis-routing.test.ts`, `tests/urbis-semantics.test.ts` |
| Confirm/edit/cancel card, duplicate-record choice, undo | IMPLEMENTED AND VERIFIED | `urbis-actions.ts:previewUrbis/executeUrbis/undoUrbis`, `ai_actions.undo_payload`, `tests/urbis-clarify-confirm.test.ts` |
| Guided questions (tailored slots, Next/Back, typed answers) | IMPLEMENTED AND VERIFIED | `questions.ts:questionsForRequest/applyGuidedAnswers`, `components/urbis.tsx:GuidedQuestionFlow`, `tests/guided-questions.test.ts` |
| Website generation from prompt/brief (single page) | IMPLEMENTED BUT PARTIAL | `generate.ts:generateGuidedPage`, `brief-spec.ts`; template-bank copy ceiling §1.1/1.4, `tests/urbis-brief.test.ts` |
| Multi-page site plan → review → build → publish | IMPLEMENTED BUT PARTIAL | `site-plan.ts:buildSitePlan/generateSiteWithLiveImages`, `studio/build-actions.ts`; plan quality bounded by KB |
| Generation variety (same prompt → different design) | IMPLEMENTED AND VERIFIED | `variety.ts:stratifiedPick`, 24 archetypes/themes; `tests/urbis-variety.test.ts` passed in audit |
| Live rights-cleared image search | IMPLEMENTED BUT PARTIAL | `images.ts:searchLiveImages/licenceAllowed/verifyImageUrls`; rate limits, keyword relevance, hotlinking |
| In-editor chat edits, did-you-mean choices, suggestion chips | IMPLEMENTED AND VERIFIED | `edit-intents.ts:applyEditIntent/rankSectionMatches`, `page-ai.ts:applyPagePrompt`; `tests/page-edit-rename.test.ts`, `tests/editor-did-you-mean.test.ts` |
| Studio chat edits (same intents) | IMPLEMENTED BUT PARTIAL | `studio/actions.ts:sendStudioMessage` calls `applyEditIntent` with no options — pageTitle/phone/modules dropped, no multi-clause (§2.3) |
| Form generation + form chat edits | IMPLEMENTED BUT PARTIAL | `generate.ts:generateFormDraft/inferFormFields`, `studio/form-actions.ts`; bounded by form-purpose catalogue |
| Workflow/module/campaign etc. generation by prompt | IMPLEMENTED BUT PARTIAL | `generate.ts:inferWorkflow/inferModuleFields`, `urbis-actions.ts` executors; subset depth per entity |
| Do/Insights tools (allowlisted cross-app actions) | IMPLEMENTED BUT PARTIAL | `do-route.ts:routeDoPrompt`, integration tools; unavailable capabilities answer honestly (`unavailableCapability`) |
| Honest redirects for unsupported asks | IMPLEMENTED AND VERIFIED | `parser.ts:honestRedirect` (approvals/billing/import/settings/…), `tests/urbis-vocabulary.test.ts` |
| Suggestions/chips from workspace data | IMPLEMENTED AND VERIFIED | `suggestions.ts:buildUrbisChips`, `urbis-actions.ts:urbisChips/urbisSuggestions` |
| Quota + rate limiting, fail-closed | IMPLEMENTED BUT PARTIAL | `urbis-quota.ts:checkUrbisQuota`; cross-instance race documented in-file |
| Conversational memory in universal Urbis | MISSING | `ai_actions` is audit log; prompts parsed standalone |
| Novel copy / open-ended reasoning (LLM-class) | REQUIRES EXTERNAL PROVIDER | §1.1–1.2; no model in path |
| External LLM provider adapter | REQUIRES EXTERNAL PROVIDER | `studio/provider.ts:externalProvider` throws even when env configured; never called in production |
| Provider status display on AI page | UI ONLY | `ai/page.tsx:BuildProjects` renders `providerState()`; setting env vars flips label with no generation change (§1.2 trap) |
| Voice input, image-input (screenshot→site) | MISSING | no such code in Urbis surfaces |

### 5.3 Studio / build projects

| Feature | Status | Evidence |
|---|---|---|
| Persistent projects (brief/plan/chat/versions), list on AI page | IMPLEMENTED AND VERIFIED | `builder_*` tables (`20261219140000`), `studio/projects.ts`, `ai/page.tsx:BuildProjects`, `tests/studio-projects.test.ts` |
| Project detail: plan/build/publish, form & app variants, version timeline | IMPLEMENTED AND VERIFIED | `dashboard/studio/[id]/page.tsx`, `build-actions.ts`, `form-actions.ts`, `app-actions.ts`; `tests/studio-site.test.ts`, `tests/studio-forms.test.ts` |
| Continuation state machine (continue/yes/add/connect) | IMPLEMENTED BUT PARTIAL | `studio/types.ts:detectContinuationIntent/resolveContinuationAction`; regex-only, artifact-order mismatch (§2.3) |
| Rolling project summary | IMPLEMENTED BUT PARTIAL | `rollSummary` 12×240 cap; outcomes not folded in |
| Continuation context package | UI ONLY | `projects.ts:loadContinuationContext` + types exist; no production caller, provider ignores `context` |
| Version snapshots + draft rollback (site/form/app) | IMPLEMENTED BUT PARTIAL | `createVersion`, `rollbackVersionAction/rollbackCustomAppAction`; partial snapshots, no concurrency guard |
| Archive/delete project | IMPLEMENTED AND VERIFIED | `studio/actions.ts:archiveStudioProject/deleteStudioProject` |
| Workflow/dashboard/mixed project types | IMPLEMENTED BUT PARTIAL | types/statuses in schema + `inferProjectType`; build flows exist for website/form/custom_app only |
| Studio as separate nav app | DUPLICATED | list route redirects to `/dashboard/ai#projects`; detail still `/dashboard/studio/[id]` — one product, two addresses/names |

### 5.4 Custom Modules / Custom Apps

| Feature | Status | Evidence |
|---|---|---|
| Manual module builder + record CRUD, search/filter/sort/paginate | IMPLEMENTED AND VERIFIED | `dashboard/modules/*`, `screens.ts:filterRecords/sortRecords/paginate`, `tests/page-links-screens.test.ts` |
| AI plan generation (packs + explicit entities) | IMPLEMENTED BUT PARTIAL | `plan.ts:planCustomApp/PACKS/enrichFromPrompt`; 8 packs, regex matching |
| Visual schema editor | IMPLEMENTED AND VERIFIED | `components/custom-app-editor.tsx`, `screens.ts:sanitizeEditorPayload/destructiveFieldChanges` |
| Field types incl. lookup/user/computed/multi-select/datetime | IMPLEMENTED AND VERIFIED | `plan.ts:FIELD_TYPES/AppField`, `tests/powerapps-engine.test.ts` |
| Validation, unique, defaults, required | IMPLEMENTED AND VERIFIED | `plan.ts:validateRecordValues`, `service.ts:validatePowerAppRecord` |
| Computed formula fields (arithmetic) | IMPLEMENTED BUT PARTIAL | `expressions.ts:parseFormula/evaluateFormula`; sibling numerics only, no functions |
| Visibility rules (visibleIf) + validation rules | IMPLEMENTED AND VERIFIED | `expressions.ts:evaluateExpression` fail-closed, `plan.ts:ValidationRule` |
| Relationships (lookup, related lists) | IMPLEMENTED BUT PARTIAL | `related_record_id` single FK + values JSONB; no many-to-many/rollups |
| Screens list/detail/form/dashboard widgets | IMPLEMENTED BUT PARTIAL | `plan.ts:ScreenSpec`, `screens.ts:computeWidgets`; fixed screen kinds, no designer |
| Per-entity permissions + record scope | IMPLEMENTED BUT PARTIAL | app layer + RLS (`20261223170000`); field-value leak via direct PostgREST, team scope own-only |
| Draft/publish lifecycle + destructive-change gate | IMPLEMENTED AND VERIFIED | `plan.ts:diffSchema/publishDecision`, `service.ts` publish path, `tests/custom-apps.test.ts` |
| Sample/test environment isolation | IMPLEMENTED AND VERIFIED | `environment/is_sample` + DB check (`20261219170000`), seed/clear actions |
| Rollback to version snapshot | IMPLEMENTED BUT PARTIAL | `app-actions.ts:rollbackCustomAppAction`; draft-only, publish gate reapplies |
| Automation triggers + suggested workflows | IMPLEMENTED BUT PARTIAL | `custom_record.created/updated` trigger widening; workflows installed inactive |
| Public embed of module list on Pages | IMPLEMENTED BUT PARTIAL | `custom-list` block, public-field allowlist (`AppField.public`); read-only |
| File/image/signature fields | MISSING | deliberately omitted, no storage wiring (`plan.ts` header) |
| Scripting/custom functions (Deluge/Power Fx class) | MISSING | expression AST only, by design |
| External connectors/APIs from custom app | MISSING | no connector code in custom-apps |
| Portal/public app access, offline, native app | MISSING | dashboard-only, web-only rule |
| Solution export/import, ALM | MISSING | no packaging code |

### 5.5 Database / integration blockers

| Feature | Status | Evidence |
|---|---|---|
| Pages/Urbis tables (`pages`, `ai_actions`, `ai_patterns`) | BLOCKED BY INTEGRATION OR DATABASE | `20261218180000`; list UI degrades with migration banner if absent |
| Pages pro/canvas columns (draft_*, design, views, deleted_at, SEO extras) | BLOCKED BY INTEGRATION OR DATABASE | `20261218190000`, `20261218210000`; code falls back to base columns |
| Builder project tables | BLOCKED BY INTEGRATION OR DATABASE | `20261219140000`; editor chat falls back to localStorage |
| Custom-app lifecycle columns + RLS hardening | BLOCKED BY INTEGRATION OR DATABASE | `20261219170000`, `20261223170000`; without hardening, permissions are app-layer only |
| Page flows idempotency/QA store | BLOCKED BY INTEGRATION OR DATABASE | `20261219200000`; flows degrade and say so in steps |
| Theme widening to 24 themes | BLOCKED BY INTEGRATION OR DATABASE | `20261221200000`; DB-safe-theme retry covers writes meanwhile |
| Page redirects table | BLOCKED BY INTEGRATION OR DATABASE | `20261222140000`; redirect actions report missing table |

Whether each migration is applied in production is unconfirmed from
code; combined one-paste files exist outside the repo. Any "live"
claim for the rows above needs ram's confirmation or a live probe.

## 6. Duplicates / parallel surfaces

1. **Five Urbis entry surfaces, three questioning/confirm stacks**:
   AI-page console (`components/urbis/console.tsx`), compact panel +
   floating orb (`components/urbis.tsx:UrbisPanel/UrbisFloating`,
   mounted in dashboard layout + several app pages), Pages guided
   creator (`guided-page.tsx`), Pages editor chat
   (`page-builder-chat.tsx` + `page-builder.tsx`), Studio project
   chat (`studio/[id]` + `sendStudioMessage`). They share the engine
   but not the interaction layer: guided flow exists in console/
   panel/Pages variants; editor chat applies via confirm card
   client-side; Studio chat via pending-proposal messages; universal
   Urbis via `ai_actions` confirm. Same intent, four behaviours —
   the §2.3 asymmetry is the direct cost.
2. **Three generation entry paths** (§1.3) with different plan/
   review/duplicate handling for the same artifact (a website can be
   created via Pages guided, universal Urbis, or Studio plan→build,
   landing with different metadata/versioning: only Studio creates
   versions; only universal Urbis logs `ai_actions` undo).
3. **Two chat stores**: `ai_actions` (universal) vs
   `builder_messages` (Studio + editor) vs localStorage mirror —
   history is fragmented by surface; editor auto-creates a builder
   project, so Pages-first users acquire Studio projects implicitly.
4. **Studio naming**: list merged into AI page, detail under
   `/dashboard/studio/*`, code in `src/lib/studio/*`, UI copy says
   "Build projects" — one feature, three names (violates the
   one-AI/no-duplicate-surface rule in presentation if not in code).
5. **Custom-apps triple core**: `plan.ts` (plan/validate/permissions),
   `service.ts` (DB shell + second validator `validatePowerAppRecord`,
   second visibility/formula helpers, alias normalisation),
   `screens.ts` (third visibility/formula/screen-field layer).
   Aliases (`visible_roles`, `formula/expression/computedFormula`,
   type spellings) are read tolerantly in multiple places — drift
   risk every time a field property is added.
6. **Two "AI engines"**: `src/lib/ai-engine.ts` (CRM scoring) vs
   `src/lib/urbis/*` — both deterministic, separately named/branded
   in UI ("Intelligence" vs "Urbis"), no shared explanation layer.
7. **Manual vs AI module creation**: `dashboard/modules` manual
   parser (`service.ts:parseManualModuleFields`) vs Studio plan vs
   universal-Urbis module create — three schema authoring paths into
   the same tables with different validation strictness.
8. **Templates vs generated**: template gallery
   (`pages-list/template-gallery.tsx`) composes from the same
   generator with fixed prompts — a second catalogue to keep in sync
   with industry KB changes.

## 7. Missing / partial register (priority order)

P0 — correctness/trust:
- Studio chat rename/title + options parity with editor chat (§2.3).
- Proposal-apply / autosave overwrite without concurrency check.
- Provider label trap: env vars flip UI to "External LLM" while
  local engine does the work (§1.2).
- Catalogue prices/services published as if the business's own;
  assumptions surfacing in plan review.
- Field-level permission leak via direct PostgREST `values` read
  (documented in `20261223170000`); needs service-role reads or
  column revoke decision.

P1 — continuation depth:
- Wire `loadContinuationContext` into follow-up handling (or delete
  it); fold outcomes into rolling summary; unify editor/Studio
  thread selection; multi-clause + selected-section parity.
- Durable page version history for canvas-only edits.
- Vocabulary coverage process for edit intents (trial harness →
  failing phrasings → intents), since regex is the ceiling.

P2 — builder depth:
- Site entity (settings, favicon, shared header/footer), sitemap/
  canonical/schema SEO, media upload/re-hosting.
- Custom domain (requires external provider/DNS + SSL automation).
- Custom apps: file field (storage), many-to-many, formula
  functions, team scope table, per-field edit permission.
- Analytics beyond counters (sources, per-block conversion).

P3 — platform:
- Blog/CMS, member areas, multilingual, A/B tests.
- LLM provider implementation behind `StudioProvider` with
  structured-output validation + cost controls (external provider
  decision required; local engine remains fallback).
- Solution export/import for custom apps; connectors.

## 8. Roadmap inputs for Phases 5–7

- **Phase 5 (consolidate)**: one Urbis interaction stack — extract
  shared confirm/question/proposal components used by console, panel,
  Pages guided, editor chat and Studio chat; single `applyEditIntent`
  call contract (options always passed: pageTitle, phone/email,
  formSlug, customModules, selected section, multi-clause); rename
  Studio surfaces to Build projects everywhere or restore one name;
  merge custom-apps validators into one core (plan = pure schema,
  service = DB only, screens = rendering only); optimistic-concurrency
  token on `pages` draft writes and proposal apply.
- **Phase 6 (continuation/memory)**: make project memory real —
  load continuation context in `sendStudioMessage`, fold applied
  edits/publish outcomes into summary, one thread per project shared
  by editor + Studio, page versions on canvas publish; trial-harness
  expansion for edit phrasings with did-you-mean as the fallback,
  never dead-end acks.
- **Phase 7 (depth/provider)**: decide external LLM explicitly —
  either implement `externalProvider` properly (structured output
  through `validate-output.ts`, quota/cost display, local fallback,
  provider label only when actually used) or remove the env-gated
  label path so UI never claims an unused provider. In parallel:
  custom domain, media re-hosting, site entity + SEO completeness,
  custom-app file fields/many-to-many/team scope. Keep the honest
  deterministic-engine positioning until a provider actually ships;
  do not market template composition as LLM generation.
