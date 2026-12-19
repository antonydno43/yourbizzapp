-- Phase 5: Custom App builder (spec §10 + §18.10).
-- Builds ON the existing custom modules/records (20261216170000):
-- no new record store, no duplicate schema engine. Additive only.
--
-- custom_modules gains a draft/publish lifecycle:
--   status        draft | published | archived. Existing modules are
--                 'published' (unchanged behaviour); Studio/AI-built
--                 modules start 'draft' and are never auto-published.
--   app_key       groups the entities of one custom app.
--   draft_fields  unpublished field schema (live `fields` untouched
--                 until an explicit Publish).
--   draft_config / config
--                 unpublished / published app config per entity:
--                 {relationships, views, form, dashboard,
--                  permissions, workflows}. Permissions are enforced
--                 in the app layer on top of the existing RLS
--                 (member read / editor write), which is unchanged.
--   version       published schema version, bumped on each publish.
-- custom_records gains an isolated test environment:
--   environment   live | test. Sample records are test + is_sample,
--                 excluded from live lists/search/analytics and never
--                 fire workflows/events.
--   related_record_id  lookup relationship to another custom record.
-- workflows trigger check widens for custom_record.created/updated
-- (existing Automation engine; no duplicate workflow system).

alter table public.custom_modules
  add column if not exists status text not null default 'published',
  add column if not exists app_key text,
  add column if not exists draft_fields jsonb,
  add column if not exists draft_config jsonb not null default '{}'::jsonb,
  add column if not exists config jsonb not null default '{}'::jsonb,
  add column if not exists version integer not null default 1,
  add column if not exists published_at timestamptz;

alter table public.custom_modules
  drop constraint if exists custom_modules_status_check;
alter table public.custom_modules
  add constraint custom_modules_status_check
  check (status in ('draft', 'published', 'archived'));

alter table public.custom_records
  add column if not exists environment text not null default 'live',
  add column if not exists is_sample boolean not null default false,
  add column if not exists related_record_id uuid
    references public.custom_records (id) on delete set null;

alter table public.custom_records
  drop constraint if exists custom_records_environment_check;
alter table public.custom_records
  add constraint custom_records_environment_check
  check (environment in ('live', 'test'));
-- A sample can never be a live record.
alter table public.custom_records
  drop constraint if exists custom_records_sample_is_test_check;
alter table public.custom_records
  add constraint custom_records_sample_is_test_check
  check (not is_sample or environment = 'test');

create index if not exists custom_modules_org_app_idx
  on public.custom_modules (org_id, app_key, status);
create index if not exists custom_records_module_env_idx
  on public.custom_records (org_id, module_id, environment, created_at desc);
create index if not exists custom_records_related_idx
  on public.custom_records (org_id, related_record_id);

-- Automation triggers for custom records (widening only).
alter table public.workflows
  drop constraint if exists workflows_trigger_event_check;
alter table public.workflows
  add constraint workflows_trigger_event_check
  check (trigger_event in (
    'lead.created', 'deal.created', 'deal.stage_changed', 'deal.won',
    'deal.lost', 'case.created', 'task.overdue', 'invoice.paid',
    'form.submitted', 'leave.requested',
    'custom_record.created', 'custom_record.updated'
  ));

-- Table-level grants alongside the existing RLS policies (re-asserted;
-- policies from 20261216170000 are unchanged and stay in force).
revoke all on public.custom_modules from anon;
grant select, insert, update, delete on public.custom_modules to authenticated;
grant all on public.custom_modules to service_role;
revoke all on public.custom_records from anon;
grant select, insert, update, delete on public.custom_records to authenticated;
grant all on public.custom_records to service_role;

notify pgrst, 'reload schema';

select 'YourBizz custom-apps migration applied successfully' as status;
