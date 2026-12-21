# Urbis Research Notes — patterns to apply (2026-12-21)

What Wix, Youform, Zoho Zia/Creator and Microsoft Power Apps actually do,
what transfers to a deterministic own-engine with **no paid API key**, and
what to build in what order. Engine reality: `docs/URBIS_ENGINE.md`.
Sources at the end; competitor claims are from their public docs/pages
accessed 2026-12-21, not hands-on trials — treat marketing superlatives
accordingly.

## 1. Wix AI (Aria) — variety is a UX pattern first

How it works publicly: chat with Aria → she fills a **Site Profile** as
you answer, suggests apps, optional domain → dashboard "Design Site" →
review the generated description, add colours/style → Generate → live
preview in the full editor; afterwards Aria makes section/colour/tone
changes on request, plus AI text/image/section creators. Studio Two adds
**Plan Mode**: brief tabs (Description, Site Styles, Structure, Site
Files, Design References) editable directly or by chat, then Aria
generates **3 different homepage directions from the same brief** — same
brand/colours/typography, different layout — user expands, picks one,
or regenerates options; only then is the full site generated.

Patterns to apply (all engine-free):
- **3 directions picker** — highest perceived-variety-per-effort in this
  whole document. Urbis already has seeds/rotation: render 3 seeds as
  direction cards (layout+theme+font+hero copy visibly different —
  enforce pairwise difference in layout AND theme family, not just copy),
  pick → build full site from that seed. Regenerate = 3 fresh seeds,
  previous set kept in version history (Wix discards; keeping is better).
- **Brief as visible tabs** — Description / Styles / Structure / Flows,
  pre-filled from BriefSpec extraction, editable, chat-editable. Turns
  "it ignored my brief" into "I can see and fix what it understood".
- **Site Profile that fills as you chat** — guided answers accumulate
  into a profile card beside the conversation; never re-ask answered slots.
- **Plan Mode toggle** — "Plan first" vs "Just build it"; default plan
  for long briefs, direct for short prompts.
- **Post-build AI verbs** — "new section", "change tone", "new theme" as
  named buttons (edit-intents/page-ai already implement these; surface
  them), each a proposal with Apply/Discard, never silent mutation.
- Honest-warning copy: Wix itself says Aria "can produce unexpected or
  inaccurate results, review before finalizing" — Urbis should say its
  equivalent plainly instead of overselling.

## 2. Variety engineering (temperature analogue, applied)

LLM sampling: temperature sharpens/flattens the next-token distribution,
top-p/top-k truncate candidates; low T for extraction/tool-calling, ~0.7
for creative work. Urbis mapping (engine doc §2): brief facts = T0,
unspecified design choices = sampled by seed+rotation.

Concrete upgrades:
- **Creativity dial** (Safe / Balanced / Bold) = rotation scope: copy+shade
  → +layout/font/section-variant → +section set/order/theme family.
  Label it in plain words ("How different should each try look?").
- **Anti-repeat memory**: store direction fingerprints (layout, theme,
  font, headline family) per workspace/project; regeneration excludes
  fingerprints already shown/rejected — top-p truncation over design space.
- **Structural grammars per industry**: 3–5 section skeletons per industry
  (e.g. café: menu-first, story-first, booking-first, gallery-first,
  offer-first) sampled as a unit, instead of one skeleton reordered.
  This is the real fix for "same site, name changed".
- **Combinatorial copy**: headline = opener × subject × proof/place
  grammars per tone; sub = benefit × audience × CTA; echo the user's own
  phrases from the brief (their words back = understood). Measure copy
  family size per industry; target ≥3× current before claiming variety.
- **Variety metric in CI**: generate same prompt ×5 seeds, assert pairwise
  diff (layout/theme/font/headline/section-set) above threshold; generate
  3 different industries, assert no shared headline skeleton. Report the
  numbers — ram's complaint becomes a failing test, not an opinion.

## 3. Zoho Zia / Creator — plan vs build, metadata context

Zia App Builder: prompt (+ optional PRD/BRD file, images, voice) →
**Plan mode** produces a development plan/BRD to review/refine, **Build
mode** generates directly; generated use cases are shown for the user to
manage before components (forms, reports, workflows, permissions,
blueprints) are created. Crucially Zia contextualises with **app metadata**
(forms, fields, relationships) before answering, and Zoho GenAI is their
own in-house LLM (external providers optional) — the closest analogue to
ram's own-engine rule, except Zoho trained a model and Urbis must not
pretend to have one.

Patterns to apply:
- **Use-case review step** for custom apps/workflows: "Here's what I'll
  build: 4 screens, 2 forms, 1 automation — remove/add?" before building.
  Cheaper than rebuilding after rejection.
- **Metadata context pack**: every Urbis call gets workspace metadata
  (apps enabled, custom modules+fields, pipelines/stages, products,
  existing pages/forms) so suggestions/routing use real names — extends
  suggestions.ts chips from examples to full grounding. Own-workspace
  only, never another tenant's data.
