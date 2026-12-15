-- =====================================================================
-- YourBizz migration 8 — batches A-D, 20 improvements (additive,
-- idempotent). Quote acceptance, form success options, WhatsApp
-- opt-in, ticket satisfaction, leave quota, project rate, custom
-- domain, login events. Existing migrations untouched.
-- =====================================================================

-- Batch B: quote acceptance link + expiry already via valid_until
alter table public.quotes
  add column if not exists accept_token_hash text,
  add column if not exists accepted_at timestamptz,
  add column if not exists customer_name text,
  add column if not exists customer_email text,
  add column if not exists total_paise bigint not null default 0;

create unique index if not exists quotes_accept_token_idx
  on public.quotes (accept_token_hash) where accept_token_hash is not null;

-- Batch B: leave balance + project budget rate
alter table public.employees
  add column if not exists leave_quota_days integer not null default 18
    check (leave_quota_days between 0 and 365);

alter table public.projects
  add column if not exists hourly_rate_paise bigint not null default 0
    check (hourly_rate_paise >= 0);

-- Batch C: form success options + multi-step, WhatsApp opt-in,
-- ticket satisfaction
alter table public.web_forms
  add column if not exists success_message text,
  add column if not exists redirect_url text,
  add column if not exists multi_step boolean not null default false;

alter table public.contacts
  add column if not exists whatsapp_opt_in boolean not null default true;

alter table public.leads
  add column if not exists whatsapp_opt_in boolean not null default true;

alter table public.cases
  add column if not exists satisfaction_score integer
    check (satisfaction_score between 1 and 5),
  add column if not exists customer_email text;

-- Batch D: custom domain + login history
alter table public.organizations
  add column if not exists custom_domain text;

create table if not exists public.login_events (
  id         uuid primary key default gen_random_uuid(),
  org_id     uuid references public.organizations (id) on delete cascade,
  profile_id uuid references public.profiles (id) on delete cascade,
  email      text,
  created_at timestamptz not null default now()
);
create index if not exists login_events_org_idx
  on public.login_events (org_id, created_at desc);

do $$
begin
  execute 'alter table public.login_events enable row level security';
  execute 'revoke all on public.login_events from anon';
  execute 'grant select, insert, update, delete on public.login_events to authenticated';
  execute 'grant all on public.login_events to service_role';
  execute 'drop policy if exists "login_events_select" on public.login_events';
  execute 'create policy "login_events_select" on public.login_events for select using (public.is_org_member(org_id))';
  execute 'drop policy if exists "login_events_insert" on public.login_events';
  execute 'create policy "login_events_insert" on public.login_events for insert with check (profile_id = auth.uid())';
  execute 'drop policy if exists "login_events_delete" on public.login_events';
  execute 'create policy "login_events_delete" on public.login_events for delete using (public.can_edit_org(org_id))';
end $$;

select 'YourBizz batches A-D migration applied successfully' as status;
