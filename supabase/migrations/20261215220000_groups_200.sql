-- =====================================================================
-- YourBizz migration 11 — 200 upgrades, groups 1-20 (additive,
-- idempotent). Existing migrations untouched.
-- =====================================================================

alter table public.leads
  add column if not exists is_vip boolean not null default false,
  add column if not exists do_not_contact boolean not null default false,
  add column if not exists source_cost_paise bigint not null default 0;
alter table public.contacts
  add column if not exists is_vip boolean not null default false,
  add column if not exists do_not_contact boolean not null default false,
  add column if not exists sms_opt_in boolean not null default false;
alter table public.deals
  add column if not exists stage_changed_at timestamptz,
  add column if not exists currency text not null default 'INR',
  add column if not exists collaborators text;
alter table public.invoices
  add column if not exists doc_type text not null default 'invoice'
    check (doc_type in ('invoice', 'proforma', 'challan', 'debit_note')),
  add column if not exists vehicle_no text,
  add column if not exists transporter text,
  add column if not exists reverse_charge boolean not null default false,
  add column if not exists promise_to_pay date,
  add column if not exists disputed boolean not null default false,
  add column if not exists late_fee_percent numeric(5,2) not null default 0;
alter table public.products
  add column if not exists serial_tracked boolean not null default false,
  add column if not exists warranty_months integer not null default 0;
alter table public.sales_orders
  add column if not exists tracking_no text,
  add column if not exists courier text,
  add column if not exists delivery_status text not null default 'pending'
    check (delivery_status in ('pending', 'packed', 'shipped', 'delivered', 'returned'));
alter table public.cases
  add column if not exists reopened_count integer not null default 0,
  add column if not exists sentiment text;
alter table public.employees
  add column if not exists emergency_contact text,
  add column if not exists manager_id uuid references public.employees (id) on delete set null,
  add column if not exists basic_paise bigint not null default 0;
alter table public.tasks
  add column if not exists estimate_hours numeric(8,2) not null default 0,
  add column if not exists parent_task_id uuid references public.tasks (id) on delete cascade;
alter table public.projects
  add column if not exists health text not null default 'green'
    check (health in ('green', 'amber', 'red'));
alter table public.organizations
  add column if not exists composition_scheme boolean not null default false,
  add column if not exists dark_mode_default boolean not null default false,
  add column if not exists cookie_banner boolean not null default true;
alter table public.profiles
  add column if not exists signature text,
  add column if not exists density text not null default 'comfortable'
    check (density in ('comfortable', 'compact'));

create table if not exists public.email_templates (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  name text not null, subject text, body text,
  created_at timestamptz not null default now()
);
create table if not exists public.scheduled_messages (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  channel text not null check (channel in ('email', 'whatsapp', 'sms')),
  recipient text not null, body text not null,
  send_at timestamptz not null, sent_at timestamptz,
  created_at timestamptz not null default now()
);
create table if not exists public.instalments (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  invoice_id uuid references public.invoices (id) on delete cascade,
  amount_paise bigint not null default 0 check (amount_paise >= 0),
  due_date date not null, paid boolean not null default false,
  created_at timestamptz not null default now()
);
create table if not exists public.serial_units (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  product_id uuid references public.products (id) on delete cascade,
  serial_no text not null, warranty_until date,
  status text not null default 'in_stock'
    check (status in ('in_stock', 'sold', 'returned', 'damaged')),
  created_at timestamptz not null default now()
);
create table if not exists public.stock_transfers (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  product_id uuid references public.products (id) on delete cascade,
  from_location text, to_location text,
  qty integer not null default 1 check (qty > 0),
  created_at timestamptz not null default now()
);
create table if not exists public.kb_articles (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  category text not null default 'general',
  title text not null, body text,
  helpful_votes integer not null default 0,
  published boolean not null default true,
  created_at timestamptz not null default now()
);
create table if not exists public.audience_segments (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  name text not null, filter_json jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create table if not exists public.social_drafts (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  platform text not null default 'instagram',
  body text not null, scheduled_for timestamptz,
  status text not null default 'draft'
    check (status in ('draft', 'scheduled', 'posted')),
  created_at timestamptz not null default now()
);
create table if not exists public.automation_runs (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  rule_name text not null, detail text,
  created_at timestamptz not null default now()
);
create table if not exists public.visit_logs (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  profile_id uuid references public.profiles (id) on delete set null,
  customer_name text, note text, location_note text,
  created_at timestamptz not null default now()
);
create table if not exists public.incidents (
  id uuid primary key default gen_random_uuid(),
  org_id uuid references public.organizations (id) on delete set null,
  title text not null, detail text,
  status text not null default 'open'
    check (status in ('open', 'monitoring', 'resolved')),
  created_at timestamptz not null default now()
);
create table if not exists public.change_requests (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  project_id uuid references public.projects (id) on delete cascade,
  title text not null, cost_paise bigint not null default 0,
  status text not null default 'pending'
    check (status in ('pending', 'approved', 'rejected')),
  created_at timestamptz not null default now()
);

do $$
declare t text;
begin
  foreach t in array array[
    'email_templates','scheduled_messages','instalments','serial_units',
    'stock_transfers','kb_articles','audience_segments','social_drafts',
    'automation_runs','visit_logs','incidents','change_requests'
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

select 'YourBizz 200-upgrade migration applied successfully' as status;
