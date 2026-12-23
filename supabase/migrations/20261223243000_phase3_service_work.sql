-- Phase 3-B service/work completeness (docs/audit/service-work.md):
-- Desk email-to-ticket threading + business-hours SLA, Projects
-- deal link / members / comments, People manager+self-service link,
-- Calendar duration/assignee/recurrence, Approvals one-engine
-- source links, Wiki hierarchy/tags/versions. Additive only; no
-- existing migration is modified. Idempotent, safe to re-run.
-- Code degrades gracefully before this is applied.

-- ---------- Desk: business-hours SLA + inbound threading ----------
alter table public.sla_policies
  add column if not exists business_hours_only boolean not null default false,
  add column if not exists work_start_hour integer not null default 9
    check (work_start_hour between 0 and 23),
  add column if not exists work_end_hour integer not null default 18
    check (work_end_hour between 1 and 24),
  -- JS weekday numbers, comma-separated (0=Sun .. 6=Sat); Mon-Sat default.
  add column if not exists work_days text not null default '1,2,3,4,5,6';

-- Provider message id of the inbound email that created/threaded the
-- ticket, so provider retries never create duplicate tickets.
alter table public.cases
  add column if not exists external_message_id text;
create unique index if not exists cases_org_external_message_uidx
  on public.cases (org_id, external_message_id)
  where external_message_id is not null;

-- ---------- Projects: CRM deal link, members, comments ----------
alter table public.projects
  add column if not exists deal_id uuid
    references public.deals (id) on delete set null;
create index if not exists projects_org_deal_idx
  on public.projects (org_id, deal_id) where deal_id is not null;

create table if not exists public.project_members (
  id         uuid primary key default gen_random_uuid(),
  org_id     uuid not null references public.organizations (id) on delete cascade,
  project_id uuid not null references public.projects (id) on delete cascade,
  profile_id uuid not null references public.profiles (id) on delete cascade,
  role       text not null default 'member'
    check (role in ('lead', 'member')),
  created_at timestamptz not null default now(),
  unique (project_id, profile_id)
);
create index if not exists project_members_org_idx
  on public.project_members (org_id, project_id);

create table if not exists public.project_comments (
  id          uuid primary key default gen_random_uuid(),
  org_id      uuid not null references public.organizations (id) on delete cascade,
  project_id  uuid not null references public.projects (id) on delete cascade,
  author_id   uuid references public.profiles (id) on delete set null,
  author_name text,
  body        text not null check (char_length(body) between 1 and 5000),
  created_at  timestamptz not null default now()
);
create index if not exists project_comments_project_idx
  on public.project_comments (org_id, project_id, created_at);

-- ---------- Calendar: duration, assignee, recurrence ----------
-- ends_at/contact_id/account_id/lead_id already exist (page-flows +
-- Phase 2). duration_minutes is the UI-facing length; ends_at stays
-- the stored end instant. Recurring series share recurrence_parent_id.
alter table public.appointments
  add column if not exists duration_minutes integer
    check (duration_minutes is null or duration_minutes between 5 and 1440),
  add column if not exists assignee_id uuid
    references public.profiles (id) on delete set null,
  add column if not exists recurrence text
    check (recurrence is null or recurrence in ('daily', 'weekly', 'monthly')),
  add column if not exists recurrence_parent_id uuid
    references public.appointments (id) on delete cascade;
create index if not exists appointments_org_assignee_idx
  on public.appointments (org_id, assignee_id, starts_at)
  where assignee_id is not null;

-- ---------- Approvals: one-engine source links ----------
-- Leave / expense-claim / timesheet / change-request decisions are
-- mirrored into the one approvals queue with a typed source link;
-- deciding the approval applies the source record (and deciding at
-- the source closes the mirror). approver_id = assigned decider
-- (null = any manager), decision_note = why.
alter table public.approvals
  add column if not exists source_type text
    check (source_type is null or source_type in
      ('leave_request', 'expense_claim', 'time_entry', 'change_request')),
  add column if not exists source_id uuid,
  add column if not exists approver_id uuid
    references public.profiles (id) on delete set null,
  add column if not exists decision_note text;
create unique index if not exists approvals_pending_source_uidx
  on public.approvals (org_id, source_type, source_id)
  where status = 'pending' and source_id is not null;
create index if not exists approvals_org_approver_idx
  on public.approvals (org_id, approver_id, status)
  where approver_id is not null;

-- Widen kind for the mirrored sources (same pattern as page-flows).
do $$
declare c record;
begin
  for c in
    select conname from pg_constraint
    where conrelid = 'public.approvals'::regclass and contype = 'c'
      and pg_get_constraintdef(oid) ilike '%kind%'
      and pg_get_constraintdef(oid) ilike '%discount%'
  loop
    execute format('alter table public.approvals drop constraint %I', c.conname);
  end loop;
end $$;
do $$
begin
  alter table public.approvals add constraint approvals_kind_check
    check (kind in ('discount', 'expense', 'leave', 'reservation', 'other',
                    'expense_claim', 'timesheet', 'change_request'));
exception when duplicate_object then null;
end $$;

-- ---------- Wiki: hierarchy, tags, author, versions ----------
alter table public.wiki_pages
  add column if not exists parent_id uuid
    references public.wiki_pages (id) on delete set null,
  add column if not exists tags text,
  add column if not exists author_id uuid
    references public.profiles (id) on delete set null,
  add column if not exists author_name text,
  add column if not exists updated_at timestamptz;
create index if not exists wiki_pages_org_parent_idx
  on public.wiki_pages (org_id, parent_id);

create table if not exists public.wiki_page_versions (
  id         uuid primary key default gen_random_uuid(),
  org_id     uuid not null references public.organizations (id) on delete cascade,
  page_id    uuid not null references public.wiki_pages (id) on delete cascade,
  title      text not null,
  body       text,
  edited_by  uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now()
);
create index if not exists wiki_page_versions_page_idx
  on public.wiki_page_versions (org_id, page_id, created_at desc);

-- Wiki attachments reuse the one record_files store.
do $$
begin
  alter table public.record_files
    drop constraint if exists record_files_related_type_check;
  alter table public.record_files
    add constraint record_files_related_type_check check (related_type in
      ('lead', 'contact', 'account', 'deal', 'invoice', 'case',
       'project', 'employee', 'form_submission', 'wiki_page'));
exception when others then null;
end $$;

-- ---------- RLS + grants for new tables ----------
do $$
declare t text;
begin
  foreach t in array array['project_members', 'project_comments',
                           'wiki_page_versions'] loop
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

-- Re-assert service_role on tables the inbound/cron paths write.
grant select, insert, update on public.cases to service_role;
grant select, insert on public.case_messages to service_role;
grant select, insert, update on public.approvals to service_role;

notify pgrst, 'reload schema';
