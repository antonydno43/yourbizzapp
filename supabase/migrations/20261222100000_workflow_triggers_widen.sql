-- YourBizz — workflow trigger widening + consumer idempotency
-- (2026-12-22, error-hunt P0 #18/#22). Additive only; safe to re-run.
--
-- Why: the Automation UI offers every WORKFLOW_TRIGGERS entry
-- (src/lib/integration/events-core.ts) plus booking.created /
-- subscriber.subscribed, but the workflows.trigger_event check was
-- last widened in 20261219170000_custom_apps.sql and still rejects
-- pos.order_created, pos.order_settled, inventory.low_stock,
-- invoice.payment_recorded, case.assigned, case.status_changed and
-- campaign.sent — those workflows could never even be created.
-- This widens the check to the full offered set while keeping every
-- previously-allowed value (task.overdue / leave.requested rows that
-- already exist stay valid). No RLS or grant changes: policies from
-- the core migration are untouched.
--
-- Idempotency: workflow_runs gains a nullable event_id (the
-- domain_events id that caused the run; no FK so this migration is
-- safe even if 20261219160000 was skipped) with a partial unique
-- index on (event_id, workflow_id), so an outbox re-delivery cannot
-- re-send/re-create: the consumer claims the run row first and a
-- unique-violation means "already handled". Status gains
-- 'processing' for that claim row. Delayed runs gain 'processing'
-- + claimed_at so cron can atomically claim a due run and reclaim
-- one stranded by a crashed run.

alter table public.workflows
  drop constraint if exists workflows_trigger_event_check;
alter table public.workflows
  add constraint workflows_trigger_event_check
  check (trigger_event in (
    'lead.created', 'deal.created', 'deal.stage_changed', 'deal.won',
    'deal.lost', 'case.created', 'task.overdue', 'invoice.paid',
    'form.submitted', 'leave.requested',
    'custom_record.created', 'custom_record.updated',
    'pos.order_created', 'pos.order_settled', 'inventory.low_stock',
    'invoice.payment_recorded', 'case.assigned', 'case.status_changed',
    'campaign.sent', 'booking.created', 'subscriber.subscribed'
  ));

alter table public.workflow_runs
  add column if not exists event_id uuid;

alter table public.workflow_runs
  drop constraint if exists workflow_runs_status_check;
alter table public.workflow_runs
  add constraint workflow_runs_status_check
  check (status in ('done', 'failed', 'skipped', 'processing'));

create unique index if not exists workflow_runs_event_workflow_uidx
  on public.workflow_runs (event_id, workflow_id)
  where event_id is not null;

alter table public.workflow_delayed_runs
  add column if not exists claimed_at timestamptz;

alter table public.workflow_delayed_runs
  drop constraint if exists workflow_delayed_runs_status_check;
alter table public.workflow_delayed_runs
  add constraint workflow_delayed_runs_status_check
  check (status in ('pending', 'done', 'failed', 'processing'));

notify pgrst, 'reload schema';

select 'YourBizz workflow-triggers migration applied successfully' as status;
