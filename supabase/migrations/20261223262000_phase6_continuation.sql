-- YourBizz Phase 6 continuation: optimistic-concurrency counter for
-- page drafts (audit docs/audit/pages-ai-builder.md §2.3).
-- Additive + idempotent. Existing migrations untouched.
--
-- Model: pages.draft_version increments on every guarded draft write
-- (canvas autosave, Studio/editor chat proposal apply, rollback).
-- Writers update ... where draft_version = <version they based the
-- edit on>; 0 rows = someone else saved first -> honest conflict,
-- never a silent overwrite. Version HISTORY stays in the existing
-- builder_versions table (already registered in feature-registry
-- under custom-apps; pages already registered under pages) — no new
-- table, no duplicate store. Code degrades pre-migration via the
-- content fingerprint in src/lib/studio/continuation.ts.

alter table public.pages
  add column if not exists draft_version bigint not null default 0;

-- Re-assert table grants alongside existing RLS (Dec-18 42501 lesson).
grant select, insert, update, delete on public.pages to authenticated;
grant all on public.pages to service_role;
grant select on public.pages to anon;
grant select, insert, update, delete on public.builder_versions to authenticated;
grant all on public.builder_versions to service_role;

notify pgrst, 'reload schema';

select 'YourBizz Phase 6 continuation migration applied successfully' as status;
