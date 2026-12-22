-- YourBizz — workflow_runs 'waiting' status for approval pauses
-- (2026-12-22, Phase 3). Additive only; safe to re-run.
alter table public.workflow_runs
  drop constraint if exists workflow_runs_status_check;
alter table public.workflow_runs
  add constraint workflow_runs_status_check
  check (status in ('done', 'failed', 'skipped', 'processing', 'waiting'));
notify pgrst, 'reload schema';
