# Urbis Architecture (Dec 19 rebuild + Dec 22 six-phase program)

> **Corrected 2026-12-22:** "Studio" below is internal substrate
> naming (`builder_*`, `src/lib/studio/`), not a second AI — the
> Studio list merged into Urbis AI Build projects Dec 19
> (`c7bdd69`). Dec 22 Phases 0–4 (error hunt, customised
> questioning, Power Apps depth, Pages+Automation, integration
> sweep) are committed; Phase 5 proof is in progress. Status:
> `docs/IMPLEMENTATION_STATUS.md`; per-app truth:
> `docs/INTEGRATION_MATRIX.md`.

Spec: ram's `YourBizz_Codex_Master_Prompt_v2.md` (controlling) +
`YourBizz_Urbis_Complete_Codex_Rebuild_Spec_v2.md`. Audit:
`docs/URBIS_YOURBIZZ_AUDIT.md`.

## Layers as built
- **Platform**: Next.js 16 App Router, Supabase Auth/Postgres/RLS, org cookie
  resolved server-side (`src/lib/org.ts`), roles owner/admin/manager/rep/viewer
  (`canManage` = editor). Tenant isolation = RLS `is_org_member` /
  `can_edit_org` + table GRANTs on every table.
- **Urbis Do/Ask (existing)**: deterministic semantic parser
  (`src/lib/urbis/parser.ts`, `semantics.ts`, `route.ts`) → confirm card →
  direct org-scoped writes + `ai_actions` log/undo. No LLM, no paid API.
- **Build projects (Urbis AI)**: persistent projects (`builder_projects/threads/
  messages/runs/versions`, migration `20261219140000`), provider adapter
  (`src/lib/studio/provider.ts`), structured-output validation
  (`validate-output.ts`), site plan/generation (`src/lib/urbis/site-plan.ts`),
  edit intents (`edit-intents.ts`), validation (`validate-site.ts`).
- **Renderer**: allowlisted block registry only; no model-generated code.
  Public `/p/[orgSlug]/[pageSlug]`, draft vs published columns.
- **Tools/events**: allowlisted typed registry (`src/lib/integration/`),
  approval-bound `tool_runs`, domain event/outbox with retries +
  dead-letter; identity never comes from arguments.
- **Hardening**: `src/lib/hardening.ts` (SSRF-safe URL checks, upload
  allowlist, quotas, audit redaction) + `src/lib/urbis-quota.ts`.

## Provider truthfulness (spec §3/§8)
Default provider = local deterministic engine, no external calls, no
per-request cost. External LLM adapter is env-gated OFF
(`URBIS_LLM_PROVIDER` + `URBIS_LLM_API_KEY` names only); when configured the
UI states the provider charges per use, and `generate()` currently refuses
rather than faking — live external calls are a later phase. Image generation
provider: none configured; build projects use verified licence-safe live image
search (Openverse/Wikimedia CC) with attribution, else text-led design.
Never fake generation, never claim no-cost for a charging provider.

## Request lifecycle (Build)
Brief → project+thread+messages persisted → Plan (sitemap/theme/assumptions,
review) → Approve & build (multi-page draft in existing `pages`, validation
gate, version snapshot, run record) → visual edit (Pages canvas) and/or chat
edit proposals (preview → Apply/Discard → version) → Validate & publish
(draft→live copy, published version) → rollback from version timeline.
Follow-ups load persisted project state; they never restart from scratch.

## Phases 3–7 as built
Forms slice (Phase 3, `docs/FORM_BUILDER.md`), event/outbox + typed
tool registry with approval-bound proposals (Phase 4,
`docs/CROSS_APP_INTEGRATIONS.md`), custom app builder (Phase 5,
`docs/CUSTOM_APP_BUILDER.md`), Do/Insights breadth — chat routes to
the registry, consent-gated sends, payroll/finance role gates
(Phase 6, `docs/URBIS_DO_INSIGHTS.md`), hardening (Phase 7,
`docs/SECURITY_AND_PERMISSIONS.md`): tenant-isolation/XSS/SSRF/upload
test suite, per-user rate limits, plan-aware daily quotas counted
from the audit trails, audit redaction/completeness, N+1 removal in
build-project publish/slug paths, accessibility basics. No Dec 19
Phase 7 migration was needed (Dec 22 migrations are listed in
`docs/IMPLEMENTATION_STATUS.md`). Status + acceptance: `docs/IMPLEMENTATION_STATUS.md`.

## Not built / partial (honest)
Image-generation provider (licence-safe live search + attribution
instead; images are stored as verified URLs in blocks, not copied
into a project asset library), collections/dynamic pages, external
LLM calls (adapter env-gated off and refusing rather than faking),
drag-drop canvas, custom domains.