- **Modify-in-place verbs** per app (Zia modifies existing components by
  prompt): "add a field to…", "add a screen to…" as proposals with diff.
- **File-as-brief**: accept a pasted/uploaded spec document into
  brief-spec extraction (text only; no OCR claims).

## 4. Microsoft Power Apps — what "app building" really means

Canvas apps: **screens** (list/detail/edit…), **controls** (gallery =
repeating record list, form, inputs, buttons, charts), **Power Fx
formulas** (spreadsheet-like, reactive: gallery Items = Filter(...),
button OnSelect = save + Navigate(screen)), **connectors/data sources**
(data lives outside the app; app binds to it), variables/collections,
component libraries, tree view (screens→controls), properties panel,
device frames, publish/share/versioning. Model-driven apps invert it:
data model first (tables/forms/views/business rules), UI generated.

Urbis custom-app target (deterministic, no formula language needed):
- **Screen grammar**: prompt → plan {screens: [dashboard, list, detail,
  edit/create, report], navigation graph, data bindings}. Generate the
  standard list→detail→edit trio by default; it's what 90% of internal
  apps are.
- **Data-source binding, not new silos**: bind screens to existing
  YourBizz apps (CRM leads, Inventory products, Desk tickets, Books
  invoices…) or a new custom module table — chosen in plan review.
  This is the 20+-apps integration story made visible.
- **Controls = allowlisted components** (gallery/table, form, KPI cards,
  chart, search/filter bar, status pill, action button) with typed props;
  no generated code, same registry discipline as Pages blocks.
- **Formula-lite rules**: declarative `{when: field op value, then:
  show/require/notify/create-task}` — covers validation/visibility/
  automation without a programming language; destructive rules need
  explicit approval (already the Phase 5 rule).
- **Tree view + properties panel** in the builder; screens reorderable;
  preview in phone/tablet/desktop frames with live workspace data
  (read-only sample mode labelled as such).
- **Publish/version/rollback + permissions per screen** (role gates reuse
  existing owner/admin/manager/rep/viewer).

## 5. Understanding without an LLM (embeddings/intent, honestly)

Spectrum: TF-IDF/BM25 (counting, no semantics, ms-fast) → static word
vectors (Word2Vec/GloVe/FastText; FastText character n-grams handle
unseen words) → sentence encoders (SBERT/MiniLM, tens of ms CPU) → API
embeddings. Hybrid BM25+vector is the production standard for search;
TF-IDF+linear classifier remains a strong intent baseline. Urbis today =
lexicon graph + stemming + fuzzy + proximity (explainable, narrow).

Zero-API upgrade path, in order:
1. **Character n-gram hashed vectors** (FastText idea, ~200 lines):
   prompt and every entity/tool/industry prototype become sparse vectors;
   cosine similarity adds a semantic score beside lexicon score. Handles
   typos, compounds, unseen business words gracefully. No model file.
2. **Prototype centroids**: 15–30 example prompts per entity/tool/industry
   (written once, incl. Indian-English/Tamil/Hindi variants); classify by
   nearest centroid; new app/tool = add examples, not code paths.
3. **TF-IDF over workspace metadata** for record resolution ("that coffee
   invoice") and suggestion grounding.
4. Optional later: ship a small static-vector table (quantised, in-repo)
   if size/licence allow — only if 1–3 measurably fall short on ram's
   prompt suite. Never a hosted embedding API (paid-key rule).
5. **Confidence calibration**: log score margins on clarify/unknown;
   tune ambiguous threshold from real failures; clarify question always
   offers tappable options (top-2 entities), never a dead end.

Context/memory: recent turns verbatim + **structured rolling state**
(brief, decisions, rejections, open questions) + durable workspace facts
— the deterministic, lossless version of LLM summarisation (engine doc §3).

Structured output/tool calling: Urbis already inverts both correctly
(typed brief in, allowlisted blocks/tools out, validation gate, approval
cards). Keep tool count per surface small and named by when-to-use;
validate args server-side; errors return as user-visible fixable cards,
never fake success. As tools grow past ~30, route in two stages
(app → tool) like tool-search/deferred loading in LLM systems.

## 6. Youform — forms + proposal UX

AI builder: describe (≤4,000 chars) → draft proposal in Preview/Questions
tabs (questions, logic, design, settings) → follow-up messages refine,
select a question to scope the edit → **Accept changes / Reject**; nothing
changes until accepted. Product: one-question-at-a-time conversational
flow, 30+ block types (picture choice, NPS, opinion scale, matrix,
signature, payment…), 300+ themes, conditional logic, answer piping,
calculations, partial submissions.

Patterns to apply:
- **Proposal tabs + Accept/Reject as the universal Urbis edit UX** —
  forms, pages, apps, workflows all: Preview | Changes | Settings,
  scoped edit by selecting the element first. (Machinery exists;
  unify and surface it.)
- **Conversational form mode** as a generated-form style option
  (one question per screen, progress, piping "Thanks, {name}") beside
  classic all-on-one-page; theme gallery with live preview, not a dropdown.
- **Prompt guidance inline**: "Say who answers, what you need, any rules"
  + 3 tappable example prompts per surface (from workspace data).
- Form depth checklist vs Youform: picture choice, opinion scale/NPS,
  matrix, signature, calculation fields, partial-submission capture —
  audit Forms against this list before adding new form features.

## 7. Routing + linking fabric (20+ apps)

- **One prompt box, everywhere, same brain**: floating Urbis + per-app
  entry, identical routing (route.ts invariant); result **opens in its
  destination app** with a toast linking back ("Ticket created in Desk →").
- **Destination preview on the confirm card**: "This will create: Form in
  Forms · linked to CRM leads" — user sees routing before approving.
- **Link everything generated**: page→form→submission→lead→deal→quote→
  invoice→payment; app screen→source records; every entity card shows
  related records + next-action chips (Customer 360 pattern, generalised).
- **Cross-app recipes as first-class prompts**: "when form X submits,
  create lead + WhatsApp me" → automation plan card (trigger, conditions,
  actions, consent) → approve → live, with run log. Event/outbox already
  carries this; expose recipe templates per industry.
