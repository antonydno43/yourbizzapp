-- =====================================================================
-- YourBizz migration 12 — 500 upgrades, groups 1-50 (additive,
-- idempotent). Existing migrations untouched. Generic vertical /
-- ops tables power many groups without duplicating modules.
-- =====================================================================

create table if not exists public.appointments (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  customer_name text not null, phone text, email text,
  service text, starts_at timestamptz not null,
  status text not null default 'booked'
    check (status in ('booked', 'done', 'no_show', 'cancelled')),
  created_at timestamptz not null default now()
);
create table if not exists public.pos_sales (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  customer_name text, items_json jsonb not null default '[]'::jsonb,
  total_paise bigint not null default 0 check (total_paise >= 0),
  payment_mode text not null default 'cash'
    check (payment_mode in ('cash', 'upi', 'card', 'khata')),
  created_at timestamptz not null default now()
);
create table if not exists public.loyalty_points (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  contact_id uuid references public.contacts (id) on delete cascade,
  points integer not null default 0,
  reason text, created_at timestamptz not null default now()
);
create table if not exists public.vertical_records (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  vertical text not null check (vertical in (
    'education', 'real_estate', 'manufacturing', 'logistics',
    'retail', 'services', 'general')),
  kind text not null,
  title text not null,
  detail text,
  amount_paise bigint not null default 0,
  status text not null default 'open',
  due_date date,
  created_at timestamptz not null default now()
);
create table if not exists public.journal_entries (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  account text not null,
  debit_paise bigint not null default 0 check (debit_paise >= 0),
  credit_paise bigint not null default 0 check (credit_paise >= 0),
  note text, entry_date date not null default current_date,
  created_at timestamptz not null default now()
);
create table if not exists public.fixed_assets (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  name text not null,
  cost_paise bigint not null default 0,
  depreciation_percent numeric(5,2) not null default 10,
  purchased_on date,
  created_at timestamptz not null default now()
);
create table if not exists public.loans (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  lender text not null,
  principal_paise bigint not null default 0,
  emi_paise bigint not null default 0,
  due_day integer not null default 5 check (due_day between 1 and 28),
  created_at timestamptz not null default now()
);
create table if not exists public.okrs (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  objective text not null, key_result text,
  progress_percent integer not null default 0
    check (progress_percent between 0 and 100),
  quarter text, created_at timestamptz not null default now()
);
create table if not exists public.wiki_pages (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  title text not null, body text,
  created_at timestamptz not null default now()
);
create table if not exists public.contracts (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  title text not null, counterparty text,
  value_paise bigint not null default 0,
  renewal_date date,
  status text not null default 'active'
    check (status in ('draft', 'active', 'renewed', 'expired')),
  created_at timestamptz not null default now()
);
alter table public.tasks
  add column if not exists recurrence text
    check (recurrence in ('daily', 'weekly', 'monthly')),
  add column if not exists snoozed_until timestamptz;
alter table public.deals
  add column if not exists forecast_category text
    check (forecast_category in ('commit', 'best_case', 'pipeline', 'omitted'));
alter table public.accounts
  add column if not exists parent_account_id uuid
    references public.accounts (id) on delete set null;
alter table public.contacts
  add column if not exists contact_role text,
  add column if not exists preferred_language text;

do $$
declare t text;
begin
  foreach t in array array[
    'appointments','pos_sales','loyalty_points','vertical_records',
    'journal_entries','fixed_assets','loans','okrs','wiki_pages','contracts'
  ] loop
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

select 'YourBizz 500-upgrade migration applied successfully' as status;
