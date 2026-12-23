-- Phase 2 CRM depth (master audit crm-sales.md L4/L5/L6/L9, C8,
-- D2, X5, R6/R8/R9/R12). Additive only; no existing migration is
-- modified. Idempotent and safe to re-run. Code degrades gracefully
-- before this is applied (no field rules = all fields visible,
-- private saved views only, source-only assignment, default
-- scoring weights, no score history).
--
-- 1. crm_field_permissions: per-role hidden/readonly/edit rules for
--    core CRM fields (leads/contacts/accounts/deals). Enforced
--    server-side in list queries (column excluded), record pages
--    (stripped) and update/bulk actions (locked-field guard).
--    Owner/admin bypass in code so admins cannot lock themselves out.
-- 2. saved_views.is_shared: team-visible saved views.
-- 3. assignment_rules.territory + min_score: criteria beyond source.
-- 4. lead_scoring_settings: per-workspace scoring weights (jsonb).
-- 5. lead_score_history: old -> new score audit when recalculated.

-- 1) Field-level permissions ----------------------------------------
create table if not exists public.crm_field_permissions (
  id         uuid primary key default gen_random_uuid(),
  org_id     uuid not null references public.organizations (id) on delete cascade,
  entity     text not null check (entity in ('leads', 'contacts', 'accounts', 'deals')),
  field      text not null check (char_length(field) between 1 and 60),
  role       text not null check (role in ('manager', 'rep', 'viewer')),
  access     text not null check (access in ('edit', 'readonly', 'hidden')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (org_id, entity, field, role)
);
create index if not exists crm_field_permissions_org_idx
  on public.crm_field_permissions (org_id, entity, role);

-- 2) Shared saved views ----------------------------------------------
alter table public.saved_views
  add column if not exists is_shared boolean not null default false;
create index if not exists saved_views_shared_idx
  on public.saved_views (org_id, entity, is_shared);

-- 3) Assignment rule criteria ----------------------------------------
alter table public.assignment_rules
  add column if not exists territory text,
  add column if not exists min_score integer
    check (min_score is null or min_score between 0 and 100);

-- 4) Lead scoring settings -------------------------------------------
create table if not exists public.lead_scoring_settings (
  org_id     uuid primary key references public.organizations (id) on delete cascade,
  weights    jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- 5) Lead score history ----------------------------------------------
create table if not exists public.lead_score_history (
  id         uuid primary key default gen_random_uuid(),
  org_id     uuid not null references public.organizations (id) on delete cascade,
  lead_id    uuid not null references public.leads (id) on delete cascade,
  old_score  integer not null check (old_score between 0 and 100),
  new_score  integer not null check (new_score between 0 and 100),
  band       text not null check (band in ('hot', 'warm', 'cold')),
  reasons    jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists lead_score_history_lead_idx
  on public.lead_score_history (org_id, lead_id, created_at desc);

-- RLS + grants (member read; managers+ write config; score history
-- is written by the member client during recalculation, so editors
-- may insert but nobody updates/deletes history) ---------------------
do $$
declare
  t text;
  config_tables text[] := array['crm_field_permissions', 'lead_scoring_settings'];
begin
  foreach t in array config_tables loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon', t);
    execute format(
      'grant select, insert, update, delete on public.%I to authenticated', t);
    execute format('grant all on public.%I to service_role', t);
    execute format('drop policy if exists "%s_select" on public.%I', t, t);
    execute format(
      'create policy "%s_select" on public.%I for select '
      'using (public.is_org_member(org_id))', t, t);
    execute format('drop policy if exists "%s_write" on public.%I', t, t);
    execute format(
      'create policy "%s_write" on public.%I for all '
      'using (public.can_edit_org(org_id)) '
      'with check (public.can_edit_org(org_id))', t, t);
  end loop;
end $$;

alter table public.lead_score_history enable row level security;
revoke all on public.lead_score_history from anon;
grant select, insert on public.lead_score_history to authenticated;
grant all on public.lead_score_history to service_role;
drop policy if exists "lead_score_history_select" on public.lead_score_history;
create policy "lead_score_history_select" on public.lead_score_history
  for select using (public.is_org_member(org_id));
drop policy if exists "lead_score_history_insert" on public.lead_score_history;
create policy "lead_score_history_insert" on public.lead_score_history
  for insert with check (public.is_org_member(org_id));

notify pgrst, 'reload schema';
