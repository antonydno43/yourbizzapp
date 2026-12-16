-- =====================================================================
-- YourBizz migration 15 — Desk depth (additive, idempotent).
-- Benchmark: Zoho Desk (departments, SLA policies, blueprints,
-- assignment, help center) + Zendesk (agent workspace thread, macros,
-- views, side conversations/internal notes, CSAT).
-- Existing migrations untouched. Existing tickets keep working;
-- new columns default sensibly, SLA policies seed per workspace.
-- =====================================================================

-- ---------- Departments ----------------------------------------------
create table if not exists public.departments (
  id          uuid primary key default gen_random_uuid(),
  org_id      uuid not null references public.organizations (id) on delete cascade,
  name        text not null check (char_length(name) between 1 and 80),
  description text,
  color       text not null default 'indigo',
  support_email text,
  created_at  timestamptz not null default now(),
  unique (org_id, name)
);

-- ---------- SLA policies (per priority) ------------------------------
create table if not exists public.sla_policies (
  id                   uuid primary key default gen_random_uuid(),
  org_id               uuid not null references public.organizations (id) on delete cascade,
  priority             text not null check (priority in ('low', 'medium', 'high', 'urgent')),
  first_response_hours numeric not null default 4 check (first_response_hours > 0),
  resolution_hours     numeric not null default 24 check (resolution_hours > 0),
  created_at           timestamptz not null default now(),
  unique (org_id, priority)
);

-- Seed sensible defaults for every existing workspace (idempotent).
insert into public.sla_policies (org_id, priority, first_response_hours, resolution_hours)
select o.id, p.priority, p.frt, p.res
from public.organizations o
cross join (values
  ('urgent', 1, 8), ('high', 2, 24), ('medium', 4, 48), ('low', 8, 120)
) as p(priority, frt, res)
on conflict (org_id, priority) do nothing;

insert into public.departments (org_id, name, description, color)
select o.id, d.name, d.description, d.color
from public.organizations o
cross join (values
  ('Support', 'General customer support', 'indigo'),
  ('Billing', 'Invoices, payments and refunds', 'emerald'),
  ('Technical', 'Bugs and technical issues', 'violet')
) as d(name, description, color)
on conflict (org_id, name) do nothing;

-- ---------- Macros (reply + actions in one click) --------------------
create table if not exists public.macros (
  id           uuid primary key default gen_random_uuid(),
  org_id       uuid not null references public.organizations (id) on delete cascade,
  name         text not null check (char_length(name) between 1 and 100),
  body         text not null default '',
  set_status   text check (set_status in ('open', 'in_progress', 'waiting', 'resolved', 'closed')),
  set_priority text check (set_priority in ('low', 'medium', 'high', 'urgent')),
  add_tags     text,
  assign_to_me boolean not null default false,
  created_at   timestamptz not null default now(),
  unique (org_id, name)
);

-- ---------- Saved ticket views ---------------------------------------
create table if not exists public.case_views (
  id         uuid primary key default gen_random_uuid(),
  org_id     uuid not null references public.organizations (id) on delete cascade,
  owner_id   uuid references public.profiles (id) on delete set null,
  name       text not null check (char_length(name) between 1 and 80),
  -- {status, priority, department_id, assignee: 'me'|'unassigned'|'', breaching: bool}
  filter     jsonb not null default '{}'::jsonb,
  is_shared  boolean not null default true,
  created_at timestamptz not null default now(),
  unique (org_id, name)
);

-- ---------- Ticket conversation thread -------------------------------
create table if not exists public.case_messages (
  id          uuid primary key default gen_random_uuid(),
  org_id      uuid not null references public.organizations (id) on delete cascade,
  case_id     uuid not null references public.cases (id) on delete cascade,
  author_id   uuid references public.profiles (id) on delete set null,
  author_name text,
  kind        text not null default 'public'
    check (kind in ('public', 'internal', 'system', 'customer')),
  channel     text not null default 'web'
    check (channel in ('web', 'email', 'whatsapp', 'phone', 'portal', 'manual')),
  body        text not null check (char_length(body) between 1 and 10000),
  created_at  timestamptz not null default now()
);
create index if not exists case_messages_case_idx
  on public.case_messages (org_id, case_id, created_at);

