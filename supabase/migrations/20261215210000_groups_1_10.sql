-- =====================================================================
-- YourBizz migration 10 — groups 1-10, 100 upgrades (additive,
-- idempotent). Existing migrations untouched.
-- =====================================================================

-- Group 2: sales execution
alter table public.quotes
  add column if not exists version integer not null default 1,
  add column if not exists discount_percent numeric(5,2) not null default 0;
alter table public.deals
  add column if not exists competitor text,
  add column if not exists lost_reason text,
  add column if not exists won_reason text;
alter table public.leads
  add column if not exists state text,
  add column if not exists utm_source text,
  add column if not exists utm_campaign text;
create table if not exists public.sales_targets (
  id           uuid primary key default gen_random_uuid(),
  org_id       uuid not null references public.organizations (id) on delete cascade,
  profile_id   uuid references public.profiles (id) on delete cascade,
  month        text not null,
  target_paise bigint not null default 0 check (target_paise >= 0),
  created_at   timestamptz not null default now(),
  unique (org_id, profile_id, month)
);
create table if not exists public.price_tiers (
  id          uuid primary key default gen_random_uuid(),
  org_id      uuid not null references public.organizations (id) on delete cascade,
  product_id  uuid references public.products (id) on delete cascade,
  tier_name   text not null,
  price_paise bigint not null default 0 check (price_paise >= 0),
  created_at  timestamptz not null default now()
);

-- Group 3: finance
alter table public.invoices
  add column if not exists tds_paise bigint not null default 0,
  add column if not exists exchange_rate numeric(12,4);
alter table public.contacts
  add column if not exists credit_limit_paise bigint not null default 0,
  add column if not exists credit_balance_paise bigint not null default 0;
create table if not exists public.cash_book (
  id           uuid primary key default gen_random_uuid(),
  org_id       uuid not null references public.organizations (id) on delete cascade,
  entry_date   date not null default current_date,
  direction    text not null check (direction in ('in', 'out')),
  amount_paise bigint not null default 0 check (amount_paise >= 0),
  note         text,
  created_at   timestamptz not null default now()
);
create table if not exists public.cheques (
  id           uuid primary key default gen_random_uuid(),
  org_id       uuid not null references public.organizations (id) on delete cascade,
  party_name   text not null,
  amount_paise bigint not null default 0 check (amount_paise >= 0),
  due_date     date not null,
  status       text not null default 'pending'
    check (status in ('pending', 'cleared', 'bounced')),
  created_at   timestamptz not null default now()
);
create table if not exists public.expense_budgets (
  id           uuid primary key default gen_random_uuid(),
  org_id       uuid not null references public.organizations (id) on delete cascade,
  category     text not null,
  month        text not null,
  budget_paise bigint not null default 0 check (budget_paise >= 0),
  unique (org_id, category, month)
);
create table if not exists public.recurring_expenses (
  id           uuid primary key default gen_random_uuid(),
  org_id       uuid not null references public.organizations (id) on delete cascade,
  description  text not null,
  category     text not null default 'other',
  amount_paise bigint not null default 0 check (amount_paise >= 0),
  day_of_month integer not null default 1 check (day_of_month between 1 and 28),
  active       boolean not null default true,
  created_at   timestamptz not null default now()
);

-- Group 4: inventory
alter table public.products
  add column if not exists batch_no text,
  add column if not exists expiry_date date,
  add column if not exists bin_location text,
  add column if not exists is_bundle boolean not null default false;
create table if not exists public.price_history (
  id          uuid primary key default gen_random_uuid(),
  org_id      uuid not null references public.organizations (id) on delete cascade,
  product_id  uuid references public.products (id) on delete cascade,
  price_paise bigint not null default 0,
  created_at  timestamptz not null default now()
);
create table if not exists public.bundle_items (
  id           uuid primary key default gen_random_uuid(),
  org_id       uuid not null references public.organizations (id) on delete cascade,
  bundle_id    uuid references public.products (id) on delete cascade,
  component_id uuid references public.products (id) on delete cascade,
  qty          integer not null default 1 check (qty > 0)
);
alter table public.suppliers
  add column if not exists min_order_paise bigint not null default 0;

-- Group 5: desk
alter table public.cases
  add column if not exists tags text,
  add column if not exists effort_score integer check (effort_score between 1 and 5);
alter table public.organizations
  add column if not exists support_hours text;

-- Group 6: marketing
alter table public.web_forms
  add column if not exists lead_magnet_url text,
  add column if not exists landing_headline text,
  add column if not exists landing_benefits text;

-- Group 7: people
alter table public.employees
  add column if not exists salary_paise bigint not null default 0,
  add column if not exists shift_name text,
  add column if not exists performance_notes text;
