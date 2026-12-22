-- YourBizz — custom_record.deleted workflow trigger (2026-12-22,
-- Phase 2 Power Apps). Additive only; safe to re-run. Widens the
-- workflows trigger check (20261222100000 set) by one value so a
-- workflow can fire when a custom-app record is deleted. No RLS or
-- grant changes.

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
    'invoice.payment_recorded', 'case.assigned', 'case.status_changed',
    'campaign.sent', 'booking.created', 'subscriber.subscribed'
  ));

notify pgrst, 'reload schema';
