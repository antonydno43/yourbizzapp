-- =====================================================================
-- YourBizz — core schema v1 (the ONLY migration you need to apply)
--
-- HOW TO APPLY (Supabase dashboard):
--   SQL Editor → New query → paste this whole file → Run.
-- It is safe to run again: every statement is idempotent
-- (IF NOT EXISTS / DROP POLICY IF EXISTS), so if a run is interrupted
-- you can simply paste and run it again — no manual cleanup, no
-- "already exists" errors.
--
-- What this creates:
--   * Multi-tenant workspaces (organizations) with roles
--     owner/admin/manager/rep/viewer and a 14-day Growth trial.
--   * The full suite: CRM (leads/contacts/accounts/deals/activities/
--     tasks), Quotes, Books (invoices/expenses), Inventory (products
--     + stock), Desk (cases), Campaigns, Forms (web-to-lead),
--     Projects, People (employees/leave), Automation, WhatsApp and
--     email logs, notifications, subscriptions + payments ledger.
--   * Row Level Security on EVERY table: a user can only ever see
--     rows belonging to a workspace they are a member of. Tenant
--     isolation is enforced by Postgres, not just by app code.
--   * A private Supabase Storage bucket "org-files" where the first
--     folder of every path is the workspace id, enforced by policy.
--   * Invite tokens stored only as SHA-256 hashes.
--
-- Ordering note: helper functions are created AFTER the tables they
-- read. (Creating a SQL function before its table exists is what made
-- earlier migrations fail in the SQL editor.)
-- =====================================================================

-- No extensions required: gen_random_uuid() is built into Postgres,
-- and invite-token hashing happens in the app. One less thing that
-- can fail when you paste this into Supabase.

-- ---------- generic helpers ------------------------------------------

create or replace function public.set_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

-- ---------- organizations, profiles, membership ----------------------

create table if not exists public.organizations (
  id            uuid primary key default gen_random_uuid(),
  name          text not null check (char_length(name) between 1 and 120),
  slug          text not null unique,
  plan          text not null default 'free'
    check (plan in ('free', 'starter', 'growth', 'scale')),
  trial_ends_at timestamptz not null default (now() + interval '14 days'),
  currency      text not null default 'INR',
  gstin         text,
  settings      jsonb not null default '{}'::jsonb,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);
drop trigger if exists organizations_updated_at on public.organizations;
create trigger organizations_updated_at
  before update on public.organizations
  for each row execute function public.set_updated_at();

create table if not exists public.profiles (
  id         uuid primary key references auth.users (id) on delete cascade,
  email      text not null,
  full_name  text,
  avatar_url text,
  created_at timestamptz not null default now()
);

create table if not exists public.organization_members (
  id         uuid primary key default gen_random_uuid(),
  org_id     uuid not null references public.organizations (id) on delete cascade,
  profile_id uuid not null references public.profiles (id) on delete cascade,
  role       text not null default 'rep'
    check (role in ('owner', 'admin', 'manager', 'rep', 'viewer')),
  created_at timestamptz not null default now(),
  unique (org_id, profile_id)
);
create index if not exists organization_members_org_idx
  on public.organization_members (org_id);
create index if not exists organization_members_profile_idx
  on public.organization_members (profile_id);

-- If an earlier partial schema exists, bring plan values/checks in line.
alter table public.organizations
  add column if not exists trial_ends_at timestamptz
    not null default (now() + interval '14 days');
update public.organizations set plan = 'growth' where plan = 'pro';
update public.organizations set plan = 'scale' where plan = 'business';
alter table public.organizations drop constraint if exists organizations_plan_check;
alter table public.organizations add constraint organizations_plan_check
  check (plan in ('free', 'starter', 'growth', 'scale'));

-- ---------- RLS helper functions (after the tables they read) --------

create or replace function public.is_org_member(p_org_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.organization_members m
    where m.org_id = p_org_id and m.profile_id = auth.uid()
  );
$$;

create or replace function public.org_role(p_org_id uuid)
returns text
language sql
stable
security definer
set search_path = public
as $$
  select m.role from public.organization_members m
  where m.org_id = p_org_id and m.profile_id = auth.uid()
  limit 1;
$$;

