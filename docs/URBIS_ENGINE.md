# Urbis Engine — honest architecture (2026-12-21)

Companion: `docs/URBIS_RESEARCH_NOTES.md` (competitor patterns),
`docs/URBIS_ARCHITECTURE.md` (platform/phases), `docs/IMPLEMENTATION_STATUS.md`
(acceptance state). This file explains **how Urbis actually works today**,
why output can still feel templated (ram rates Pages 5/100, Urbis UI very
poor — that verdict stands until a live retest passes), and the roadmap to
close the gap **without a paid API key**.

## 0. The one-sentence truth

Urbis is a **deterministic, own-engine compositional generator**: it parses
words with a hand-built lexicon/scoring layer, extracts a structured brief,
then composes a page/form/app/action from a knowledge base + allowlisted
blocks/tools, varying choices with a seeded PRNG. It is **not an LLM**, has
no transformer, no trained weights, no embeddings model, and makes zero
external AI calls by default. An env-gated LLM adapter exists
(`URBIS_LLM_PROVIDER`/`URBIS_LLM_API_KEY`, off, currently refusing rather
than faking) — it is not the product and must never be described as live.

That constraint is workable — Wix/Zoho/Youform *UX patterns* (plan first,
3 directions, proposal accept/reject, destination-app routing) are mostly
product design, not model magic — but it caps novel copy and open-domain
understanding. See §6 for exactly where the ceiling is.

## 1. Pipeline as built (`src/lib/urbis/`, ~8,300 lines)

```
prompt (any surface)
  │
  ├─ 1 TOKENIZE + NORMALIZE      semantics.ts: normalizeText, tokenize, stem
  ├─ 2 SEMANTIC INTENT           semantics.ts: semanticEntityScores + isAmbiguous
  │                              parser.ts: parsePrompt (kind, fields, confidence)
  │                              route.ts: routePrompt (surface deliberately ignored)
  │                              do-route.ts: routeDoPrompt → allowlisted tool + args
  ├─ 3 BRIEF EXTRACTION          brief-spec.ts: extractBriefSpec (sections, nav,
  │                              flows, palette, placeholders, menu, buttons)
  │                              generate.ts: analyzePrompt (industry, variant,
  │                              goal, tone, location, audience, services/prices)
  │                              knowledge.ts: industry KB, variants, cities
  ├─ 4 GUIDED / PLAN             generate.ts: guidedQuestions (variant/goal/style)
  │                              project-spec.ts: prompt → structured project
  │                                spec (Phase 5, below)
  │                              site-plan.ts: buildSitePlan → review → build
  ├─ 5 COMPOSITIONAL GENERATION  generate.ts: generatePageDraft/generateGuidedPage,
  │                              generateFormDraft, inferModuleFields/inferWorkflow
  │                              images.ts: live CC image search + URL verification
  ├─ 6 VALIDATION GATE           validate-site.ts: validateSite, coherence,
  │                              placeholder/dead-link/gibberish checks
  └─ 7 TOOL EXECUTION            src/lib/integration/tools.ts (26 typed tools),
                                 approval-bound tool_runs, confirm/edit/cancel,
                                 org-scoped writes, ai_actions log + undo,
                                 event/outbox (emit.ts, events*.ts)
  Follow-up edits: edit-intents.ts (applyEditIntent), page-ai.ts
  (improveCopy/improveLayout/addSection/applyPagePrompt)
  Suggestions: suggestions.ts (chips from this workspace's real data only)
```

### Stage 1 — Tokenization (the LLM analogue, honestly scaled)

An LLM tokenizes into subword pieces (BPE) over a 32k–256k vocabulary so
unseen words still decompose. Urbis tokenizes into **words**:
`normalizeText` lowercases, folds curly quotes/transliteration, strips
punctuation; `tokenize` splits hyphenated compounds (`coffee-shop` →
`coffee`,`shop`) keeping character positions for proximity checks; `stem`
folds plurals/verb forms (`enquiries→enquiry`, `creating→creat`) — applied
to both lexicon and prompt so matching is consistent, deliberately
conservative to avoid merging unrelated words.

