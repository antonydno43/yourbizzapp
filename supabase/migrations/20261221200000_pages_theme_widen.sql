-- =====================================================================
-- YourBizz migration — widen pages_theme_check to all 24 code themes.
-- Additive + idempotent; existing migrations untouched; safe to re-run.
--
-- Why: the variety engine (Dec 21) generates 24 themes
-- (src/lib/urbis/generate.ts PAGE_THEMES), but pages.theme was checked
-- against the original 4 (20261218180000), widened to 10 by
-- 20261219140000. A guided build emitting e.g. 'amber'/'forest' died
-- live with: new row for relation "pages" violates check constraint
-- "pages_theme_check". Code now also retries with a DB-safe fallback
-- theme + design tokens, so builds work before this is applied; this
-- migration makes the stored theme exact again.
-- No new tables, so no new GRANTs/RLS are needed (pages already has
-- both); the constraint swap is the whole change.
-- =====================================================================

do $$
begin
  if to_regclass('public.pages') is not null then
    execute 'alter table public.pages drop constraint if exists pages_theme_check';
    execute $c$alter table public.pages add constraint pages_theme_check
      check (theme in ('cream','dark','minimal','sunshine','rose','ocean',
                       'royal','terracotta','lavender','slate','forest',
                       'burgundy','navy','teal','amber','mint','peach','sky',
                       'plum','charcoal','sand','coral','matcha','ink'))$c$;
  end if;
end $$;

notify pgrst, 'reload schema';

select 'YourBizz pages theme widen migration applied successfully' as status;
