-- YourBizz: Urbis AI action log/patterns + Pages (Zoho Sites-style).
-- Additive + idempotent. Existing migrations untouched.
-- Pages blocks are jsonb on the page row: atomic save/reorder, one query
-- to render publicly, no join; block schema is versioned in app code.

create table if not exists public.ai_actions (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  user_id uuid,
  prompt text not null,
  intent text not null,
  entity text,
  payload jsonb not null default '{}'::jsonb,
  status text not null default 'proposed'
    check (status in ('proposed','confirmed','done','cancelled','failed','undone')),
  result jsonb not null default '{}'::jsonb,
  undo_payload jsonb,
  created_at timestamptz not null default now()
);
create index if not exists ai_actions_org_idx on public.ai_actions (org_id, created_at desc);

create table if not exists public.ai_patterns (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  pattern_key text not null,
  pattern_value jsonb not null default '{}'::jsonb,
  hits integer not null default 1,
  updated_at timestamptz not null default now(),
  unique (org_id, pattern_key)
);

create table if not exists public.pages (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  title text not null check (char_length(title) between 1 and 160),
  slug text not null check (slug ~ '^[a-z0-9][a-z0-9-]{0,79}$'),
  theme text not null default 'cream' check (theme in ('cream','dark','minimal','sunshine')),
  blocks jsonb not null default '[]'::jsonb,
  seo_title text,
  seo_description text,
  is_published boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (org_id, slug)
);
create index if not exists pages_org_idx on public.pages (org_id, created_at desc);
drop trigger if exists pages_updated_at on public.pages;
create trigger pages_updated_at before update on public.pages
  for each row execute function public.set_updated_at();

alter table public.ai_actions enable row level security;
alter table public.ai_patterns enable row level security;
alter table public.pages enable row level security;

drop policy if exists "ai_actions_select" on public.ai_actions;
create policy "ai_actions_select" on public.ai_actions
  for select using (public.is_org_member(org_id));
drop policy if exists "ai_actions_insert" on public.ai_actions;
create policy "ai_actions_insert" on public.ai_actions
  for insert with check (public.is_org_member(org_id));
drop policy if exists "ai_actions_update" on public.ai_actions;
create policy "ai_actions_update" on public.ai_actions
  for update using (public.is_org_member(org_id)) with check (public.is_org_member(org_id));

drop policy if exists "ai_patterns_select" on public.ai_patterns;
create policy "ai_patterns_select" on public.ai_patterns
  for select using (public.is_org_member(org_id));
drop policy if exists "ai_patterns_insert" on public.ai_patterns;
create policy "ai_patterns_insert" on public.ai_patterns
  for insert with check (public.can_edit_org(org_id));
drop policy if exists "ai_patterns_update" on public.ai_patterns;
create policy "ai_patterns_update" on public.ai_patterns
  for update using (public.can_edit_org(org_id)) with check (public.can_edit_org(org_id));

-- Pages: members read drafts; editors write; anyone reads PUBLISHED only.
drop policy if exists "pages_select" on public.pages;
create policy "pages_select" on public.pages
  for select using (public.is_org_member(org_id) or is_published);
drop policy if exists "pages_insert" on public.pages;
create policy "pages_insert" on public.pages
  for insert with check (public.can_edit_org(org_id));
drop policy if exists "pages_update" on public.pages;
create policy "pages_update" on public.pages
  for update using (public.can_edit_org(org_id)) with check (public.can_edit_org(org_id));
drop policy if exists "pages_delete" on public.pages;
create policy "pages_delete" on public.pages
  for delete using (public.can_edit_org(org_id));

select 'YourBizz Urbis AI + Pages migration applied successfully' as status;