Gap: no subword decomposition, so a truly novel compound/business type
with no lexicon neighbour scores zero. Mitigation today: fuzzy
edit-distance matching (Levenshtein, capped) + synonym graph. Roadmap:
character n-gram hashing (§7.2) gives subword-like robustness for free.

### Stage 2 — Semantic intent classification

`semanticEntityScores()` scores **every** entity (lead, deal, contact,
account, task, invoice, ticket, product, employee, appointment, note,
page, form, module, workflow) against the prompt using: a synonym/concept
graph (entities, verbs, industries), stemming, fuzzy matching,
object-of-verb proximity ("create a **form** for my salon **website**" →
form), and modifier context. Winner carries a confidence
(`min(0.98, score/total + bonus)`); `isAmbiguous()` fires when top-two are
too close → caller asks a clarifying question instead of guessing.
`parser.ts` adds kind (create/update/delete/search/report/generate/
clarify/unknown), negation handling, Indian-English + basic Tamil/Hindi
command words, and field extraction (amount incl. lakh/crore, phone,
email, dates, stages, cities). Junk input must create nothing — clarify/
unknown is a first-class outcome, not a fallback page.

`route.ts` is the routing invariant ram demanded: **intent comes from the
prompt only; the surface is accepted and deliberately ignored.** Typing
"create a ticket…" inside Pages creates a ticket in Desk, never a page.
`do-route.ts` maps Do/Insights prompts ("overdue invoices", "low stock",
payroll summary…) to one allowlisted tool + typed args + a named-record
resolution request (duplicates → user picks), falling through to the
parser when nothing matches, and answering honestly-unavailable for
capabilities with no tested tool.

This is intent classification the classical way — lexicon + scoring, the
same family as TF-IDF/BM25 + linear classifier baselines that still beat
tiny neural models on narrow routing tasks. It is explainable (every score
has matched terms) and instant, but it only knows concepts someone wrote
into the graph. See research notes §5 for the embedding upgrade path that
keeps zero API cost (static vectors / hashed n-grams shipped in-repo).

### Stage 3 — Brief extraction (structured output, inverted)

LLMs need structured-output machinery (JSON schema, constrained decoding)
because free text must be forced into shape. Urbis inverts this: the
**input** is forced into shape first. `extractBriefSpec()` treats a long
brief as a spec, not prose: sections + order, nav labels/targets,
integration flows (live-menu, order, reservation, enquiry, catering,
support, reviews-submit, newsletter, whatsapp-cta, location, gallery,
reviews, analytics), palette colours with roles, vibe, menu categories/
items/prices, buttons, gallery counts — and bracket slots in three kinds
(placeholder `[Shop Name]` → filled from workspace, never rendered
literally; option list `[cozy / modern]` → first option; example
`[e.g. espresso brown…]` → the example is the value).
`analyzePrompt()` adds industry/variant/goal/tone/location/audience and
named services/prices from `knowledge.ts` (industry KB with variants,
headlines, subs, services, FAQs, testimonials, layouts, themes; ~90 Indian
cities/areas). Explicit brief facts **outrank** KB defaults everywhere —
that ordering is the difference between "purpose-built" and "template with
the name swapped", and every regression there is what ram caught.

### Stage 4 — Guided questions + plan (before building)

`guidedQuestions()` asks only what the brief didn't answer (variant, goal,
style — with a recommended option), never re-asking answered slots.
`site-plan.ts` builds a reviewable plan (sitemap, per-page sections,
theme/brand, assumptions) **without** building; user accepts/refines, then
`generateSiteFromPlan()` builds multi-page drafts wired with nav links and
per-page SEO. This mirrors Wix Plan Mode and Zia Plan mode (research
notes §1/§3) and is currently under-surfaced in UI — a top fix.

### Stage 5 — Compositional generation with entropy

