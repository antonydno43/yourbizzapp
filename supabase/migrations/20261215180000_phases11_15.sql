-- =====================================================================
-- YourBizz migration 7 — phases 11-15 (additive, idempotent)
-- Phase 12: per-user preferences. Phase 13: dunning stamp.
-- Phase 14: in-app feedback/NPS. Phase 15: retention archive stamps.
-- No existing object modified except additive columns; new tables
-- follow the core RLS pattern (member read, editor manage), except
-- user_prefs which is strictly self-only.
-- =====================================================================

create table if not exists public.user_prefs (
  profile_id uuid primary key references public.profiles (id) on delete cascade,
  prefs      jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

create table if not exists public.feedback (
  id         uuid primary key default gen_random_uuid(),
  org_id     uuid not null references public.organizations (id) on delete cascade,
  profile_id uuid references public.profiles (id) on delete set null,
  score      integer check (score between 0 and 10),
  message    text check (message is null or char_length(message) <= 1000),
  created_at timestamptz not null default now()
);

alter table public.subscriptions
  add column if not exists dunning_last_at timestamptz;

alter table public.leads
  add column if not exists archived_at timestamptz;

alter table public.cases
  add column if not exists archived_at timestamptz;

-- user_prefs: self-only RLS
alter table public.user_prefs enable row level security;
revoke all on public.user_prefs from anon;
grant select, insert, update, delete on public.user_prefs to authenticated;
grant all on public.user_prefs to service_role;
drop policy if exists "user_prefs_self" on public.user_prefs;
create policy "user_prefs_self" on public.user_prefs
  for all using (profile_id = auth.uid())
  with check (profile_id = auth.uid());

-- feedback: core org pattern
do $$
begin
  execute 'alter table public.feedback enable row level security';
  execute 'revoke all on public.feedback from anon';
  execute 'grant select, insert, update, delete on public.feedback to authenticated';
  execute 'grant all on public.feedback to service_role';
  execute 'drop policy if exists "feedback_select" on public.feedback';
  execute 'create policy "feedback_select" on public.feedback for select using (public.is_org_member(org_id))';
  execute 'drop policy if exists "feedback_insert" on public.feedback';
  execute 'create policy "feedback_insert" on public.feedback for insert with check (public.can_edit_org(org_id))';
  execute 'drop policy if exists "feedback_update" on public.feedback';
  execute 'create policy "feedback_update" on public.feedback for update using (public.can_edit_org(org_id)) with check (public.can_edit_org(org_id))';
  execute 'drop policy if exists "feedback_delete" on public.feedback';
  execute 'create policy "feedback_delete" on public.feedback for delete using (public.can_edit_org(org_id))';
end $$;

select 'YourBizz phases 11-15 migration applied successfully' as status;
