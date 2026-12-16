-- =====================================================================
-- YourBizz migration 17 — Depth batch 3 (additive, idempotent).
-- People (payroll/payslips/shifts) · Automation (delayed runs,
-- webhook trigger) · Analytics (dashboards, KPI targets) ·
-- POS (tables, KOT orders, split bills). Existing rows keep working.
-- =====================================================================

-- ---------- People: payroll ------------------------------------------
alter table public.employees
  add column if not exists pf_enabled boolean not null default true,
  add column if not exists esi_enabled boolean not null default false,
  add column if not exists uan text,
  add column if not exists bank_last4 text;

create table if not exists public.payroll_runs (
  id          uuid primary key default gen_random_uuid(),
  org_id      uuid not null references public.organizations (id) on delete cascade,
  month       text not null check (month ~ '^\d{4}-\d{2}$'),
  status      text not null default 'draft' check (status in ('draft', 'finalized')),
  total_net_paise bigint not null default 0,
  created_at  timestamptz not null default now(),
  unique (org_id, month)
);

create table if not exists public.payslips (
  id            uuid primary key default gen_random_uuid(),
  org_id        uuid not null references public.organizations (id) on delete cascade,
  run_id        uuid not null references public.payroll_runs (id) on delete cascade,
  employee_id   uuid not null references public.employees (id) on delete cascade,
  employee_name text not null,
  basic_paise   bigint not null default 0,
  hra_paise     bigint not null default 0,
  allowances_paise bigint not null default 0,
  gross_paise   bigint not null default 0,
  pf_paise      bigint not null default 0,
  esi_paise     bigint not null default 0,
  pt_paise      bigint not null default 0,
  tds_paise     bigint not null default 0,
  lop_days      numeric(5,1) not null default 0,
  lop_paise     bigint not null default 0,
  net_paise     bigint not null default 0,
  created_at    timestamptz not null default now(),
  unique (run_id, employee_id)
);
create index if not exists payslips_org_idx on public.payslips (org_id, created_at desc);

create table if not exists public.shifts (
  id          uuid primary key default gen_random_uuid(),
  org_id      uuid not null references public.organizations (id) on delete cascade,
  employee_id uuid not null references public.employees (id) on delete cascade,
  work_date   date not null,
  shift_name  text not null default 'General',
  start_time  text not null default '09:00',
  end_time    text not null default '18:00',
  created_at  timestamptz not null default now(),
  unique (employee_id, work_date)
);
create index if not exists shifts_org_idx on public.shifts (org_id, work_date);

-- ---------- Automation: delays + webhook trigger ----------------------
alter table public.workflows
  add column if not exists webhook_token_hash text;

create table if not exists public.workflow_delayed_runs (
  id          uuid primary key default gen_random_uuid(),
  org_id      uuid not null references public.organizations (id) on delete cascade,
  workflow_id uuid not null references public.workflows (id) on delete cascade,
  actions     jsonb not null default '[]'::jsonb,
  record      jsonb not null default '{}'::jsonb,
  run_at      timestamptz not null,
  status      text not null default 'pending'
    check (status in ('pending', 'done', 'failed')),
  created_at  timestamptz not null default now()
);
create index if not exists workflow_delayed_idx
  on public.workflow_delayed_runs (status, run_at);

-- ---------- Analytics: dashboards + KPI targets -----------------------
create table if not exists public.analytics_dashboards (
  id         uuid primary key default gen_random_uuid(),
  org_id     uuid not null references public.organizations (id) on delete cascade,
  name       text not null check (char_length(name) between 1 and 100),
  -- [{metric, chart, title}]
  widgets    jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now(),
  unique (org_id, name)
);

create table if not exists public.kpi_targets (
  id         uuid primary key default gen_random_uuid(),
  org_id     uuid not null references public.organizations (id) on delete cascade,
  metric     text not null,
  target     numeric not null default 0,
  period     text not null default 'month',
  created_at timestamptz not null default now(),
  unique (org_id, metric, period)
);

-- ---------- POS: tables, KOT orders -----------------------------------
create table if not exists public.pos_tables (
  id         uuid primary key default gen_random_uuid(),
  org_id     uuid not null references public.organizations (id) on delete cascade,
  name       text not null check (char_length(name) between 1 and 40),
  seats      integer not null default 4 check (seats between 1 and 50),
  status     text not null default 'free'
    check (status in ('free', 'occupied', 'billed')),
  created_at timestamptz not null default now(),
  unique (org_id, name)
);

insert into public.pos_tables (org_id, name, seats)
select o.id, 'Table ' || n, 4
from public.organizations o cross join generate_series(1, 6) as n
on conflict (org_id, name) do nothing;

create table if not exists public.pos_orders (
  id           uuid primary key default gen_random_uuid(),
  org_id       uuid not null references public.organizations (id) on delete cascade,
  table_id     uuid references public.pos_tables (id) on delete set null,
  table_name   text not null default 'Counter',
  customer_name text,
  items        jsonb not null default '[]'::jsonb,
  status       text not null default 'open'
    check (status in ('open', 'kot_sent', 'billed', 'paid', 'cancelled')),
  kot_number   text,
  subtotal_paise bigint not null default 0,
  discount_paise bigint not null default 0,
  tax_paise    bigint not null default 0,
  total_paise  bigint not null default 0,
  payment_mode text check (payment_mode in ('cash', 'upi', 'card', 'khata')),
  split_count  integer not null default 1 check (split_count between 1 and 20),
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);
create index if not exists pos_orders_org_idx
  on public.pos_orders (org_id, status, created_at desc);

alter table public.pos_sales
  add column if not exists table_name text,
  add column if not exists discount_paise bigint not null default 0,
  add column if not exists tax_paise bigint not null default 0,
  add column if not exists bill_number text;

-- ---------- RLS -------------------------------------------------------
do $$
declare t text;
begin
  foreach t in array array[
    'payroll_runs', 'payslips', 'shifts', 'workflow_delayed_runs',
    'analytics_dashboards', 'kpi_targets', 'pos_tables', 'pos_orders'
  ] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon', t);
    execute format('grant select, insert, update, delete on public.%I to authenticated', t);
    execute format('grant all on public.%I to service_role', t);
    execute format('drop policy if exists "%s_select" on public.%I', t, t);
    execute format('create policy "%s_select" on public.%I for select using (public.is_org_member(org_id))', t, t);
    execute format('drop policy if exists "%s_insert" on public.%I', t, t);
    execute format('create policy "%s_insert" on public.%I for insert with check (public.is_org_member(org_id))', t, t);
    execute format('drop policy if exists "%s_update" on public.%I', t, t);
    execute format('create policy "%s_update" on public.%I for update using (public.is_org_member(org_id)) with check (public.is_org_member(org_id))', t, t);
    execute format('drop policy if exists "%s_delete" on public.%I', t, t);
    execute format('create policy "%s_delete" on public.%I for delete using (public.can_edit_org(org_id))', t, t);
  end loop;
end $$;

select 'YourBizz depth-batch-3 migration applied successfully' as status;