create table if not exists public.assets (
  id          uuid primary key default gen_random_uuid(),
  org_id      uuid not null references public.organizations (id) on delete cascade,
  name        text not null,
  employee_id uuid references public.employees (id) on delete set null,
  issued_on   date,
  status      text not null default 'issued'
    check (status in ('issued', 'returned', 'lost')),
  created_at  timestamptz not null default now()
);
create table if not exists public.announcements (
  id         uuid primary key default gen_random_uuid(),
  org_id     uuid not null references public.organizations (id) on delete cascade,
  title      text not null,
  body       text,
  created_at timestamptz not null default now()
);
create table if not exists public.holidays (
  id           uuid primary key default gen_random_uuid(),
  org_id       uuid not null references public.organizations (id) on delete cascade,
  holiday_date date not null,
  name         text not null,
  unique (org_id, holiday_date)
);
create table if not exists public.expense_claims (
  id           uuid primary key default gen_random_uuid(),
  org_id       uuid not null references public.organizations (id) on delete cascade,
  employee_id  uuid references public.employees (id) on delete set null,
  description  text not null,
  amount_paise bigint not null default 0 check (amount_paise >= 0),
  status       text not null default 'pending'
    check (status in ('pending', 'approved', 'rejected', 'paid')),
  created_at   timestamptz not null default now()
);

-- Group 8: projects
alter table public.projects
  add column if not exists retainer_hours numeric(8,2) not null default 0,
  add column if not exists risks text;
alter table public.time_entries
  add column if not exists billable boolean not null default true,
  add column if not exists approved boolean not null default false;
create table if not exists public.project_checklist (
  id         uuid primary key default gen_random_uuid(),
  org_id     uuid not null references public.organizations (id) on delete cascade,
  project_id uuid references public.projects (id) on delete cascade,
  title      text not null,
  done       boolean not null default false,
  created_at timestamptz not null default now()
);

-- Group 9: platform
alter table public.api_keys
  add column if not exists scope text not null default 'write'
    check (scope in ('read', 'write'));
alter table public.organizations
  add column if not exists feature_flags jsonb not null default '{}'::jsonb,
  add column if not exists retention_months integer
    check (retention_months between 1 and 120);
create table if not exists public.webhook_deliveries (
  id          uuid primary key default gen_random_uuid(),
  org_id      uuid not null references public.organizations (id) on delete cascade,
  event       text not null,
  url         text not null,
  status      text not null default 'sent',
  created_at  timestamptz not null default now()
);

-- Group 10: company
create table if not exists public.nps_responses (
  id         uuid primary key default gen_random_uuid(),
  org_id     uuid references public.organizations (id) on delete cascade,
  score      integer not null check (score between 0 and 10),
  comment    text,
  created_at timestamptz not null default now()
);
create table if not exists public.testimonials (
  id         uuid primary key default gen_random_uuid(),
  org_id     uuid not null references public.organizations (id) on delete cascade,
  customer_name text not null,
  quote      text not null,
  approved   boolean not null default false,
  created_at timestamptz not null default now()
);
create table if not exists public.exit_surveys (
  id         uuid primary key default gen_random_uuid(),
  org_id     uuid references public.organizations (id) on delete set null,
  reason     text not null,
  comment    text,
  created_at timestamptz not null default now()
);

-- RLS for new org tables
do $$
declare t text;
begin
  foreach t in array array[
    'sales_targets','price_tiers','cash_book','cheques','expense_budgets',
    'recurring_expenses','price_history','bundle_items','assets',
    'announcements','holidays','expense_claims','project_checklist',
    'webhook_deliveries','nps_responses','testimonials','exit_surveys'
  ] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon', t);
    execute format('grant select, insert, update, delete on public.%I to authenticated', t);
    execute format('grant all on public.%I to service_role', t);
    execute format('drop policy if exists "%s_select" on public.%I', t, t);
    execute format('create policy "%s_select" on public.%I for select using (org_id is null or public.is_org_member(org_id))', t, t);
    execute format('drop policy if exists "%s_insert" on public.%I', t, t);
    execute format('create policy "%s_insert" on public.%I for insert with check (org_id is null or public.can_edit_org(org_id))', t, t);
    execute format('drop policy if exists "%s_update" on public.%I', t, t);
    execute format('create policy "%s_update" on public.%I for update using (public.can_edit_org(org_id)) with check (public.can_edit_org(org_id))', t, t);
    execute format('drop policy if exists "%s_delete" on public.%I', t, t);
    execute format('create policy "%s_delete" on public.%I for delete using (public.can_edit_org(org_id))', t, t);
  end loop;
end $$;

select 'YourBizz groups 1-10 migration applied successfully' as status;
