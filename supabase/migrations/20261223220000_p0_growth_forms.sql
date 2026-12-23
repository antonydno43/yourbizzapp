-- P0-B growth/forms/platform honesty (master audit §2 items 7, 8, 12).
-- Additive only; no existing migration is modified. Idempotent and
-- safe to re-run. Code degrades gracefully before this is applied
-- (webhook status writes that need the widened checks are best-effort,
-- campaign send falls back to inserting members without provider_id,
-- form uploads still store the file + path in the answer text).
--
-- 1. whatsapp_opt_in defaults FALSE for new leads/contacts. Consent
--    must be recorded, never presumed (was: default true in
--    20261215190000). Existing rows are NOT rewritten — flipping
--    recorded opt-ins wholesale would destroy real consent evidence;
--    STOP opt-out and the consent gates handle them from here.
-- 2. campaign_members.provider_id: the Resend email id, so the Resend
--    webhook can match open/click/bounce/complaint events to the
--    exact member row (previously nothing could ever write those
--    statuses and the report read 0% forever).
-- 3. Status checks widened for real engagement states:
--    campaign_members + delivered/complained,
--    email_logs + delivered/opened/clicked/bounced/complained.
-- 4. record_files.related_type + 'form_submission' so a public-form
--    file upload is a real attachment row, not only answer text.
-- 5. scheduled_messages.blocked_reason: when the cron consent gate
--    refuses a scheduled message it records why instead of silently
--    retrying forever or sending without consent.

-- 1) WhatsApp opt-in: default false (new records only).
do $$
begin
  alter table public.leads
    alter column whatsapp_opt_in set default false;
exception when undefined_column then
  null; -- pre-20261215190000 database; nothing to change
end $$;
do $$
begin
  alter table public.contacts
    alter column whatsapp_opt_in set default false;
exception when undefined_column then
  null;
end $$;

-- 2) Campaign member ↔ Resend email id.
alter table public.campaign_members
  add column if not exists provider_id text;
create index if not exists campaign_members_provider_idx
  on public.campaign_members (provider_id)
  where provider_id is not null;
create index if not exists email_logs_provider_idx
  on public.email_logs (provider_id)
  where provider_id is not null;

-- 3) Widen status checks for webhook-written engagement states.
do $$
begin
  alter table public.campaign_members
    drop constraint if exists campaign_members_status_check;
  alter table public.campaign_members
    add constraint campaign_members_status_check check (status in
      ('sent', 'delivered', 'opened', 'clicked', 'responded',
       'bounced', 'complained'));
exception when others then
  null; -- never block the migration on constraint naming differences
end $$;
do $$
begin
  alter table public.email_logs
    drop constraint if exists email_logs_status_check;
  alter table public.email_logs
    add constraint email_logs_status_check check (status in
      ('queued', 'sent', 'failed', 'delivered', 'opened', 'clicked',
       'bounced', 'complained'));
exception when others then
  null;
end $$;

-- 4) Form-submission attachments in record_files.
do $$
begin
  alter table public.record_files
    drop constraint if exists record_files_related_type_check;
  alter table public.record_files
    add constraint record_files_related_type_check check (related_type in
      ('lead', 'contact', 'account', 'deal', 'invoice', 'case',
       'project', 'employee', 'form_submission'));
exception when others then
  null;
end $$;

-- 5) Scheduled-message consent blocks are recorded, not silent.
alter table public.scheduled_messages
  add column if not exists blocked_reason text;

-- Grants: no new tables; re-assert service_role access on the tables
-- the webhook/cron write paths touch (RLS policies unchanged).
grant select, insert, update on public.campaign_members to service_role;
grant select, insert, update on public.email_logs to service_role;
grant select, insert, update on public.email_suppressions to service_role;
grant select, insert, update on public.whatsapp_messages to service_role;
grant select, update on public.scheduled_messages to service_role;
grant select, insert on public.record_files to service_role;

notify pgrst, 'reload schema';

select 'YourBizz P0 growth/forms migration applied successfully' as status;
