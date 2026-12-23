# Website Builder — Urbis AI Build projects (ex-"Studio", Dec 19 slice)

> **Corrected 2026-12-22:** there is no separate Studio AI or
> Studio list. Studio was merged into Urbis AI Build projects on
> Dec 19 (`c7bdd69`, copy renamed `e25d7ad`); one Urbis prompt
> surface creates the project and lands the user in Pages.
> `builder_*` tables / `src/lib/studio/` below are internal
> substrate names only. Current status: `docs/IMPLEMENTATION_STATUS.md`.

Build projects live under Urbis AI; the project view is the
persisted plan/thread/version record behind the Pages canvas.
Requires migration `20261219140000_builder_projects.sql` applied by ram
(also widens `pages.theme` check to the 10 code themes).

## Flow
1. Create project from a natural-language brief (saved with thread+messages).
2. **Generate plan** — sitemap (default home/about/services/contact, explicit
   page lists honoured), theme/brand, assumptions, gap questions.
   Functional prompts (restaurant ordering/reservations, real-estate
   listings, school portal, SaaS landing+dashboard, e-commerce,
   booking platform, CRM app, portfolio/membership, internal
   portal) first become a structured project spec
   (`src/lib/urbis/project-spec.ts`): type, sitemap with audiences,
   data model mapped to real app tables or draft custom modules,
   components wired via the existing app-integration registry,
   essential clarifying questions only, assumptions and honest
   limits. The spec drives the plan sitemap unless the brief itself
   dictated structure.
3. **Approve & build draft** — multi-page draft created in existing Pages
   (`draft_blocks`), nav between sibling pages, verified images only
   (no placeholder/letter tiles; text-led when none verified), no invented
   testimonials, validation gate blocks incoherent/empty/broken output.
4. Edit visually in the existing Pages canvas (linked from project), or by
   chat: "add another button that opens WhatsApp", "change the heading to…",
   "add a pricing section", "make the hero premium", "change colours…".
   Chat edits are proposals: preview summary → Apply/Discard → version.
5. **Validate & publish** — validation re-run, draft copied to live,
   published version recorded. Public pages render nav + secondary buttons.
6. Version timeline with restore-to-draft rollback.

## Quality gates
`validateSite` checks missing/duplicate headings, incoherent headline
(the "Your neighbourhood with light and dark theme experts" defect class),
empty sections, duplicate filler, invalid/dead links, unbound forms,
missing alt, placeholder/non-HTTPS images, tile-rendering hero layouts,
duplicate slugs/SEO. Copy coherence gate in generation; style clauses are
never treated as the business subject.

## Hardening (Phase 7)
Generate/publish/message are rate-limited per user and count toward
the workspace daily Urbis quota (plan-aware); publish loads pages in
one query; validation rejects unsafe/private/non-https links and
images (incl. hero image arrays). Accessibility basics: labelled
brief/type/follow-up inputs, status/alert banners.

## Honest limits
Single site per project linked via `artifact_ref.pages`; collections/dynamic
pages, drag-drop, image generation, custom domains not in this slice.
Phase 5 spec layer: finite blueprints (unseen types fall back to a
business website), composed copy (not an LLM), custom-module
entities empty until created/published, booking = request/lead
flow (no real-time calendar lock), paid checkout/membership/fees
need Razorpay setup, no map search/courier rates/attendance/SSO/
payouts. See `docs/URBIS_ENGINE.md` Phase 5 section.
Images persist as verified licence-safe URLs + attribution in blocks,
not as copied project assets. Generation is compositional (knowledge
base + prompt analysis), not an LLM. Live publish/preview
retest is in the Dec 22 checklist in
`docs/IMPLEMENTATION_STATUS.md` (pending migrations + retest).