- **Search/ask across apps**: "show everything about <customer>" and
  "what needs attention today" (overdue invoices, low stock, stale deals,
  pending leave) as a daily-brief card — Insights depth, not chat trivia.

## 8. UI quality bar (the 5/100 fix list)

- Chat beside canvas, history persisted and visible; builder sidebar
  collapsed, expands on hover; draft Preview in-screen (desktop/tablet/
  mobile frames), View only for published, never 404.
- Every click: immediate visible feedback (spinner/skeleton → result
  toast with link); silent action = broken action.
- Guided flow: typed name/options, Next/Back, progress, Skip-and-build
  as an option not the only path; recommended option marked.
- Empty states teach: example prompts from workspace data, "what Urbis
  can do here" per app, honest unavailable messages with alternatives.
- Design tokens: one theme system across generated pages/forms/apps
  (palette family + font pairing + radius + density), so a workspace's
  generated things look like one brand.

## 9. Ranked recommendations

1. **3-directions picker + brief tabs + proposal Accept/Reject everywhere**
   — Wix/Youform UX over existing engine; biggest perceived jump, lowest risk.
2. **Structural grammars + anti-repeat + creativity dial + variety CI metric**
   — kills "same template" at the root; measurable.
3. **Chat-beside-canvas + visible feedback + guided-flow completion** —
   the UI-poverty fix; data already persisted.
4. **Copy composition grammars + brief-word echoing + industry family depth.**
5. **Char n-gram + prototype-centroid intent layer** beside lexicon;
   clarify-with-options; two-stage routing as tools grow.
6. **Power Apps screen grammar** for custom apps (list/detail/edit/
   dashboard, data binding to existing apps, formula-lite, tree view).
7. **Linking fabric + cross-app recipes + daily-brief Insights.**
8. **Conversational form mode + Youform depth audit** (picture choice,
   NPS/scale, matrix, signature, calculations, partial submissions).
9. **Structured session state** shown as editable brief; workspace
   defaults learned; metadata context pack on every call.
10. **Proof loop**: ram's verbatim prompts + brief-coverage/variety
    metrics per release; no "fixed" claim before his retest.

## Sources (accessed 2026-12-21)

- Wix AI builder overview: https://www.wix.com/blog/what-is-the-wix-ai-website-builder
- Wix Studio Two AI (Plan Mode, 3 directions): https://support.wix.com/en/article/studio-two-editor-creating-a-site-with-ai
- Wix in ChatGPT (plan/follow-ups): https://www.wix.com/blog/what-is-the-wix-gpt-ai-website-builder
- Youform AI form builder: https://youform.com/ai-form-builder/
- Youform review (blocks/themes/logic): https://saastracker.org/products/youform
- Zoho Zia App Builder: https://help.zoho.com/portal/en/kb/creator/developer-guide/creating-applications/create-applications/articles/create-apps-using-zia-assistance
- Zoho Zia configuration/Plan vs Build: https://help.zoho.com/portal/en/kb/creator/developer-guide/operations/zia/articles/configuring-zia
- Power Apps canvas anatomy: https://kadmoon.com/blog/what-is-canvas-app
- Power Apps screens/gallery/navigation: https://www.msaccessblog.com/blog/power-apps-first-app
- Sampling/temperature/structured output: https://docs.masst.dev/ai/inference/sampling
- Structured outputs + function calling: https://beyondabap.com/ai/llm-engineering/03/
- Vectorizer choice (TF-IDF/static/SBERT, hybrid): https://inferml.in/learn/tv-applications
- Embeddings/TF-IDF cosine intuition: https://www.anupam.info/learn/rag/embeddings-and-vector-search
- Conversation memory layers: https://aifrontierpost.com/articles/chatbot-memory-tutorial/
- Agent memory patterns: https://avnishyadav.com/blogs/llm-agent-memory-basics-implementation