Generation composes allowlisted blocks only (`BLOCK_TYPES`: hero, about,
services, pricing, gallery, testimonials, faq, contact, form, products,
cta, whatsapp, footer; plus `FUNCTIONAL_BLOCK_TYPES` for integration
flows). No model-generated code, ever — the renderer is a registry.
Copy comes from KB template families with slot filling (`{name}`,
`{location}`, `{audience}`, `{variant}`), headline-coherence filtering
(candidates tried in seeded order, incoherent ones rejected), and
brief-derived services when the prompt names its own. Images:
`images.ts` searches Openverse/Wikimedia live, licence-filters, relevance-
scores, verifies URLs load (SSRF-safe), else text-led design — never a
preset list passed off as search, never placeholder tiles in generated
data. Testimonials: KB samples are never published as if real; sample-
labelled only when the brief explicitly asks for reviews.

Forms/modules/workflows: `generateFormDraft`/`inferFormFields` (purpose
KB + prompt-named fields), `inferModuleFields`/`inferWorkflow` for custom
apps — the Power Apps analogue is screens+data+navigation, see research
notes §4.

### Stage 6 — Validation gate

`validate-site.ts` is the deterministic quality gate before anything is
shown "ready" or published: placeholder leakage, dead buttons/links,
headline coherence, copy gibberish, gallery counts vs brief, required
functional blocks present, unsafe URLs (via `hardening.ts`), SEO presence.
Pure, non-mutating, runs in generation, editor, and server-side pre-publish.
This is Urbis's structured-output validation: since output is constructed
from typed blocks, validation checks *business* rules a schema can't —
the same advice LLM systems follow ("schema guarantees shape; you still
validate semantics").

### Stage 7 — Tool execution (tool calling, deterministic edition)

LLM tool calling = model emits `{name, args}` JSON; your code validates,
approves, executes, returns result. Urbis does the same minus the model:
parser/do-route emit `{tool, args}` against a **26-tool allowlisted
registry** (`crm.*`, `books.*`, `desk.*`, `inventory.*`, `people.*`,
`projects.*`, `quotes.*`, `campaigns.*`, `whatsapp.*`, `pos.*`,
`analytics.*`, `custom.*`), identity/org never comes from arguments,
writes go through plan → preview → **confirm/edit/cancel card** →
approval-bound execution → verify, with idempotency, `ai_actions` audit +
undo, duplicate-record picker, consent gates for sends, and role gates
(payroll owner/admin, finance manager+). Cross-app effects ride the
event/outbox with retries + dead-letter. 20+ apps are reachable this way
(CRM, Forms, Books, Inventory, Desk, Campaigns, WhatsApp, Projects,
People, Automation, Analytics, POS, Pages, Calendar, Quotes, custom
modules…), but coverage is uneven — registry breadth ≠ depth per app, and
unavailable capabilities must keep answering honestly instead of faking.

### Phase 5 project spec (`project-spec.ts`)

Functional prompts now go prompt → **structured project spec** →
sitemap/data model/components before anything is built.
`classifyProjectPrompt()` scores the prompt against nine types —
restaurant ordering/reservations, real-estate searchable listings,
school portal, SaaS landing+dashboard, e-commerce, booking
platform, CRM-style app, portfolio/membership, internal portal —
requiring a *functional* signal (a plain "website for a coffee
shop" stays a business website on the existing engine).
`buildProjectSpec()` composes, per type: a sitemap (pages with
audience public/customers/members/staff), components that are
existing Pages block types only, a data model whose entities map to
real app tables (Inventory products, orders/invoices, CRM
leads/deals/contacts, Desk cases, appointments, form submissions)
or to a custom module (`custom_records`) that must still be
created/published through the existing custom-app flow, wiring
copied from the `APP_INTEGRATIONS` registry (never invented),
essential clarifying questions only (max 3, suppressed when the
prompt or answers already cover them, each with the assumption
used meanwhile), assumptions, and per-type honest limits.
Prompt-stated features toggle components (ordering vs
reservations-only, rent-only listings, admissions on/off, paid vs
free membership, leave requests). `validateProjectSpec()` gates
sitemap integrity, allowlisted blocks, registry-true wiring,
entity/field/facet integrity and type must-haves.
`materializeSpecPageBlocks()` turns a spec page into the existing
`pages.blocks` shape with the bindings/fields each flow requires
and no invented records (live menu/products/listings render real
records or an honest empty state).

Integration: `buildSitePlan()` attaches `plan.projectSpec`; for
functional types the spec sitemap drives the plan and
`generateSiteFromPlan()` materialises spec components — unless the
brief itself dictated structure (long/structured brief, explicit
sections/nav, explicit page list), which always wins. Lifecycle is
the existing flow: plan review (preview) → approve & build draft →
edit in Pages → publish; nothing auto-publishes. Proof:
`tests/phase5-pages-spec.test.ts` (24 prompts across all nine
types + generic fallback).

Honest limits of this layer: blueprints are finite — an unseen
project type falls back to business-website; copy is composed, not
invented; custom-module entities show nothing until created and
published; booking is a request/lead flow, not real-time calendar
locking; paid checkout/membership/fee collection needs Razorpay
setup; portal audience is a spec/role gate, not a new auth system;
no map search, courier rates, attendance/marks, SSO or payouts.
It is own-engine composition, **not an LLM**, and must never be
described as one.

## 2. Variety / the temperature analogue

In an LLM, temperature divides logits before softmax: T→0 = argmax
(deterministic), T≈0.7 = balanced sampling, higher = flatter, more
diverse/risky; top-p/top-k truncate the candidate tail. Variety is
per-token and effectively unbounded — and so is incoherence risk.

Urbis's analogue is **seeded sampling over discrete design decisions**:

- `hashSeed(prompt|businessName)` anchors identity; `resolveSeed()` mixes
  an explicit seed (reproducible — same seed, same page) or a fresh nonce
  (`Date.now() ^ Math.random() ^ counter×φ`) so repeating a prompt rotates
  instead of returning the identical site. A monotonic `generationCounter`
  guarantees consecutive generations step through variants **in order**
  (rotation, not just randomness — randomness alone can repeat by chance).
- `mulberry32` PRNG + `pickRotated`/`rotateFrom` sample: layout archetype
  (split/banner/center/left/minimal/grid, tone-filtered), theme + shade
  rotation within palette family, font pairing (10 choices), headline/sub
  copy family, section variants (services cards/grid/list, gallery,
  testimonials, faq…), image order, radius, middle-section order (never
  hero/footer, never pricing-first for sales).
- **Brief facts are temperature-0**: section order, menu, buttons, palette
  family, flows the user specified never rotate. Only unspecified choices
  sample. That split — deterministic where instructed, varied where free —
  is exactly low-T for extraction/tool-calling, higher-T for creative work,
  applied per-decision instead of per-token.

Honest limits of this analogue: the space is combinatorial but finite and
enumerable (layouts × themes × fonts × copy families × section variants);
a user regenerating 20 times will start recognising families, where an LLM
would keep inventing. Rotation also varies *surface* more than *structure*
— same section skeleton in different clothes still reads as template.
Fixes are content/structure depth (more archetypes, section grammars,
copy families per industry — research notes §2), not more randomness.
Exposing a user-facing "creativity" dial maps cleanly: low = rotate
copy/shade only; medium = +layout/font/section variants; high = +section
set/order/theme family. And Wix's strongest trick costs nothing: generate
**3 directions side by side** and let the user pick — perceived variety
triples without any new engine.

## 3. Context / memory (context-window analogue)

An LLM context window is a bounded token budget per call; memory is the
policy around it — recent turns verbatim + rolling summary of older turns
+ durable fact store retrieved on demand. Urbis has the storage half:
persistent builder projects/threads/messages/runs/versions (migration
`20261219140000`), so reopening continues the same conversation and
follow-up edits (`edit-intents.ts`) apply as previewable proposals that
keep accepted sections, with version snapshots + rollback.

What's missing vs the LLM pattern: a **rolling structured summary** —
today follow-ups re-derive state from blocks/plan rather than carrying an
explicit "decisions, constraints, open questions, rejected options"
record. Deterministic version is easy and better than an LLM summary
(lossless): persist the BriefSpec + guided answers + accepted/rejected
proposals as the session state object, and show it in the editor as an
editable brief panel (Wix brief tabs: Description/Styles/Structure).
Chat history beside canvas is a UI requirement, not an engine one — the
data exists; surfacing it is ranked in research notes §6.

## 4. Why it still feels like 5/100 (diagnosis, not excuse)

1. **Structure monotony**: one skeleton per industry; rotation changes
   clothes, not bones. Wix generates genuinely different homepage layouts
   per direction.
2. **Copy ceiling**: KB template families are finite; slot-filled copy
   repeats recognisably across businesses in the same industry.
3. **UI poverty**: plan/guided/proposal/version machinery exists in code
   but the surface doesn't show it — no 3-directions picker, weak chat-
   beside-canvas, silent actions. Leaders win on visible feedback.
4. **Routing breadth vs depth**: 26 tools/20+ apps, but per-app depth and
   linking (record → related records → next action) is thin vs Zoho's
   metadata-contextualised Zia.
5. **Unproven live**: Dec 19 rebuilds passed tests, failed ram's retests.
   Test counts are not proof; his verbatim prompts are the acceptance test.

## 5. Limits vs a true LLM (state once, plainly)

| Capability | LLM (Wix Aria/Zia+GenAI) | Urbis today | Closable without API? |
|---|---|---|---|
| Novel copy in brand voice | Invents | Slot-fills KB families | Partly — bigger/deeper copy grammar, combinatorial sentence composition |
| Unseen business types | Generalises | Generic KB + subject extraction | Partly — char n-grams, derived services, clarify flow |
| Long/complex instructions | Follows most clauses | Brief-spec covers known clause types | Mostly — expand clause grammar per failed brief |
| Design variety | Layout invention | Seeded rotation over archetypes | Mostly — more archetypes + 3-directions UX |
| Image generation | Generates | Live CC search + verify | No — search quality/asset library instead |
| Multilingual nuance | Broad | EN + basic Tamil/Hindi commands | Partly — lexicon growth |
| Cost/privacy/latency | Per-call cost, data leaves | Zero cost, in-house, instant | Urbis wins — keep saying so |
| Determinism/audit | Probabilistic | Reproducible by seed, explainable scores | Urbis wins |

## 6. Roadmap (ranked; detail in research notes)

1. **Surface what exists**: 3-directions picker, plan/brief panel,
   chat-beside-canvas with history, proposal accept/reject everywhere,
   visible feedback on every action. (UI, no engine risk.)
2. **Structural variety**: per-industry section grammars + more layout
   archetypes + creativity dial mapped to rotation scope; anti-repeat
   memory per workspace (don't re-show a rejected direction).
3. **Copy depth**: combinatorial copy composition (opener×proof×CTA
   grammars per tone), industry copy families ×3, brief-word echoing
   (user's own phrases woven in — cheapest "it understood me" signal).
4. **Understanding**: char n-gram hashed vectors + TF-IDF/BM25 hybrid
   scoring beside the lexicon; prototype-centroid intent from example
   prompts per entity/tool; confidence calibration + clarify UX.
5. **Power Apps-grade custom apps**: screens (list/detail/edit/dashboard),
   navigation graph, data-source binding to existing apps, component
   library, formula-lite rules — generated from one prompt, editable.
6. **Linking fabric**: every generated thing links to its records
   (page→form→lead→deal→quote→invoice), Customer-360-style source links,
   next-action chips from workspace data.
7. **Memory**: structured session state (brief+decisions+rejections)
   persisted and shown; workspace defaults learned (city/stage/tone).
8. **Proof loop**: ram's verbatim prompts as regression suite; variety
   metric (pairwise diff of 5 regenerations) and brief-coverage metric
   (clauses honoured / clauses stated) reported per release — numbers
   about *his* test, not test counts.

Non-goals: no paid API key, no second AI surface, no generated code, no
fake success, no changing existing migrations (additive only, with grants).