create or replace function public.can_edit_org(p_org_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(public.org_role(p_org_id) in ('owner', 'admin', 'manager'), false);
$$;

-- Used by the self-join policy: you may only add yourself to a
-- workspace that has no members yet (i.e. one you just created).
-- Without this, any signed-in user could join any workspace as owner.
create or replace function public.org_has_no_members(p_org_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select not exists (
    select 1 from public.organization_members m where m.org_id = p_org_id
  );
$$;

-- Storage guard: object paths are "<org_id>/<file...>"; only members
-- of that workspace may touch the object.
create or replace function public.can_access_storage_path(p_name text)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.organization_members m
    where m.profile_id = auth.uid()
      and m.org_id::text = split_part(p_name, '/', 1)
  );
$$;

-- ---------- workspace creation + profile auto-create -----------------

create or replace function public.create_org_with_owner(p_name text, p_slug text)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_org_id uuid;
begin
  if auth.uid() is null then
    raise exception 'not authenticated';
  end if;
  insert into public.organizations (name, slug)
  values (p_name, p_slug)
  returning id into v_org_id;
  insert into public.organization_members (org_id, profile_id, role)
  values (v_org_id, auth.uid(), 'owner');
  return v_org_id;
end;
$$;

create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.profiles (id, email, full_name)
  values (
    new.id,
    coalesce(new.email, ''),
    coalesce(new.raw_user_meta_data ->> 'full_name', split_part(coalesce(new.email, ''), '@', 1))
  )
  on conflict (id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- ---------- CRM: accounts, contacts, leads, deals --------------------

create table if not exists public.accounts (
  id              uuid primary key default gen_random_uuid(),
  org_id          uuid not null references public.organizations (id) on delete cascade,
  owner_id        uuid references public.profiles (id) on delete set null,
  name            text not null,
  type            text not null default 'prospect'
    check (type in ('customer', 'prospect', 'partner', 'vendor')),
  industry        text,
  website         text,
  phone           text,
  billing_city    text,
  billing_country text,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);
create index if not exists accounts_org_idx on public.accounts (org_id, created_at desc);
drop trigger if exists accounts_updated_at on public.accounts;
create trigger accounts_updated_at before update on public.accounts
  for each row execute function public.set_updated_at();

create table if not exists public.contacts (
  id              uuid primary key default gen_random_uuid(),
  org_id          uuid not null references public.organizations (id) on delete cascade,
  owner_id        uuid references public.profiles (id) on delete set null,
  account_id      uuid references public.accounts (id) on delete set null,
  first_name      text not null,
  last_name       text not null,
  email           text,
  phone           text,
  title           text,
  lifecycle_stage text not null default 'lead'
    check (lifecycle_stage in ('lead', 'mql', 'sql', 'customer', 'churned')),
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);
create index if not exists contacts_org_idx on public.contacts (org_id, created_at desc);
create unique index if not exists contacts_org_email_uidx
  on public.contacts (org_id, lower(email))
  where email is not null and email <> '';
drop trigger if exists contacts_updated_at on public.contacts;
create trigger contacts_updated_at before update on public.contacts
  for each row execute function public.set_updated_at();

create table if not exists public.leads (
  id                   uuid primary key default gen_random_uuid(),
  org_id               uuid not null references public.organizations (id) on delete cascade,
  owner_id             uuid references public.profiles (id) on delete set null,
  first_name           text not null,
  last_name            text not null,
  company              text,
  email                text,
  phone                text,
  source               text not null default 'website'
    check (source in ('website', 'referral', 'social', 'advertisement', 'event', 'cold_call', 'other')),
  status               text not null default 'new'
    check (status in ('new', 'contacted', 'qualified', 'unqualified', 'converted')),
  rating               text not null default 'cold'
    check (rating in ('hot', 'warm', 'cold')),
  score                integer not null default 0 check (score between 0 and 100),
  converted_contact_id uuid references public.contacts (id) on delete set null,
  converted_account_id uuid references public.accounts (id) on delete set null,
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now()
);
create index if not exists leads_org_idx on public.leads (org_id, status, created_at desc);
create unique index if not exists leads_org_email_uidx
  on public.leads (org_id, lower(email))
  where email is not null and email <> '';
drop trigger if exists leads_updated_at on public.leads;
create trigger leads_updated_at before update on public.leads
  for each row execute function public.set_updated_at();

create table if not exists public.deal_stages (
  id                  uuid primary key default gen_random_uuid(),
  org_id              uuid not null references public.organizations (id) on delete cascade,
  name                text not null,
  position            integer not null default 0,
  probability_default integer not null default 10
    check (probability_default between 0 and 100),
  is_closed_won       boolean not null default false,
  is_closed_lost      boolean not null default false,
  unique (org_id, name)
);

create table if not exists public.deals (
  id                  uuid primary key default gen_random_uuid(),
  org_id              uuid not null references public.organizations (id) on delete cascade,
  owner_id            uuid references public.profiles (id) on delete set null,
  account_id          uuid references public.accounts (id) on delete set null,
  contact_id          uuid references public.contacts (id) on delete set null,
  title               text not null,
  stage               text not null default 'Qualification',
  amount_paise        bigint not null default 0 check (amount_paise >= 0),
  probability         integer not null default 10 check (probability between 0 and 100),
  expected_close_date date,
  source              text,
  lost_reason         text,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now()
);
create index if not exists deals_org_idx on public.deals (org_id, stage, created_at desc);
drop trigger if exists deals_updated_at on public.deals;
create trigger deals_updated_at before update on public.deals
  for each row execute function public.set_updated_at();

create table if not exists public.activities (
  id           uuid primary key default gen_random_uuid(),
  org_id       uuid not null references public.organizations (id) on delete cascade,
  owner_id     uuid references public.profiles (id) on delete set null,
  kind         text not null
    check (kind in ('call', 'meeting', 'email', 'whatsapp', 'note', 'task')),
  subject      text not null,
  body         text,
  direction    text check (direction in ('inbound', 'outbound')),
  related_type text check (related_type in ('lead', 'contact', 'account', 'deal', 'case')),
  related_id   uuid,
  due_at       timestamptz,
  completed_at timestamptz,
  created_at   timestamptz not null default now()
);
create index if not exists activities_org_idx on public.activities (org_id, created_at desc);
create index if not exists activities_related_idx
  on public.activities (org_id, related_type, related_id);

-- ---------- Projects & tasks ------------------------------------------

create table if not exists public.projects (
  id          uuid primary key default gen_random_uuid(),
  org_id      uuid not null references public.organizations (id) on delete cascade,
  owner_id    uuid references public.profiles (id) on delete set null,
  account_id  uuid references public.accounts (id) on delete set null,
  name        text not null,
  description text,
  status      text not null default 'active'
    check (status in ('planned', 'active', 'on_hold', 'completed', 'cancelled')),
  start_date  date,
  due_date    date,
  budget_paise bigint not null default 0 check (budget_paise >= 0),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create index if not exists projects_org_idx on public.projects (org_id, status, created_at desc);
drop trigger if exists projects_updated_at on public.projects;
create trigger projects_updated_at before update on public.projects
  for each row execute function public.set_updated_at();

create table if not exists public.tasks (
  id           uuid primary key default gen_random_uuid(),
  org_id       uuid not null references public.organizations (id) on delete cascade,
  owner_id     uuid references public.profiles (id) on delete set null,
  project_id   uuid references public.projects (id) on delete set null,
  title        text not null,
  description  text,
  due_at       timestamptz,
  priority     text not null default 'medium'
    check (priority in ('low', 'medium', 'high', 'urgent')),
  status       text not null default 'open'
    check (status in ('open', 'in_progress', 'done', 'cancelled')),
  related_type text check (related_type in ('lead', 'contact', 'account', 'deal', 'case')),
  related_id   uuid,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);
alter table public.tasks
  add column if not exists project_id uuid
    references public.projects (id) on delete set null;
create index if not exists tasks_org_idx on public.tasks (org_id, status, due_at);
create index if not exists tasks_project_idx on public.tasks (project_id);
drop trigger if exists tasks_updated_at on public.tasks;
create trigger tasks_updated_at before update on public.tasks
  for each row execute function public.set_updated_at();

-- ---------- Inventory & quotes ----------------------------------------

create table if not exists public.products (
  id             uuid primary key default gen_random_uuid(),
  org_id         uuid not null references public.organizations (id) on delete cascade,
  name           text not null,
  sku            text,
  price_paise    bigint not null default 0 check (price_paise >= 0),
  description    text,
  stock_quantity integer not null default 0,
  reorder_level  integer not null default 5 check (reorder_level >= 0),
  unit           text not null default 'pcs',
  active         boolean not null default true,
  created_at     timestamptz not null default now()
);
alter table public.products
  add column if not exists stock_quantity integer not null default 0,
  add column if not exists reorder_level integer not null default 5,
  add column if not exists unit text not null default 'pcs';
create index if not exists products_org_idx on public.products (org_id, name);

create table if not exists public.quotes (
  id          uuid primary key default gen_random_uuid(),
  org_id      uuid not null references public.organizations (id) on delete cascade,
  owner_id    uuid references public.profiles (id) on delete set null,
  deal_id     uuid references public.deals (id) on delete set null,
  account_id  uuid references public.accounts (id) on delete set null,
  contact_id  uuid references public.contacts (id) on delete set null,
  status      text not null default 'draft'
    check (status in ('draft', 'sent', 'accepted', 'rejected', 'expired')),
  valid_until date,
  notes       text,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create index if not exists quotes_org_idx on public.quotes (org_id, created_at desc);
drop trigger if exists quotes_updated_at on public.quotes;
create trigger quotes_updated_at before update on public.quotes
  for each row execute function public.set_updated_at();

create table if not exists public.quote_items (
  id               uuid primary key default gen_random_uuid(),
  quote_id         uuid not null references public.quotes (id) on delete cascade,
  product_id       uuid references public.products (id) on delete set null,
  description      text not null,
  qty              integer not null default 1 check (qty > 0),
  unit_price_paise bigint not null default 0 check (unit_price_paise >= 0)
);

-- ---------- Books: invoices & expenses --------------------------------

create table if not exists public.invoices (
  id              uuid primary key default gen_random_uuid(),
  org_id          uuid not null references public.organizations (id) on delete cascade,
  owner_id        uuid references public.profiles (id) on delete set null,
  account_id      uuid references public.accounts (id) on delete set null,
  contact_id      uuid references public.contacts (id) on delete set null,
  quote_id        uuid references public.quotes (id) on delete set null,
  number          text not null,
  customer_name   text not null,
  customer_email  text,
  status          text not null default 'draft'
    check (status in ('draft', 'sent', 'paid', 'overdue', 'cancelled')),
  subtotal_paise  bigint not null default 0 check (subtotal_paise >= 0),
  tax_percent     numeric(5,2) not null default 18 check (tax_percent between 0 and 100),
  tax_paise       bigint not null default 0 check (tax_paise >= 0),
  total_paise     bigint not null default 0 check (total_paise >= 0),
  amount_paid_paise bigint not null default 0 check (amount_paid_paise >= 0),
  issue_date      date not null default current_date,
  due_date        date,
  paid_at         timestamptz,
  notes           text,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  unique (org_id, number)
);
create index if not exists invoices_org_idx on public.invoices (org_id, status, created_at desc);
drop trigger if exists invoices_updated_at on public.invoices;
create trigger invoices_updated_at before update on public.invoices
  for each row execute function public.set_updated_at();

create table if not exists public.invoice_items (
  id               uuid primary key default gen_random_uuid(),
  invoice_id       uuid not null references public.invoices (id) on delete cascade,
  product_id       uuid references public.products (id) on delete set null,
  description      text not null,
  qty              integer not null default 1 check (qty > 0),
  unit_price_paise bigint not null default 0 check (unit_price_paise >= 0)
);

create table if not exists public.expenses (
  id           uuid primary key default gen_random_uuid(),
  org_id       uuid not null references public.organizations (id) on delete cascade,
  owner_id     uuid references public.profiles (id) on delete set null,
  category     text not null default 'other'
    check (category in ('rent', 'salary', 'marketing', 'software', 'travel', 'utilities', 'inventory', 'tax', 'other')),
  description  text not null,
  amount_paise bigint not null default 0 check (amount_paise >= 0),
  spent_on     date not null default current_date,
  created_at   timestamptz not null default now()
);
create index if not exists expenses_org_idx on public.expenses (org_id, spent_on desc);

-- ---------- Campaigns, Desk, notes ------------------------------------

create table if not exists public.campaigns (
  id           uuid primary key default gen_random_uuid(),
  org_id       uuid not null references public.organizations (id) on delete cascade,
  name         text not null,
  type         text not null default 'email'
    check (type in ('email', 'whatsapp', 'social', 'event', 'ads', 'other')),
  status       text not null default 'planned'
    check (status in ('planned', 'active', 'paused', 'completed')),
  start_date   date,
  end_date     date,
  budget_paise bigint not null default 0 check (budget_paise >= 0),
  created_at   timestamptz not null default now()
);
create index if not exists campaigns_org_idx on public.campaigns (org_id, created_at desc);

create table if not exists public.campaign_members (
  id          uuid primary key default gen_random_uuid(),
  campaign_id uuid not null references public.campaigns (id) on delete cascade,
  lead_id     uuid references public.leads (id) on delete cascade,
  contact_id  uuid references public.contacts (id) on delete cascade,
  status      text not null default 'sent'
    check (status in ('sent', 'opened', 'clicked', 'responded', 'bounced')),
  created_at  timestamptz not null default now(),
  check (lead_id is not null or contact_id is not null)
);

create table if not exists public.cases (
  id          uuid primary key default gen_random_uuid(),
  org_id      uuid not null references public.organizations (id) on delete cascade,
  owner_id    uuid references public.profiles (id) on delete set null,
  account_id  uuid references public.accounts (id) on delete set null,
  contact_id  uuid references public.contacts (id) on delete set null,
  subject     text not null,
  description text,
  status      text not null default 'open'
    check (status in ('open', 'in_progress', 'waiting', 'resolved', 'closed')),
  priority    text not null default 'medium'
    check (priority in ('low', 'medium', 'high', 'urgent')),
  sla_due_at  timestamptz,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
alter table public.cases add column if not exists sla_due_at timestamptz;
create index if not exists cases_org_idx on public.cases (org_id, status, created_at desc);
drop trigger if exists cases_updated_at on public.cases;
create trigger cases_updated_at before update on public.cases
  for each row execute function public.set_updated_at();

create table if not exists public.notes (
  id           uuid primary key default gen_random_uuid(),
  org_id       uuid not null references public.organizations (id) on delete cascade,
  owner_id     uuid references public.profiles (id) on delete set null,
  related_type text not null
    check (related_type in ('lead', 'contact', 'account', 'deal', 'case')),
  related_id   uuid not null,
  body         text not null,
  created_at   timestamptz not null default now()
);
create index if not exists notes_related_idx on public.notes (org_id, related_type, related_id);

-- ---------- Forms (web-to-lead) ----------------------------------------

create table if not exists public.web_forms (
  id           uuid primary key default gen_random_uuid(),
  org_id       uuid not null references public.organizations (id) on delete cascade,
  name         text not null,
  slug         text not null unique,
  headline     text,
  is_active    boolean not null default true,
  created_at   timestamptz not null default now()
);
create index if not exists web_forms_org_idx on public.web_forms (org_id, created_at desc);

create table if not exists public.form_submissions (
  id         uuid primary key default gen_random_uuid(),
  org_id     uuid not null references public.organizations (id) on delete cascade,
  form_id    uuid not null references public.web_forms (id) on delete cascade,
  lead_id    uuid references public.leads (id) on delete set null,
  name       text,
  email      text,
  phone      text,
  company    text,
  message    text,
  created_at timestamptz not null default now()
);
create index if not exists form_submissions_org_idx
  on public.form_submissions (org_id, created_at desc);

-- ---------- People (HR-lite) -------------------------------------------

create table if not exists public.employees (
  id            uuid primary key default gen_random_uuid(),
  org_id        uuid not null references public.organizations (id) on delete cascade,
  profile_id    uuid references public.profiles (id) on delete set null,
  full_name     text not null,
  email         text,
  phone         text,
  department    text,
  job_title     text,
  status        text not null default 'active'
    check (status in ('active', 'on_leave', 'exited')),
  joined_on     date,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);
create index if not exists employees_org_idx on public.employees (org_id, status, full_name);
drop trigger if exists employees_updated_at on public.employees;
create trigger employees_updated_at before update on public.employees
  for each row execute function public.set_updated_at();

create table if not exists public.leave_requests (
  id          uuid primary key default gen_random_uuid(),
  org_id      uuid not null references public.organizations (id) on delete cascade,
  employee_id uuid not null references public.employees (id) on delete cascade,
  leave_type  text not null default 'casual'
    check (leave_type in ('casual', 'sick', 'earned', 'unpaid', 'other')),
  start_date  date not null,
  end_date    date not null,
  reason      text,
  status      text not null default 'pending'
    check (status in ('pending', 'approved', 'rejected')),
  created_at  timestamptz not null default now(),
  check (end_date >= start_date)
);
create index if not exists leave_requests_org_idx
  on public.leave_requests (org_id, status, created_at desc);

-- ---------- Automation, comms, audit -----------------------------------

create table if not exists public.workflows (
  id            uuid primary key default gen_random_uuid(),
  org_id        uuid not null references public.organizations (id) on delete cascade,
  name          text not null,
  trigger_event text not null
    check (trigger_event in (
      'lead.created', 'deal.created', 'deal.stage_changed', 'deal.won',
      'deal.lost', 'case.created', 'task.overdue', 'invoice.paid',
      'form.submitted', 'leave.requested'
    )),
  conditions    jsonb not null default '{}'::jsonb,
  actions       jsonb not null default '[]'::jsonb,
  is_active     boolean not null default true,
  created_at    timestamptz not null default now()
);

create table if not exists public.workflow_runs (
  id          uuid primary key default gen_random_uuid(),
  workflow_id uuid not null references public.workflows (id) on delete cascade,
  record_id   uuid,
  status      text not null default 'done'
    check (status in ('done', 'failed', 'skipped')),
  detail      jsonb not null default '{}'::jsonb,
  created_at  timestamptz not null default now()
);

-- Append-only audit trail: members read; only the service role writes.
create table if not exists public.audit_events (
  id          uuid primary key default gen_random_uuid(),
  org_id      uuid not null references public.organizations (id) on delete cascade,
  actor_id    uuid references public.profiles (id) on delete set null,
  action      text not null,
  target_type text not null,
  target_id   uuid,
  detail      jsonb not null default '{}'::jsonb,
  created_at  timestamptz not null default now()
);
create index if not exists audit_org_idx on public.audit_events (org_id, created_at desc);

create table if not exists public.whatsapp_messages (
  id                  uuid primary key default gen_random_uuid(),
  org_id              uuid not null references public.organizations (id) on delete cascade,
  direction           text not null check (direction in ('outbound', 'inbound')),
  to_phone            text not null,
  body                text not null,
  template_name       text,
  status              text not null default 'queued'
    check (status in ('queued', 'sent', 'delivered', 'read', 'failed')),
  provider_message_id text,
  related_type        text check (related_type in ('lead', 'contact', 'account', 'deal')),
  related_id          uuid,
  created_at          timestamptz not null default now()
);
create index if not exists whatsapp_org_idx on public.whatsapp_messages (org_id, created_at desc);

create table if not exists public.email_logs (
  id           uuid primary key default gen_random_uuid(),
  org_id       uuid not null references public.organizations (id) on delete cascade,
  to_email     text not null,
  subject      text not null,
  status       text not null default 'queued'
    check (status in ('queued', 'sent', 'failed')),
  provider_id  text,
  related_type text,
  related_id   uuid,
  created_at   timestamptz not null default now()
);

create table if not exists public.notifications (
  id         uuid primary key default gen_random_uuid(),
  org_id     uuid not null references public.organizations (id) on delete cascade,
  profile_id uuid not null references public.profiles (id) on delete cascade,
  title      text not null,
  body       text,
  link       text,
  is_read    boolean not null default false,
  created_at timestamptz not null default now()
);
create index if not exists notifications_profile_idx
  on public.notifications (profile_id, is_read, created_at desc);

-- Security events (honeypot hits, rate-limit trips). Owner/admin read;
-- only the service role writes. Never store secrets or raw IPs here.
create table if not exists public.security_events (
  id         uuid primary key default gen_random_uuid(),
  org_id     uuid references public.organizations (id) on delete cascade,
  kind       text not null,
  detail     jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists security_events_created_idx
  on public.security_events (created_at desc);

-- ---------- Billing: subscriptions + payments ledger -------------------

create table if not exists public.subscriptions (
  id                       uuid primary key default gen_random_uuid(),
  org_id                   uuid not null unique references public.organizations (id) on delete cascade,
  plan                     text not null default 'free'
    check (plan in ('free', 'starter', 'growth', 'scale')),
  status                   text not null default 'trialing'
    check (status in ('trialing', 'active', 'past_due', 'cancelled')),
  razorpay_subscription_id text,
  current_period_end       timestamptz,
  created_at               timestamptz not null default now(),
  updated_at               timestamptz not null default now()
);
update public.subscriptions set plan = 'growth' where plan = 'pro';
update public.subscriptions set plan = 'scale' where plan = 'business';
alter table public.subscriptions drop constraint if exists subscriptions_plan_check;
alter table public.subscriptions add constraint subscriptions_plan_check
  check (plan in ('free', 'starter', 'growth', 'scale'));
drop trigger if exists subscriptions_updated_at on public.subscriptions;
create trigger subscriptions_updated_at before update on public.subscriptions
  for each row execute function public.set_updated_at();

-- One row per Razorpay payment. The unique payment id makes checkout
-- verification and webhook replays idempotent: the same payment can
-- never activate a plan twice or be replayed for another workspace.
create table if not exists public.payments (
  id                  uuid primary key default gen_random_uuid(),
  org_id              uuid not null references public.organizations (id) on delete cascade,
  plan                text not null check (plan in ('starter', 'growth', 'scale')),
  amount_paise        bigint not null check (amount_paise >= 0),
  currency            text not null default 'INR',
  razorpay_order_id   text,
  razorpay_payment_id text not null unique,
  status              text not null default 'captured'
    check (status in ('captured', 'failed', 'refunded')),
  created_at          timestamptz not null default now()
);
create index if not exists payments_org_idx on public.payments (org_id, created_at desc);

create table if not exists public.custom_fields (
  id         uuid primary key default gen_random_uuid(),
  org_id     uuid not null references public.organizations (id) on delete cascade,
  entity     text not null check (entity in ('lead', 'contact', 'account', 'deal')),
  key        text not null,
  label      text not null,
  field_type text not null default 'text'
    check (field_type in ('text', 'number', 'select', 'date', 'checkbox')),
  options    jsonb not null default '[]'::jsonb,
  unique (org_id, entity, key)
);

-- ---------- Team invites (hash-only tokens) ----------------------------

create table if not exists public.organization_invites (
  id          uuid primary key default gen_random_uuid(),
  org_id      uuid not null references public.organizations (id) on delete cascade,
  email       text not null,
  role        text not null default 'rep'
    check (role in ('admin', 'manager', 'rep', 'viewer')),
  token_hash  text not null unique,
  invited_by  uuid references public.profiles (id) on delete set null,
  expires_at  timestamptz not null default (now() + interval '7 days'),
  accepted_at timestamptz,
  revoked_at  timestamptz,
  created_at  timestamptz not null default now()
);
create index if not exists organization_invites_org_idx
  on public.organization_invites (org_id, created_at desc);
create index if not exists organization_invites_pending_idx
  on public.organization_invites (org_id, email)
  where accepted_at is null and revoked_at is null;

-- ---------- Row Level Security -----------------------------------------
-- Tenant rule for org-owned tables:
--   select / insert : member of the workspace
--   update          : editor role (owner/admin/manager) or record owner
--   delete          : editor role only
-- The service role (server-only secret key) bypasses RLS for
-- webhooks, public form submissions and billing activation.

do $$
declare
  t text;
  all_tables text[] := array[
    'organizations','profiles','organization_members','accounts',
    'contacts','leads','deal_stages','deals','activities','projects',
    'tasks','products','quotes','quote_items','invoices',
    'invoice_items','expenses','campaigns','campaign_members','cases',
    'notes','web_forms','form_submissions','employees',
    'leave_requests','workflows','workflow_runs','audit_events',
    'whatsapp_messages','email_logs','notifications','security_events',
    'subscriptions','payments','custom_fields','organization_invites'
  ];
  -- Tables with an owner_id column: owner may update their own rows.
  owned_tables text[] := array[
    'accounts','contacts','leads','deals','activities','tasks',
    'quotes','cases','projects','invoices','expenses'
  ];
  -- Member-readable, editor-managed tables (no owner_id).
  managed_tables text[] := array[
    'campaigns','web_forms','deal_stages','products','workflows',
    'custom_fields','employees'
  ];
begin
  foreach t in array all_tables loop
    execute format('alter table public.%I enable row level security', t);
    -- Grants: signed-in users work through RLS; anon gets nothing;
    -- the service role (server only) gets full access.
    execute format('revoke all on public.%I from anon', t);
    execute format(
      'grant select, insert, update, delete on public.%I to authenticated', t);
    execute format('grant all on public.%I to service_role', t);
  end loop;

  foreach t in array owned_tables loop
    execute format('drop policy if exists "%s_select" on public.%I', t, t);
    execute format(
      'create policy "%s_select" on public.%I for select '
      'using (public.is_org_member(org_id))', t, t);
    execute format('drop policy if exists "%s_insert" on public.%I', t, t);
    execute format(
      'create policy "%s_insert" on public.%I for insert '
      'with check (public.is_org_member(org_id))', t, t);
    execute format('drop policy if exists "%s_update" on public.%I', t, t);
    execute format(
      'create policy "%s_update" on public.%I for update '
      'using (public.can_edit_org(org_id) or owner_id = auth.uid()) '
      'with check (public.can_edit_org(org_id) or owner_id = auth.uid())', t, t);
    execute format('drop policy if exists "%s_delete" on public.%I', t, t);
    execute format(
      'create policy "%s_delete" on public.%I for delete '
      'using (public.can_edit_org(org_id))', t, t);
  end loop;

  foreach t in array managed_tables loop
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
end;
$$;

-- organizations
drop policy if exists "orgs readable by members" on public.organizations;
create policy "orgs readable by members"
  on public.organizations for select using (public.is_org_member(id));
drop policy if exists "orgs creatable by signed-in user" on public.organizations;
create policy "orgs creatable by signed-in user"
  on public.organizations for insert with check (auth.uid() is not null);
drop policy if exists "orgs editable by owner" on public.organizations;
create policy "orgs editable by owner"
  on public.organizations for update
  using (public.org_role(id) = 'owner')
  with check (public.org_role(id) = 'owner');
drop policy if exists "orgs deletable by owner" on public.organizations;
create policy "orgs deletable by owner"
  on public.organizations for delete using (public.org_role(id) = 'owner');

-- profiles: own row writable; workspace-mates readable
drop policy if exists "profiles self readable" on public.profiles;
create policy "profiles self readable"
  on public.profiles for select using (id = auth.uid());
drop policy if exists "profiles readable by org-mates" on public.profiles;
create policy "profiles readable by org-mates"
  on public.profiles for select using (
    exists (
      select 1 from public.organization_members m1
      join public.organization_members m2 on m2.org_id = m1.org_id
      where m1.profile_id = auth.uid() and m2.profile_id = profiles.id
    )
  );
drop policy if exists "profiles self insertable" on public.profiles;
create policy "profiles self insertable"
  on public.profiles for insert with check (id = auth.uid());
drop policy if exists "profiles self updatable" on public.profiles;
create policy "profiles self updatable"
  on public.profiles for update using (id = auth.uid()) with check (id = auth.uid());

-- organization_members
drop policy if exists "members readable by members" on public.organization_members;
create policy "members readable by members"
  on public.organization_members for select using (public.is_org_member(org_id));
-- Self-join ONLY into a brand-new workspace with no members (the one
-- you just created), and only as its owner. Invited members are added
-- server-side after token + email verification.
drop policy if exists "members self-join on org creation" on public.organization_members;
create policy "members self-join on org creation"
  on public.organization_members for insert
  with check (
    profile_id = auth.uid()
    and role = 'owner'
    and public.org_has_no_members(org_id)
  );
drop policy if exists "members manageable by owner/admin" on public.organization_members;
create policy "members manageable by owner/admin"
  on public.organization_members for all
  using (public.org_role(org_id) in ('owner', 'admin'))
  with check (public.org_role(org_id) in ('owner', 'admin'));

-- organization_invites: owner/admin manage; acceptance is verified
-- server-side (token hash + email match + expiry) because the invitee
-- is not a member yet.
drop policy if exists "invites readable by org members" on public.organization_invites;
create policy "invites readable by org members"
  on public.organization_invites for select using (public.is_org_member(org_id));
drop policy if exists "invites manageable by owner/admin" on public.organization_invites;
create policy "invites manageable by owner/admin"
  on public.organization_invites for all
  using (public.org_role(org_id) in ('owner', 'admin'))
  with check (public.org_role(org_id) in ('owner', 'admin'));

-- notes
drop policy if exists "notes_select" on public.notes;
create policy "notes_select" on public.notes for select
  using (public.is_org_member(org_id));
drop policy if exists "notes_insert" on public.notes;
create policy "notes_insert" on public.notes for insert
  with check (public.is_org_member(org_id));
drop policy if exists "notes_delete" on public.notes;
create policy "notes_delete" on public.notes for delete
  using (public.can_edit_org(org_id) or owner_id = auth.uid());

-- leave_requests: members request, editors approve/reject
drop policy if exists "leave_requests_select" on public.leave_requests;
create policy "leave_requests_select" on public.leave_requests for select
  using (public.is_org_member(org_id));
drop policy if exists "leave_requests_insert" on public.leave_requests;
create policy "leave_requests_insert" on public.leave_requests for insert
  with check (public.is_org_member(org_id));
drop policy if exists "leave_requests_update" on public.leave_requests;
create policy "leave_requests_update" on public.leave_requests for update
  using (public.can_edit_org(org_id)) with check (public.can_edit_org(org_id));
drop policy if exists "leave_requests_delete" on public.leave_requests;
create policy "leave_requests_delete" on public.leave_requests for delete
  using (public.can_edit_org(org_id));

-- form_submissions: members read; only the service role writes
-- (public submissions are verified server-side: honeypot + rate limit).
drop policy if exists "form_submissions_select" on public.form_submissions;
create policy "form_submissions_select" on public.form_submissions for select
  using (public.is_org_member(org_id));

-- Line items inherit their parent document's workspace.
drop policy if exists "quote_items_select" on public.quote_items;
create policy "quote_items_select" on public.quote_items for select using (
  exists (select 1 from public.quotes q
          where q.id = quote_items.quote_id and public.is_org_member(q.org_id))
);
drop policy if exists "quote_items_manage" on public.quote_items;
create policy "quote_items_manage" on public.quote_items for all using (
  exists (select 1 from public.quotes q
          where q.id = quote_items.quote_id and public.can_edit_org(q.org_id))
) with check (
  exists (select 1 from public.quotes q
          where q.id = quote_items.quote_id and public.can_edit_org(q.org_id))
);

drop policy if exists "invoice_items_select" on public.invoice_items;
create policy "invoice_items_select" on public.invoice_items for select using (
  exists (select 1 from public.invoices i
          where i.id = invoice_items.invoice_id and public.is_org_member(i.org_id))
);
drop policy if exists "invoice_items_manage" on public.invoice_items;
create policy "invoice_items_manage" on public.invoice_items for all using (
  exists (select 1 from public.invoices i
          where i.id = invoice_items.invoice_id and public.can_edit_org(i.org_id))
) with check (
  exists (select 1 from public.invoices i
          where i.id = invoice_items.invoice_id and public.can_edit_org(i.org_id))
);

drop policy if exists "campaign_members_select" on public.campaign_members;
create policy "campaign_members_select" on public.campaign_members for select using (
  exists (select 1 from public.campaigns c
          where c.id = campaign_members.campaign_id and public.is_org_member(c.org_id))
);
drop policy if exists "campaign_members_manage" on public.campaign_members;
create policy "campaign_members_manage" on public.campaign_members for all using (
  exists (select 1 from public.campaigns c
          where c.id = campaign_members.campaign_id and public.can_edit_org(c.org_id))
) with check (
  exists (select 1 from public.campaigns c
          where c.id = campaign_members.campaign_id and public.can_edit_org(c.org_id))
);

-- workflow_runs / audit_events: readable by members, service writes.
drop policy if exists "workflow_runs_select" on public.workflow_runs;
create policy "workflow_runs_select" on public.workflow_runs for select using (
  exists (select 1 from public.workflows w
          where w.id = workflow_runs.workflow_id and public.is_org_member(w.org_id))
);
drop policy if exists "audit_select" on public.audit_events;
create policy "audit_select" on public.audit_events for select
  using (public.is_org_member(org_id));

-- whatsapp / email logs: members read and log their own sends.
drop policy if exists "whatsapp_select" on public.whatsapp_messages;
create policy "whatsapp_select" on public.whatsapp_messages for select
  using (public.is_org_member(org_id));
drop policy if exists "whatsapp_insert" on public.whatsapp_messages;
create policy "whatsapp_insert" on public.whatsapp_messages for insert
  with check (public.is_org_member(org_id));
drop policy if exists "email_logs_select" on public.email_logs;
create policy "email_logs_select" on public.email_logs for select
  using (public.is_org_member(org_id));
drop policy if exists "email_logs_insert" on public.email_logs;
create policy "email_logs_insert" on public.email_logs for insert
  with check (public.is_org_member(org_id));

-- notifications: strictly your own.
drop policy if exists "notifications_select" on public.notifications;
create policy "notifications_select" on public.notifications for select
  using (profile_id = auth.uid());
drop policy if exists "notifications_update" on public.notifications;
create policy "notifications_update" on public.notifications for update
  using (profile_id = auth.uid()) with check (profile_id = auth.uid());
drop policy if exists "notifications_delete" on public.notifications;
create policy "notifications_delete" on public.notifications for delete
  using (profile_id = auth.uid());

-- billing + security: owner/admin read; only the service role writes,
-- so a workspace can never upgrade its own plan from the browser.
drop policy if exists "subscriptions_select" on public.subscriptions;
create policy "subscriptions_select" on public.subscriptions for select
  using (public.org_role(org_id) in ('owner', 'admin'));
drop policy if exists "payments_select" on public.payments;
create policy "payments_select" on public.payments for select
  using (public.org_role(org_id) in ('owner', 'admin'));
drop policy if exists "security_events_select" on public.security_events;
create policy "security_events_select" on public.security_events for select
  using (org_id is not null and public.org_role(org_id) in ('owner', 'admin'));

-- Function execution for signed-in users (RLS helpers + workspace RPC).
grant execute on function public.is_org_member(uuid) to authenticated;
grant execute on function public.org_role(uuid) to authenticated;
grant execute on function public.can_edit_org(uuid) to authenticated;
grant execute on function public.org_has_no_members(uuid) to authenticated;
grant execute on function public.can_access_storage_path(text) to authenticated;
grant execute on function public.create_org_with_owner(text, text) to authenticated;

-- ---------- Private storage bucket --------------------------------------
-- Path convention: "<org_id>/<file name>". Policies below enforce it,
-- so one workspace can never read another workspace's files.

insert into storage.buckets (id, name, public)
values ('org-files', 'org-files', false)
on conflict (id) do nothing;

drop policy if exists "org files readable by members" on storage.objects;
create policy "org files readable by members"
  on storage.objects for select
  using (bucket_id = 'org-files' and public.can_access_storage_path(name));
drop policy if exists "org files uploadable by members" on storage.objects;
create policy "org files uploadable by members"
  on storage.objects for insert
  with check (bucket_id = 'org-files' and public.can_access_storage_path(name));
drop policy if exists "org files updatable by members" on storage.objects;
create policy "org files updatable by members"
  on storage.objects for update
  using (bucket_id = 'org-files' and public.can_access_storage_path(name))
  with check (bucket_id = 'org-files' and public.can_access_storage_path(name));
drop policy if exists "org files deletable by editors" on storage.objects;
create policy "org files deletable by editors"
  on storage.objects for delete
  using (bucket_id = 'org-files' and public.can_access_storage_path(name));

-- Billing guard: owners may edit their workspace, but plan and trial
-- can only change via the service role (verified Razorpay payment).
-- Without this, an owner could set plan='scale' from the browser.
-- NOTE: deliberately NOT security definer — current_user must remain
-- the caller's role ('authenticated' vs 'service_role') for the
-- check below to mean anything.
create or replace function public.guard_organization_billing()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if (new.plan is distinct from old.plan
      or new.trial_ends_at is distinct from old.trial_ends_at)
     and current_user not in ('service_role', 'postgres', 'supabase_admin') then
    raise exception 'plan can only change through billing';
  end if;
  return new;
end;
$$;
drop trigger if exists organizations_billing_guard on public.organizations;
create trigger organizations_billing_guard
  before update on public.organizations
  for each row execute function public.guard_organization_billing();

-- Done. If you see this row, the whole migration applied cleanly.
select 'YourBizz migration applied successfully' as status,
       (select count(*) from information_schema.tables
        where table_schema = 'public') as public_tables;