-- ---------- Ticket fields --------------------------------------------
alter table public.cases
  add column if not exists department_id uuid references public.departments (id) on delete set null,
  add column if not exists ticket_type text not null default 'question'
    check (ticket_type in ('question', 'problem', 'incident', 'task', 'refund', 'feature_request')),
  add column if not exists channel text not null default 'manual'
    check (channel in ('email', 'whatsapp', 'phone', 'web', 'portal', 'manual')),
  add column if not exists category text,
  add column if not exists parent_id uuid references public.cases (id) on delete set null,
  add column if not exists followers jsonb not null default '[]'::jsonb,
  add column if not exists first_response_due_at timestamptz,
  add column if not exists resolved_at timestamptz,
  add column if not exists time_spent_minutes integer not null default 0
    check (time_spent_minutes >= 0);
create index if not exists cases_department_idx
  on public.cases (org_id, department_id, status);
create index if not exists cases_parent_idx on public.cases (parent_id);

-- Custom fields can now target tickets too.
alter table public.custom_fields drop constraint if exists custom_fields_entity_check;
alter table public.custom_fields add constraint custom_fields_entity_check
  check (entity in ('lead', 'contact', 'account', 'deal', 'case'));
alter table public.cases
  add column if not exists custom_values jsonb not null default '{}'::jsonb;

-- Knowledge base: public help-center slugs + view counts.
alter table public.kb_articles
  add column if not exists slug text,
  add column if not exists view_count bigint not null default 0;
create unique index if not exists kb_articles_org_slug_uidx
  on public.kb_articles (org_id, slug) where slug is not null;

-- ---------- RLS -------------------------------------------------------
do $$
declare t text;
begin
  foreach t in array array['departments', 'sla_policies', 'macros', 'case_views'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon', t);
    execute format('grant select, insert, update, delete on public.%I to authenticated', t);
    execute format('grant all on public.%I to service_role', t);
    execute format('drop policy if exists "%s_select" on public.%I', t, t);
    execute format('create policy "%s_select" on public.%I for select using (public.is_org_member(org_id))', t, t);
    execute format('drop policy if exists "%s_insert" on public.%I', t, t);
    execute format('create policy "%s_insert" on public.%I for insert with check (public.can_edit_org(org_id))', t, t);
    execute format('drop policy if exists "%s_update" on public.%I', t, t);
    execute format('create policy "%s_update" on public.%I for update using (public.can_edit_org(org_id)) with check (public.can_edit_org(org_id))', t, t);
    execute format('drop policy if exists "%s_delete" on public.%I', t, t);
    execute format('create policy "%s_delete" on public.%I for delete using (public.can_edit_org(org_id))', t, t);
  end loop;
end $$;

-- Messages: any member reads/writes (agents reply), editor deletes.
alter table public.case_messages enable row level security;
revoke all on public.case_messages from anon;
grant select, insert, update, delete on public.case_messages to authenticated;
grant all on public.case_messages to service_role;
drop policy if exists "case_messages_select" on public.case_messages;
create policy "case_messages_select" on public.case_messages
  for select using (public.is_org_member(org_id));
drop policy if exists "case_messages_insert" on public.case_messages;
create policy "case_messages_insert" on public.case_messages
  for insert with check (public.is_org_member(org_id));
drop policy if exists "case_messages_update" on public.case_messages;
create policy "case_messages_update" on public.case_messages
  for update using (public.can_edit_org(org_id) or author_id = auth.uid())
  with check (public.can_edit_org(org_id) or author_id = auth.uid());
drop policy if exists "case_messages_delete" on public.case_messages;
create policy "case_messages_delete" on public.case_messages
  for delete using (public.can_edit_org(org_id));

select 'YourBizz Desk-depth migration applied successfully' as status;
