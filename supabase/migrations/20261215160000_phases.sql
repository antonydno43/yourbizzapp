-- =====================================================================
-- YourBizz migration 5 — phases 1-5 (additive, idempotent)
-- Phase 1: performance indexes. Phase 2: recurring invoices, credit
-- notes, canned replies, purchase orders, attendance, milestones,
-- time entries. Phase 4: API keys, outbound webhooks. Phase 5:
-- consent + locale on profiles. No existing object is modified;
-- new tables follow the core RLS pattern (member read, editor manage).
-- =====================================================================

-- ---------- Phase 1: indexes for list/filter hot paths ---------------
create index if not exists leads_org_status_idx    on public.leads (org_id, status, created_at desc);
create index if not exists leads_org_email_idx     on public.leads (org_id, lower(email));
create index if not exists contacts_org_email_idx  on public.contacts (org_id, lower(email));
create index if not exists deals_org_stage_idx     on public.deals (org_id, stage);
create index if not exists invoices_org_status_idx on public.invoices (org_id, status, due_date);
create index if not exists cases_org_sla_idx       on public.cases (org_id, status, sla_due_at);
create index if not exists activities_org_idx      on public.activities (org_id, created_at desc);
create index if not exists tasks_org_status_idx    on public.tasks (org_id, status, due_at);
create index if not exists audit_org_idx           on public.audit_events (org_id, created_at desc);

-- ---------- Phase 2: Books depth --------------------------------------
create table if not exists public.recurring_invoices (
  id             uuid primary key default gen_random_uuid(),
  org_id         uuid not null references public.organizations (id) on delete cascade,
  customer_name  text not null,
  customer_email text,
  description    text not null default 'Services',
  subtotal_paise bigint not null check (subtotal_paise > 0),
  tax_percent    numeric(5,2) not null default 18 check (tax_percent between 0 and 100),
  frequency      text not null default 'monthly'
    check (frequency in ('monthly', 'quarterly', 'yearly')),
  next_run       date not null default current_date,
  active         boolean not null default true,
  created_at     timestamptz not null default now()
);

create table if not exists public.credit_notes (
  id           uuid primary key default gen_random_uuid(),
  org_id       uuid not null references public.organizations (id) on delete cascade,
  invoice_id   uuid references public.invoices (id) on delete set null,
  number       text not null,
  amount_paise bigint not null check (amount_paise > 0),
  reason       text,
  created_at   timestamptz not null default now()
);

-- ---------- Phase 2: Desk canned replies ------------------------------
create table if not exists public.canned_replies (
  id         uuid primary key default gen_random_uuid(),
  org_id     uuid not null references public.organizations (id) on delete cascade,
  title      text not null check (char_length(title) between 1 and 80),
  body       text not null,
  created_at timestamptz not null default now()
);

-- ---------- Phase 2: Inventory purchase orders ------------------------
create table if not exists public.purchase_orders (
  id            uuid primary key default gen_random_uuid(),
  org_id        uuid not null references public.organizations (id) on delete cascade,
  supplier_name text not null,
  status        text not null default 'ordered'
    check (status in ('ordered', 'received', 'cancelled')),
  total_paise   bigint not null default 0 check (total_paise >= 0),
  expected_date date,
  items         jsonb not null default '[]'::jsonb,
  created_at    timestamptz not null default now()
);

-- ---------- Phase 2: People attendance --------------------------------
create table if not exists public.attendance (
  id          uuid primary key default gen_random_uuid(),
  org_id      uuid not null references public.organizations (id) on delete cascade,
  employee_id uuid not null references public.employees (id) on delete cascade,
  work_date   date not null default current_date,
  status      text not null default 'present'
    check (status in ('present', 'absent', 'half_day', 'leave')),
  created_at  timestamptz not null default now(),
  unique (employee_id, work_date)
);

-- ---------- Phase 2: Projects milestones + time -----------------------
create table if not exists public.project_milestones (
  id         uuid primary key default gen_random_uuid(),
  org_id     uuid not null references public.organizations (id) on delete cascade,
  project_id uuid not null references public.projects (id) on delete cascade,
  name       text not null check (char_length(name) between 1 and 120),
  due_date   date,
  done_at    timestamptz,
  created_at timestamptz not null default now()
);

create table if not exists public.time_entries (
  id         uuid primary key default gen_random_uuid(),
  org_id     uuid not null references public.organizations (id) on delete cascade,
  project_id uuid not null references public.projects (id) on delete cascade,
  profile_id uuid references public.profiles (id) on delete set null,
  minutes    integer not null check (minutes between 1 and 1440),
  note       text,
  work_date  date not null default current_date,
  created_at timestamptz not null default now()
);

-- ---------- Phase 4: API keys + outbound webhooks ---------------------
create table if not exists public.api_keys (
  id           uuid primary key default gen_random_uuid(),
  org_id       uuid not null references public.organizations (id) on delete cascade,
  name         text not null check (char_length(name) between 1 and 60),
  key_hash     text not null unique,
  prefix       text not null,
  last_used_at timestamptz,
  revoked_at   timestamptz,
  created_at   timestamptz not null default now()
);

create table if not exists public.outbound_webhooks (
  id         uuid primary key default gen_random_uuid(),
  org_id     uuid not null references public.organizations (id) on delete cascade,
  url        text not null check (url like 'https://%'),
  event      text not null default 'lead.created'
    check (event in ('lead.created', 'deal.won', 'invoice.paid', 'form.submitted')),
  secret     text not null,
  active     boolean not null default true,
  created_at timestamptz not null default now()
);

-- ---------- Phase 5: consent + locale ---------------------------------
alter table public.profiles
  add column if not exists consent_at timestamptz,
  add column if not exists locale text not null default 'en';

-- ---------- RLS: core pattern -----------------------------------------
do $$
declare
  t text;
  new_tables text[] := array[
    'recurring_invoices','credit_notes','canned_replies',
    'purchase_orders','attendance','project_milestones','time_entries',
    'api_keys','outbound_webhooks'
  ];
begin
  foreach t in array new_tables loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon', t);
    execute format(
      'grant select, insert, update, delete on public.%I to authenticated', t);
    execute format('grant all on public.%I to service_role', t);
    execute format('drop policy if exists "%s_select" on public.%I', t, t);
    execute format(
      'create policy "%s_select" on public.%I for select '
      'using (public.is_org_member(org_id))', t, t);
    execute format('drop policy if exists "%s_insert" on public.%I', t, t);
    execute format(
      'create policy "%s_insert" on public.%I for insert '
      'with check (public.can_edit_org(org_id))', t, t);
    execute format('drop policy if exists "%s_update" on public.%I', t, t);
    execute format(
      'create policy "%s_update" on public.%I for update '
      'using (public.can_edit_org(org_id)) '
      'with check (public.can_edit_org(org_id))', t, t);
    execute format('drop policy if exists "%s_delete" on public.%I', t, t);
    execute format(
      'create policy "%s_delete" on public.%I for delete '
      'using (public.can_edit_org(org_id))', t, t);
  end loop;
end $$;

select 'YourBizz phases migration applied successfully' as status;
