-- =====================================================================
-- YourBizz migration 16 — Depth batch 2 (additive, idempotent).
-- Books (vendor bills/payables/TDS) · Inventory (warehouses, receives)
-- Campaigns (block builder, A/B split) · WhatsApp (shared inbox,
-- quick replies, keyword auto-replies) · Projects (templates,
-- timesheet approval, task dates/progress).
-- Existing migrations untouched; existing rows keep working.
-- =====================================================================

-- ---------- Books: vendor bills / payables ---------------------------
create table if not exists public.vendor_bills (
  id              uuid primary key default gen_random_uuid(),
  org_id          uuid not null references public.organizations (id) on delete cascade,
  supplier_id     uuid references public.suppliers (id) on delete set null,
  vendor_name     text not null,
  bill_number     text,
  category        text not null default 'other',
  amount_paise    bigint not null default 0 check (amount_paise >= 0),
  tax_paise       bigint not null default 0 check (tax_paise >= 0),
  tds_percent     numeric(5,2) not null default 0 check (tds_percent between 0 and 30),
  amount_paid_paise bigint not null default 0 check (amount_paid_paise >= 0),
  bill_date       date not null default current_date,
  due_date        date,
  notes           text,
  created_at      timestamptz not null default now()
);
create index if not exists vendor_bills_org_idx
  on public.vendor_bills (org_id, due_date);

-- ---------- Inventory: warehouses + stock by location ----------------
create table if not exists public.warehouses (
  id         uuid primary key default gen_random_uuid(),
  org_id     uuid not null references public.organizations (id) on delete cascade,
  name       text not null check (char_length(name) between 1 and 80),
  city       text,
  is_default boolean not null default false,
  created_at timestamptz not null default now(),
  unique (org_id, name)
);

create table if not exists public.warehouse_stock (
  id           uuid primary key default gen_random_uuid(),
  org_id       uuid not null references public.organizations (id) on delete cascade,
  warehouse_id uuid not null references public.warehouses (id) on delete cascade,
  product_id   uuid not null references public.products (id) on delete cascade,
  quantity     integer not null default 0,
  unique (warehouse_id, product_id)
);
create index if not exists warehouse_stock_org_idx
  on public.warehouse_stock (org_id, product_id);

insert into public.warehouses (org_id, name, is_default)
select o.id, 'Main warehouse', true from public.organizations o
on conflict (org_id, name) do nothing;

-- Purchase receives: goods actually received against a PO.
create table if not exists public.purchase_receives (
  id           uuid primary key default gen_random_uuid(),
  org_id       uuid not null references public.organizations (id) on delete cascade,
  purchase_order_id uuid references public.purchase_orders (id) on delete set null,
  warehouse_id uuid references public.warehouses (id) on delete set null,
  product_id   uuid references public.products (id) on delete set null,
  product_name text not null,
  quantity     integer not null check (quantity > 0),
  received_on  date not null default current_date,
  notes        text,
  created_at   timestamptz not null default now()
);
create index if not exists purchase_receives_org_idx
  on public.purchase_receives (org_id, created_at desc);

-- ---------- Campaigns: block builder + real A/B ----------------------
alter table public.campaigns
  add column if not exists subject text,
  add column if not exists blocks jsonb not null default '[]'::jsonb,
  add column if not exists segment jsonb not null default '{}'::jsonb,
  add column if not exists ab_split_percent integer not null default 50
    check (ab_split_percent between 10 and 90),
  add column if not exists sent_count integer not null default 0,
  add column if not exists sent_at timestamptz;

alter table public.campaign_members
  add column if not exists variant text check (variant in ('a', 'b')),
  add column if not exists email text;

-- ---------- WhatsApp: shared inbox -----------------------------------
create table if not exists public.whatsapp_conversations (
  id           uuid primary key default gen_random_uuid(),
  org_id       uuid not null references public.organizations (id) on delete cascade,
  phone        text not null,
  contact_id   uuid references public.contacts (id) on delete set null,
  assignee_id  uuid references public.profiles (id) on delete set null,
  status       text not null default 'open' check (status in ('open', 'resolved')),
  labels       text,
  last_message_at timestamptz not null default now(),
  created_at   timestamptz not null default now(),
  unique (org_id, phone)
);

create table if not exists public.whatsapp_quick_replies (
  id         uuid primary key default gen_random_uuid(),
  org_id     uuid not null references public.organizations (id) on delete cascade,
  title      text not null check (char_length(title) between 1 and 80),
  body       text not null,
  created_at timestamptz not null default now(),
  unique (org_id, title)
);

create table if not exists public.whatsapp_auto_replies (
  id         uuid primary key default gen_random_uuid(),
  org_id     uuid not null references public.organizations (id) on delete cascade,
  keyword    text not null check (char_length(keyword) between 1 and 60),
  reply      text not null,
  is_active  boolean not null default true,
  created_at timestamptz not null default now(),
  unique (org_id, keyword)
);

-- ---------- Projects: templates, dates, progress, approval -----------
create table if not exists public.project_templates (
  id         uuid primary key default gen_random_uuid(),
  org_id     uuid not null references public.organizations (id) on delete cascade,
  name       text not null check (char_length(name) between 1 and 100),
  -- [{title, days_offset, duration_days, priority}]
  tasks      jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now(),
  unique (org_id, name)
);

alter table public.tasks
  add column if not exists start_date date,
  add column if not exists percent_complete integer not null default 0
    check (percent_complete between 0 and 100);

alter table public.time_entries
  add column if not exists approval_status text not null default 'pending'
    check (approval_status in ('pending', 'approved', 'rejected')),
  add column if not exists billable boolean not null default true;

alter table public.projects
  add column if not exists client_name text,
  add column if not exists template_name text;

-- ---------- RLS -------------------------------------------------------
do $$
declare t text;
begin
  foreach t in array array[
    'vendor_bills', 'warehouses', 'warehouse_stock', 'purchase_receives',
    'whatsapp_conversations', 'whatsapp_quick_replies',
    'whatsapp_auto_replies', 'project_templates'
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
    execute format('create policy "%s_update" on public.%I for update using (public.can_edit_org(org_id) or public.is_org_member(org_id)) with check (public.is_org_member(org_id))', t, t);
    execute format('drop policy if exists "%s_delete" on public.%I', t, t);
    execute format('create policy "%s_delete" on public.%I for delete using (public.can_edit_org(org_id))', t, t);
  end loop;
end $$;

select 'YourBizz depth-batch-2 migration applied successfully' as status;
