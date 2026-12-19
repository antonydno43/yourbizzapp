# Implementation Status — Urbis/Studio rebuild (2026-12-19)

| Phase | State | Evidence |
|---|---|---|
| 0 Audit | Done | `docs/URBIS_YOURBIZZ_AUDIT.md`; baseline typecheck clean, 273/273 tests |
| 1 Foundation | Code complete, migration pending ram | `20261219140000_builder_projects.sql` Postgres-verified idempotent (142 tables/519 policies); Studio list/detail, persistent chat, provider adapter env-gated off, output validation; 9 studio-project tests |
| 2 Pages slice | Code complete, migration pending ram | Plan→review→multi-page draft→visual/chat edit proposals→validate→publish→rollback; coherence + gallery + add-button defects fixed; 19 studio-site tests; full suite 301/301, typecheck clean, build zero warnings |
| 3 Forms slice | Not started | Next step (below) |
| 4–7 | Not started | Event/outbox, custom apps, Do breadth, hardening |

Acceptance (spec §18): 1 project saved ✓ (code), 2 plan refine ✓,
3 multi-page coherent ✓ (tests), 4 follow-up chat edit ✓ (proposal/apply),
5 reopen/continue ✓ (DB-persisted chat), 6 preview/published ✓ (existing
canvas device previews + public route; live check pending migration),
7 images as assets — partial (verified CC URLs + attribution stored in
blocks; no asset library/storage copy yet), 14 no dead Studio buttons ✓,
15 tests/typecheck/build ✓. Items 8–13 belong to Phases 3–6.

Ram's side: apply `20261219140000_builder_projects.sql` in Supabase SQL
Editor (assumes all earlier migrations applied; supersedes nothing).
Optional later: `URBIS_LLM_PROVIDER`/`URBIS_LLM_API_KEY` (paid/free-tier,
off by default; UI states cost truthfully).

Exact next step — Phase 3 Forms slice: form draft generation into existing
Forms with review-before-publish, versioning, submission→CRM mapping with
dedupe, acceptance §18.8–9.
