-- YourBizz: page redirects — old page address -> new page address.
-- Additive + idempotent. Existing migrations untouched.
-- Requires 20261218180000_urbis_ai_pages.sql (pages table) and the core
-- helpers public.is_org_member / public.can_edit_org.
--
-- Why a table (not pages.design jsonb or organizations.settings):
-- the public route must resolve an unknown slug to its target with one
-- indexed lookup by (org_id, from_slug); a jsonb scan cannot do that,
-- and design/settings jsonb is rewritten by unrelated saves. One row
-- per retired address; from_slug is unique per workspace so an old
-- address can never point at two places. A live page always wins over
-- a redirect row with the same slug (the route checks pages first),
-- and creating/renaming a page onto a retired slug deletes that row.
--
-- RLS: workspace members read; editors (can_edit_org) write; anon may
-- SELECT because from/to slugs are public URLs and the public route
-- must resolve redirects even when no service-role key is configured
-- (the route still verifies the target page is published before
-- redirecting, so drafts are never exposed).

create table if not exists public.page_redirects (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  page_id uuid references public.pages(id) on delete cascade,
  from_slug text not null check (from_slug ~ '^[a-z0-9][a-z0-9-]{0,79}$'),
  to_slug text not null check (to_slug ~ '^[a-z0-9][a-z0-9-]{0,79}$'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (org_id, from_slug),
  check (from_slug <> to_slug)
);
create index if not exists page_redirects_org_idx
  on public.page_redirects (org_id, created_at desc);
create index if not exists page_redirects_page_idx
  on public.page_redirects (page_id) where page_id is not null;
drop trigger if exists page_redirects_updated_at on public.page_redirects;
create trigger page_redirects_updated_at before update on public.page_redirects
  for each row execute function public.set_updated_at();

alter table public.page_redirects enable row level security;

drop policy if exists "page_redirects_select" on public.page_redirects;
create policy "page_redirects_select" on public.page_redirects
  for select using (true);
drop policy if exists "page_redirects_insert" on public.page_redirects;
create policy "page_redirects_insert" on public.page_redirects
  for insert with check (public.can_edit_org(org_id));
drop policy if exists "page_redirects_update" on public.page_redirects;
create policy "page_redirects_update" on public.page_redirects
  for update using (public.can_edit_org(org_id))
  with check (public.can_edit_org(org_id));
drop policy if exists "page_redirects_delete" on public.page_redirects;
create policy "page_redirects_delete" on public.page_redirects
  for delete using (public.can_edit_org(org_id));

-- Table-level GRANTs alongside RLS (the Dec-18 42501 lesson).
grant select, insert, update, delete on public.page_redirects to authenticated;
grant select on public.page_redirects to anon;
grant all on public.page_redirects to service_role;

notify pgrst, 'reload schema';

select 'YourBizz page redirects migration applied successfully' as status;
