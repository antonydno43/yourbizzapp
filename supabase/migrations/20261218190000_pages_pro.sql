-- YourBizz: Pages pro — view counts + soft delete (undo).
-- Additive + idempotent. Existing migrations untouched.
-- Requires 20261218180000_urbis_ai_pages.sql (pages table).

alter table public.pages add column if not exists views bigint not null default 0;
alter table public.pages add column if not exists deleted_at timestamptz;

-- Public view counter: only ever increments a PUBLISHED, non-deleted page.
create or replace function public.increment_page_view(p_org_id uuid, p_slug text)
returns void
language sql
security definer
set search_path = public
as $$
  update public.pages
     set views = views + 1
   where org_id = p_org_id and slug = p_slug
     and is_published and deleted_at is null;
$$;
revoke all on function public.increment_page_view(uuid, text) from public;
grant execute on function public.increment_page_view(uuid, text) to anon, authenticated;

-- Make PostgREST pick up new tables/columns immediately (stale schema
-- cache is why Pages can claim "migration missing" right after applying).
notify pgrst, 'reload schema';

select 'YourBizz Pages pro migration applied successfully' as status;
