# Urbis Architecture (Phase 0–2 state, 2026-12-19)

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
- **Studio Build (new)**: persistent projects (`builder_projects/threads/
  messages/runs/versions`, migration `20261219140000`), provider adapter
  (`src/lib/studio/provider.ts`), structured-output validation
  (`validate-output.ts`), site plan/generation (`src/lib/urbis/site-plan.ts`),
  edit intents (`edit-intents.ts`), validation (`validate-site.ts`).
- **Renderer**: allowlisted block registry only; no model-generated code.
  Public `/p/[orgSlug]/[pageSlug]`, draft vs published columns.

## Provider truthfulness (spec §3/§8)
Default provider = local deterministic engine, no external calls, no
per-request cost. External LLM adapter is env-gated OFF
(`URBIS_LLM_PROVIDER` + `URBIS_LLM_API_KEY` names only); when configured the
UI states the provider charges per use, and `generate()` currently refuses
rather than faking — live external calls are a later phase. Image generation
provider: none configured; Studio uses verified licence-safe live image
search (Openverse/Wikimedia CC) with attribution, else text-led design.
Never fake generation, never claim no-cost for a charging provider.

## Request lifecycle (Build)
Brief → project+thread+messages persisted → Plan (sitemap/theme/assumptions,
review) → Approve & build (multi-page draft in existing `pages`, validation
gate, version snapshot, run record) → visual edit (Pages canvas) and/or chat
edit proposals (preview → Apply/Discard → version) → Validate & publish
(draft→live copy, published version) → rollback from version timeline.
Follow-ups load persisted project state; they never restart from scratch.

## Not yet built (later phases)
Forms slice (Phase 3), event/outbox + tool registry (Phase 4), custom app
builder (Phase 5), Do/Insights breadth (Phase 6), hardening (Phase 7),
image-generation provider, collections/dynamic pages, approval tokens for Do.
