-- Phase 3-C growth + Phase 4 integration
-- (docs/audit/growth-automation.md + platform-integration.md):
-- campaign audience incl. subscribers + chunked send queue/resume,
-- WhatsApp unknown-sender lead source, automation schedule
-- triggers, import error files, idempotent audit.
-- Additive only; no existing migration is modified. Idempotent,
-- safe to re-run. Code degrades gracefully before this is applied.

-- ---------- Recorded email opt-in (subscribers) ----------
-- Set only by the Forms subscriber target and newsletter double
-- opt-in; default false = never presumed.
alter table public.contacts
  add column if not exists email_opt_in boolean not null default false,
  add column if not exists email_opt_in_at timestamptz,
  add column if not exists email_opt_in_source text;
create index if not exists contacts_org_email_opt_in_idx
  on public.contacts (org_id) where email_opt_in;

-- ---------- Campaign chunked send queue ----------
alter table public.campaigns
  add column if not exists send_state text not null default 'draft'
    check (send_state in ('draft', 'sending', 'sent')),
  add column if not exists send_total integer not null default 0;
alter table public.campaign_members
  add column if not exists claimed_at timestamptz;
alter table public.campaign_members
  drop constraint if exists campaign_members_status_check;
alter table public.campaign_members
  add constraint campaign_members_status_check
  check (status in ('queued', 'sending', 'sent', 'opened', 'clicked',
                    'responded', 'bounced'));
create index if not exists campaign_members_queue_idx
  on public.campaign_members (campaign_id, status, created_at);

-- ---------- WhatsApp unknown-sender lead capture ----------
alter table public.leads
  drop constraint if exists leads_source_check;
alter table public.leads
  add constraint leads_source_check
  check (source in ('website', 'referral', 'social', 'advertisement',
                    'event', 'cold_call', 'whatsapp', 'other'));

-- ---------- Automation schedule triggers ----------
-- Widen to the full offered WORKFLOW_TRIGGERS set (incl. values the
-- 20261222100000 widening missed) + schedule.daily/weekly.
alter table public.workflows
  drop constraint if exists workflows_trigger_event_check;
alter table public.workflows
  add constraint workflows_trigger_event_check
  check (trigger_event in (
    'lead.created', 'deal.created', 'deal.stage_changed', 'deal.won',
    'deal.lost', 'case.created', 'task.overdue', 'invoice.paid',
    'form.submitted', 'leave.requested',
    'custom_record.created', 'custom_record.updated',
    'custom_record.deleted',
    'pos.order_created', 'pos.order_settled', 'inventory.low_stock',
    'invoice.payment_recorded', 'invoice.overdue',
    'case.assigned', 'case.status_changed',
    'campaign.sent', 'booking.created', 'subscriber.subscribed',
    'schedule.daily', 'schedule.weekly'
  ));

-- ---------- Import jobs + downloadable error files ----------
create table if not exists public.import_jobs (
  id             uuid primary key default gen_random_uuid(),
  org_id         uuid not null references public.organizations (id)
                   on delete cascade,
  entity         text not null
                   check (entity in ('leads', 'contacts', 'accounts', 'products')),
  inserted_count integer not null default 0,
  skipped_count  integer not null default 0,
  error_csv      text,
  created_by     uuid references public.profiles (id) on delete set null,
  created_at     timestamptz not null default now()
);
create index if not exists import_jobs_org_idx
  on public.import_jobs (org_id, created_at desc);

-- ---------- Idempotent audit ----------
alter table public.audit_events
  add column if not exists idempotency_key text;
create unique index if not exists audit_events_org_idem_uidx
  on public.audit_events (org_id, idempotency_key)
  where idempotency_key is not null;

-- ---------- RLS + grants for the new table ----------
alter table public.import_jobs enable row level security;
grant select, insert, update, delete on public.import_jobs to authenticated;
grant all on public.import_jobs to service_role;
drop policy if exists "import_jobs_select" on public.import_jobs;
create policy "import_jobs_select" on public.import_jobs
  for select using (public.is_org_member(org_id));
drop policy if exists "import_jobs_insert" on public.import_jobs;
create policy "import_jobs_insert" on public.import_jobs
  for insert with check (public.can_edit_org(org_id));
drop policy if exists "import_jobs_update" on public.import_jobs;
create policy "import_jobs_update" on public.import_jobs
  for update using (public.can_edit_org(org_id))
  with check (public.can_edit_org(org_id));
drop policy if exists "import_jobs_delete" on public.import_jobs;
create policy "import_jobs_delete" on public.import_jobs
  for delete using (public.can_edit_org(org_id));

notify pgrst, 'reload schema';
