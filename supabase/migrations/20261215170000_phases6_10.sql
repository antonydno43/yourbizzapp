-- =====================================================================
-- YourBizz migration 6 — phases 6-10 (additive, idempotent)
-- Phase 6: trigram search indexes, record attachments.
-- Phase 7: invoice payments, deal line items, assignment rules,
--          lead first-response stamp.
-- Phase 8: custom roles, generic approvals.
-- Phase 9: customer portal tokens, referrals, workspace branding.
-- Phase 10: white-label brand name (currency already on organizations).
-- No existing object is modified except additive columns; new tables
-- follow the core RLS pattern (member read, editor manage).
-- =====================================================================

-- Trigram search indexes: best-effort. If pg_trgm is unavailable the
-- rest of the migration still applies (search keeps working, slower).
do $$
begin
  create extension if not exists pg_trgm;
  create index if not exists leads_name_trgm_idx
    on public.leads using gin ((first_name || ' ' || last_name) gin_trgm_ops);
  create index if not exists leads_company_trgm_idx
    on public.leads using gin (company gin_trgm_ops);
  create index if not exists contacts_name_trgm_idx
    on public.contacts using gin ((first_name || ' ' || last_name) gin_trgm_ops);
  create index if not exists accounts_name_trgm_idx
    on public.accounts using gin (name gin_trgm_ops);
  create index if not exists invoices_customer_trgm_idx
    on public.invoices using gin (customer_name gin_trgm_ops);
exception when others then
  raise notice 'pg_trgm unavailable, skipping trigram indexes: %', sqlerrm;
end $$;

-- ---------- Phase 6: record attachments -------------------------------
create table if not exists public.record_files (
  id           uuid primary key default gen_random_uuid(),
  org_id       uuid not null references public.organizations (id) on delete cascade,
  related_type text not null check (related_type in
    ('lead', 'contact', 'account', 'deal', 'invoice', 'case', 'project')),
  related_id   uuid not null,
  file_name    text not null check (char_length(file_name) between 1 and 200),
  storage_path text not null,
  size_bytes   bigint not null default 0 check (size_bytes >= 0),
  uploaded_by  uuid references public.profiles (id) on delete set null,
  created_at   timestamptz not null default now()
);
create index if not exists record_files_related_idx
  on public.record_files (org_id, related_type, related_id);

-- ---------- Phase 7: payments, deal items, assignment -----------------
create table if not exists public.invoice_payments (
  id           uuid primary key default gen_random_uuid(),
  org_id       uuid not null references public.organizations (id) on delete cascade,
  invoice_id   uuid not null references public.invoices (id) on delete cascade,
  amount_paise bigint not null check (amount_paise > 0),
  method       text not null default 'upi'
    check (method in ('upi', 'bank', 'cash', 'card', 'razorpay', 'other')),
  reference    text,
  paid_on      date not null default current_date,
  created_at   timestamptz not null default now()
);

create table if not exists public.deal_items (
  id               uuid primary key default gen_random_uuid(),
  org_id           uuid not null references public.organizations (id) on delete cascade,
  deal_id          uuid not null references public.deals (id) on delete cascade,
  name             text not null check (char_length(name) between 1 and 160),
  qty              numeric(10,2) not null default 1 check (qty > 0),
  unit_price_paise bigint not null default 0 check (unit_price_paise >= 0),
  created_at       timestamptz not null default now()
);

create table if not exists public.assignment_rules (
  id              uuid primary key default gen_random_uuid(),
  org_id          uuid not null references public.organizations (id) on delete cascade,
  source          text not null default 'any',
  assignee_id     uuid not null references public.profiles (id) on delete cascade,
  active          boolean not null default true,
  last_assigned_at timestamptz,
  created_at      timestamptz not null default now()
);

alter table public.leads
  add column if not exists first_response_at timestamptz;

-- ---------- Phase 8: custom roles + approvals -------------------------
create table if not exists public.custom_roles (
  id          uuid primary key default gen_random_uuid(),
  org_id      uuid not null references public.organizations (id) on delete cascade,
  name        text not null check (char_length(name) between 1 and 60),
  permissions jsonb not null default '{}'::jsonb,
  created_at  timestamptz not null default now(),
  unique (org_id, name)
);

alter table public.organization_members
  add column if not exists custom_role_id uuid
    references public.custom_roles (id) on delete set null;

create table if not exists public.approvals (
  id           uuid primary key default gen_random_uuid(),
  org_id       uuid not null references public.organizations (id) on delete cascade,
  kind         text not null check (kind in ('discount', 'expense', 'leave', 'other')),
  title        text not null check (char_length(title) between 1 and 160),
  detail       text,
  amount_paise bigint check (amount_paise is null or amount_paise >= 0),
  requested_by uuid references public.profiles (id) on delete set null,
  status       text not null default 'pending'
    check (status in ('pending', 'approved', 'rejected')),
  decided_by   uuid references public.profiles (id) on delete set null,
  decided_at   timestamptz,
  created_at   timestamptz not null default now()
);

-- ---------- Phase 9: portal, referrals, branding ----------------------
create table if not exists public.portal_tokens (
  id         uuid primary key default gen_random_uuid(),
  org_id     uuid not null references public.organizations (id) on delete cascade,
  email      text not null,
  token_hash text not null unique,
  expires_at timestamptz not null default (now() + interval '30 days'),
  created_at timestamptz not null default now()
);

create table if not exists public.referrals (
  id             uuid primary key default gen_random_uuid(),
  org_id         uuid not null references public.organizations (id) on delete cascade,
  code           text not null,
  referred_email text,
  status         text not null default 'clicked'
    check (status in ('clicked', 'signed_up', 'paid')),
  created_at     timestamptz not null default now()
);

alter table public.organizations
  add column if not exists referral_code text,
  add column if not exists brand_color text,
  add column if not exists logo_url text,
  add column if not exists custom_brand_name text;

create unique index if not exists organizations_referral_code_idx
  on public.organizations (referral_code) where referral_code is not null;

-- ---------- RLS: core pattern -----------------------------------------
do $$
declare
  t text;
  new_tables text[] := array[
    'record_files','invoice_payments','deal_items','assignment_rules',
    'custom_roles','approvals','portal_tokens','referrals'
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

select 'YourBizz phases 6-10 migration applied successfully' as status;
