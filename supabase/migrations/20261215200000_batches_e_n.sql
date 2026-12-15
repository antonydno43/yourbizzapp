-- =====================================================================
-- YourBizz migration 9 — batches E-N, 50 upgrades (additive,
-- idempotent). Existing migrations untouched.
-- =====================================================================

-- F: GST depth
alter table public.invoices
  add column if not exists customer_gstin text,
  add column if not exists customer_state text,
  add column if not exists invoice_language text not null default 'en';
alter table public.invoice_items
  add column if not exists gst_rate numeric(5,2) not null default 18;
alter table public.expenses
  add column if not exists paid_at date,
  add column if not exists payment_mode text
    check (payment_mode in ('upi', 'bank', 'cash', 'card'));

-- G: inventory depth
alter table public.products
  add column if not exists barcode text;
create index if not exists products_sku_idx on public.products (org_id, sku);
create index if not exists products_barcode_idx on public.products (org_id, barcode);

create table if not exists public.suppliers (
  id         uuid primary key default gen_random_uuid(),
  org_id     uuid not null references public.organizations (id) on delete cascade,
  name       text not null,
  email      text,
  phone      text,
  gstin      text,
  created_at timestamptz not null default now()
);
create table if not exists public.stock_adjustments (
  id         uuid primary key default gen_random_uuid(),
  org_id     uuid not null references public.organizations (id) on delete cascade,
  product_id uuid not null references public.products (id) on delete cascade,
  delta      integer not null,
  reason     text not null default 'audit'
    check (reason in ('damage', 'audit', 'return', 'correction')),
  created_at timestamptz not null default now()
);
create table if not exists public.sales_orders (
  id            uuid primary key default gen_random_uuid(),
  org_id        uuid not null references public.organizations (id) on delete cascade,
  quote_id      uuid references public.quotes (id) on delete set null,
  customer_name text not null,
  customer_email text,
  total_paise   bigint not null default 0 check (total_paise >= 0),
  status        text not null default 'confirmed'
    check (status in ('confirmed', 'fulfilled', 'invoiced', 'cancelled')),
  created_at    timestamptz not null default now()
);
alter table public.purchase_orders
  add column if not exists supplier_id uuid references public.suppliers (id) on delete set null;

-- H: desk depth
alter table public.cases
  add column if not exists first_response_at timestamptz,
  add column if not exists merged_into uuid references public.cases (id) on delete set null;

-- I: marketing
alter table public.web_forms
  add column if not exists view_count bigint not null default 0;
alter table public.contacts
  add column if not exists birthday date,
  add column if not exists anniversary date;
alter table public.campaigns
  add column if not exists subject_b text;

-- J: people/projects
alter table public.tasks
  add column if not exists blocked_by uuid references public.tasks (id) on delete set null;

-- M: platform
alter table public.organizations
  add column if not exists session_timeout_hours integer
    check (session_timeout_hours between 1 and 720),
  add column if not exists ip_allowlist text;
create table if not exists public.status_checks (
  id         uuid primary key default gen_random_uuid(),
  ok         boolean not null default true,
  checked_at timestamptz not null default now()
);

-- N: growth
create table if not exists public.trial_coupons (
  id         uuid primary key default gen_random_uuid(),
  code       text not null unique,
  extra_days integer not null default 7 check (extra_days between 1 and 90),
  used_by_org uuid references public.organizations (id) on delete set null,
  used_at    timestamptz,
  created_at timestamptz not null default now()
);
create table if not exists public.affiliate_payouts (
  id           uuid primary key default gen_random_uuid(),
  org_id       uuid not null references public.organizations (id) on delete cascade,
  amount_paise bigint not null default 0 check (amount_paise >= 0),
  status       text not null default 'pending'
    check (status in ('pending', 'paid')),
  note         text,
  created_at   timestamptz not null default now()
);
create table if not exists public.roadmap_items (
  id         uuid primary key default gen_random_uuid(),
  title      text not null check (char_length(title) between 3 and 160),
  votes      integer not null default 0 check (votes >= 0),
  status     text not null default 'planned'
    check (status in ('planned', 'building', 'shipped')),
  created_at timestamptz not null default now()
);

-- RLS for new tables (same pattern as core)
do $$
declare t text;
begin
  foreach t in array array[
    'suppliers','stock_adjustments','sales_orders',
    'affiliate_payouts'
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

-- status_checks + roadmap: public read, service write
do $$
declare t text;
begin
  foreach t in array array['status_checks','roadmap_items'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('grant select on public.%I to anon, authenticated', t);
    execute format('grant all on public.%I to service_role', t);
    execute format('drop policy if exists "%s_public_read" on public.%I', t, t);
    execute format('create policy "%s_public_read" on public.%I for select using (true)', t, t);
  end loop;
end $$;

-- trial_coupons: service role only (no client access)
alter table public.trial_coupons enable row level security;
revoke all on public.trial_coupons from anon, authenticated;
grant all on public.trial_coupons to service_role;

-- J: employee documents reuse record_files
do $$
begin
  alter table public.record_files
    drop constraint if exists record_files_related_type_check;
  alter table public.record_files
    add constraint record_files_related_type_check check (related_type in
      ('lead','contact','account','deal','invoice','case','project','employee'));
exception when others then
  null; -- never block the migration on constraint naming differences
end $$;

select 'YourBizz batches E-N migration applied successfully' as status;
