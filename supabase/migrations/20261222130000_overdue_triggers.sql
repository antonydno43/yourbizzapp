-- YourBizz — schedule workflow triggers (2026-12-22, Phase 4).
-- Additive only; safe to re-run. The daily cron now produces
-- task.overdue / invoice.overdue (once per record per IST day) and
-- leave.requested (once per request) domain events. task.overdue and
-- leave.requested were already allowed by 20261222110000; this widens
-- the workflows trigger check by invoice.overdue so a workflow can
-- fire on it. No table, RLS or grant changes.

alter table public.workflows
  drop constraint if exists workflows_trigger_event_check;
alter table public.workflows
  add constraint workflows_trigger_event_check
  check (trigger_event in (
    'lead.created', 'deal.created', 'deal.stage_changed', 'deal.won',
    'deal.lost', 'case.created', 'task.overdue', 'invoice.paid',
    'invoice.overdue',
    'form.submitted', 'leave.requested',
    'custom_record.created', 'custom_record.updated',
    'custom_record.deleted',
    'pos.order_created', 'pos.order_settled', 'inventory.low_stock',
    'invoice.payment_recorded', 'case.assigned', 'case.status_changed',
    'campaign.sent', 'booking.created', 'subscriber.subscribed'
  ));

notify pgrst, 'reload schema';
