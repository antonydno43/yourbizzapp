-- =====================================================================
-- YourBizz migration 4 — growth batches 1-3 (additive, idempotent)
--
-- Batch 1 (activation): custom field VALUES on CRM records, saved views.
-- Batch 2 (money): invoice payment links + reminders, recurring
--   subscription bookkeeping.
-- Batch 3 (retention): WhatsApp templates, email sequences with
--   unsubscribe suppression.
-- No existing table, column or policy is modified or dropped; new
-- tables follow the same RLS pattern as the core migration
-- (member-readable, editor-managed, anon revoked).
-- =====================================================================

-- ---------- Batch 1: custom field values + saved views ---------------
alter table public.leads    add column if not exists custom_values jsonb not null default '{}'::jsonb;
alter table public.contacts add column if not exists custom_values jsonb not null default '{}'::jsonb;
alter table public.accounts add column if not exists custom_values jsonb not null default '{}'::jsonb;
alter table public.deals    add column if not exists custom_values jsonb not null default '{}'::jsonb;

create table if not exists public.saved_views (
  id         uuid primary key default gen_random_uuid(),
  org_id     uuid not null references public.organizations (id) on delete cascade,
  profile_id uuid not null references public.profiles (id) on delete cascade,
  entity     text not null check (entity in ('leads', 'contacts', 'accounts', 'deals')),
  name       text not null check (char_length(name) between 1 and 60),
  query      text not null default '',
  created_at timestamptz not null default now()
);
create index if not exists saved_views_org_idx on public.saved_views (org_id, entity);

-- ---------- Batch 2: payment links, reminders, recurring -------------
alter table public.invoices
  add column if not exists payment_link_id  text,
  add column if not exists payment_link_url text,
  add column if not exists reminder_sent_at timestamptz;

alter table public.subscriptions
  add column if not exists razorpay_plan_id     text,
  add column if not exists cancel_at_period_end boolean not null default false;

-- ---------- Batch 3: WhatsApp templates ------------------------------
create table if not exists public.whatsapp_templates (
  id         uuid primary key default gen_random_uuid(),
  org_id     uuid not null references public.organizations (id) on delete cascade,
  name       text not null check (name ~ '^[a-z0-9_]{1,64}$'),
  language   text not null default 'en_US',
  category   text not null default 'utility'
    check (category in ('utility', 'marketing', 'authentication')),
  body       text not null,
  status     text not null default 'draft'
    check (status in ('draft', 'approved', 'rejected')),
  created_at timestamptz not null default now(),
  unique (org_id, name, language)
);
create index if not exists whatsapp_templates_org_idx
  on public.whatsapp_templates (org_id, created_at desc);

-- ---------- Batch 3: email suppression + sequences -------------------
create table if not exists public.email_suppressions (
  id         uuid primary key default gen_random_uuid(),
  org_id     uuid not null references public.organizations (id) on delete cascade,
  email      text not null,
  reason     text not null default 'unsubscribed'
    check (reason in ('unsubscribed', 'bounced', 'complained', 'manual')),
  created_at timestamptz not null default now(),
  unique (org_id, email)
);

create table if not exists public.sequences (
  id         uuid primary key default gen_random_uuid(),
  org_id     uuid not null references public.organizations (id) on delete cascade,
  name       text not null check (char_length(name) between 1 and 120),
  status     text not null default 'active'
    check (status in ('active', 'paused')),
  created_at timestamptz not null default now()
);
create index if not exists sequences_org_idx on public.sequences (org_id, created_at desc);

create table if not exists public.sequence_steps (
  id          uuid primary key default gen_random_uuid(),
  sequence_id uuid not null references public.sequences (id) on delete cascade,
  position    integer not null check (position >= 0),
  delay_days  integer not null default 0 check (delay_days between 0 and 365),
  subject     text not null,
  body        text not null,
  unique (sequence_id, position)
);

create table if not exists public.sequence_enrollments (
  id           uuid primary key default gen_random_uuid(),
  org_id       uuid not null references public.organizations (id) on delete cascade,
  sequence_id  uuid not null references public.sequences (id) on delete cascade,
  lead_id      uuid references public.leads (id) on delete set null,
  contact_id   uuid references public.contacts (id) on delete set null,
  email        text not null,
  name         text,
  current_step integer not null default 0 check (current_step >= 0),
  next_send_at timestamptz not null default now(),
  status       text not null default 'active'
    check (status in ('active', 'completed', 'unsubscribed', 'paused')),
  created_at   timestamptz not null default now(),
  unique (sequence_id, email)
);
create index if not exists sequence_enrollments_due_idx
  on public.sequence_enrollments (status, next_send_at);

-- ---------- RLS: same pattern as core (member read, editor manage) ---
do $$
declare
  t text;
  new_tables text[] := array[
    'saved_views','whatsapp_templates','email_suppressions',
    'sequences','sequence_enrollments'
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

-- sequence_steps has no org_id; scope through its parent sequence.
alter table public.sequence_steps enable row level security;
revoke all on public.sequence_steps from anon;
grant select, insert, update, delete on public.sequence_steps to authenticated;
grant all on public.sequence_steps to service_role;

drop policy if exists "sequence_steps_select" on public.sequence_steps;
create policy "sequence_steps_select" on public.sequence_steps for select
  using (exists (
    select 1 from public.sequences s
    where s.id = sequence_steps.sequence_id and public.is_org_member(s.org_id)
  ));
drop policy if exists "sequence_steps_insert" on public.sequence_steps;
create policy "sequence_steps_insert" on public.sequence_steps for insert
  with check (exists (
    select 1 from public.sequences s
    where s.id = sequence_steps.sequence_id and public.can_edit_org(s.org_id)
  ));
drop policy if exists "sequence_steps_update" on public.sequence_steps;
create policy "sequence_steps_update" on public.sequence_steps for update
  using (exists (
    select 1 from public.sequences s
    where s.id = sequence_steps.sequence_id and public.can_edit_org(s.org_id)
  ))
  with check (exists (
    select 1 from public.sequences s
    where s.id = sequence_steps.sequence_id and public.can_edit_org(s.org_id)
  ));
drop policy if exists "sequence_steps_delete" on public.sequence_steps;
create policy "sequence_steps_delete" on public.sequence_steps for delete
  using (exists (
    select 1 from public.sequences s
    where s.id = sequence_steps.sequence_id and public.can_edit_org(s.org_id)
  ));

select 'YourBizz growth batches migration applied successfully' as status;
