-- YourBizz Phase 4: cross-app integration foundation (spec §11-12,
-- §18.11-13). Additive + idempotent. Existing migrations untouched;
-- no data moved or deleted. Code degrades gracefully before this is
-- applied (events become best-effort inline, tool approvals refuse
-- with a clear "run the migration" message instead of writing).
--
-- Model:
--   domain_events       immutable record of something that happened
--                       (event id, workspace, correlation/causation,
--                       schema version, minimal payload, idempotency).
--   event_outbox        one row per (event, consumer): pending ->
--                       processing -> done | failed (retry w/ backoff)
--                       -> dead (dead-letter after max_attempts).
--   event_consumer_runs append-only run log per delivery attempt.
--   tool_runs           approval-bound Urbis/tool proposals: the exact
--                       payload + hash previewed by the user is what
--                       executes, once, before expiry, in that workspace.
--   form_submissions    mapped_target/record/action provenance for the
--                       non-Lead form mappings (contact/ticket/
--                       subscriber/booking).
--
-- RLS: workspace members read; editors insert domain events / tool
-- runs; outbox + run logs are written by the service role (cron /
-- inline processor) and are read-only for members. Table-level
-- GRANTs alongside RLS (the Dec-18 42501 lesson).

create table if not exists public.domain_events (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  event_type text not null check (char_length(event_type) between 3 and 80),
  schema_version integer not null default 1 check (schema_version >= 1),
  aggregate_type text check (aggregate_type is null or char_length(aggregate_type) <= 40),
  aggregate_id uuid,
  actor_id uuid,
  correlation_id uuid not null default gen_random_uuid(),
  causation_id uuid,
  idempotency_key text check (idempotency_key is null or char_length(idempotency_key) <= 200),
  -- Minimal payload only: ids + small facts. Consumers re-fetch the
  -- record through org-scoped queries; never secrets/PII dumps.
  payload jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create unique index if not exists domain_events_org_idem_uidx
  on public.domain_events (org_id, idempotency_key)
  where idempotency_key is not null;
create index if not exists domain_events_org_idx
  on public.domain_events (org_id, created_at desc);
create index if not exists domain_events_aggregate_idx
  on public.domain_events (org_id, aggregate_type, aggregate_id, created_at desc);
create index if not exists domain_events_correlation_idx
  on public.domain_events (correlation_id);

create table if not exists public.event_outbox (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  event_id uuid not null references public.domain_events(id) on delete cascade,
  consumer text not null check (char_length(consumer) between 1 and 60),
  status text not null default 'pending'
    check (status in ('pending', 'processing', 'done', 'failed', 'dead')),
  attempts integer not null default 0 check (attempts >= 0),
  max_attempts integer not null default 5 check (max_attempts between 1 and 20),
  next_attempt_at timestamptz not null default now(),
  locked_at timestamptz,
  last_error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (event_id, consumer)
);
create index if not exists event_outbox_due_idx
  on public.event_outbox (status, next_attempt_at)
  where status in ('pending', 'failed');
create index if not exists event_outbox_org_idx
  on public.event_outbox (org_id, created_at desc);
drop trigger if exists event_outbox_updated_at on public.event_outbox;
create trigger event_outbox_updated_at before update on public.event_outbox
  for each row execute function public.set_updated_at();

create table if not exists public.event_consumer_runs (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  outbox_id uuid references public.event_outbox(id) on delete set null,
  event_id uuid not null references public.domain_events(id) on delete cascade,
  consumer text not null,
  attempt integer not null check (attempt >= 1),
  status text not null check (status in ('done', 'failed', 'dead', 'skipped')),
  detail jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists event_consumer_runs_org_idx
  on public.event_consumer_runs (org_id, created_at desc);
create index if not exists event_consumer_runs_event_idx
  on public.event_consumer_runs (event_id, created_at);

create table if not exists public.tool_runs (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  user_id uuid not null,
  tool_name text not null check (char_length(tool_name) between 3 and 80),
  -- Exact approved payload (org/user are never taken from it; they
  -- come from the session and are re-checked at execution).
  payload jsonb not null default '{}'::jsonb,
  payload_hash text not null,
  status text not null default 'proposed'
    check (status in ('proposed', 'executing', 'executed', 'failed', 'expired')),
  idempotency_key text check (idempotency_key is null or char_length(idempotency_key) <= 200),
  correlation_id uuid not null default gen_random_uuid(),
  result jsonb,
  error text,
  expires_at timestamptz not null default (now() + interval '15 minutes'),
  executed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists tool_runs_org_idem_uidx
  on public.tool_runs (org_id, idempotency_key)
  where idempotency_key is not null;
create index if not exists tool_runs_org_idx
  on public.tool_runs (org_id, created_at desc);
drop trigger if exists tool_runs_updated_at on public.tool_runs;
create trigger tool_runs_updated_at before update on public.tool_runs
  for each row execute function public.set_updated_at();

-- Form mapping provenance for non-Lead targets. lead_id/lead_action
-- keep their Phase 3 meaning; these record where a contact/ticket/
-- subscriber/booking submission landed.
alter table public.form_submissions
  add column if not exists mapped_target text
    check (mapped_target is null or mapped_target in
      ('lead', 'contact', 'ticket', 'subscriber', 'booking')),
  add column if not exists mapped_record_id uuid,
  add column if not exists mapped_action text
    check (mapped_action is null or mapped_action in
      ('created', 'updated', 'review', 'none'));

-- RLS -----------------------------------------------------------------
alter table public.domain_events enable row level security;
drop policy if exists "domain_events_select" on public.domain_events;
create policy "domain_events_select" on public.domain_events for select
  using (public.is_org_member(org_id));
drop policy if exists "domain_events_insert" on public.domain_events;
create policy "domain_events_insert" on public.domain_events for insert
  with check (public.can_edit_org(org_id));
-- No update/delete policies: events are immutable for members.

alter table public.event_outbox enable row level security;
drop policy if exists "event_outbox_select" on public.event_outbox;
create policy "event_outbox_select" on public.event_outbox for select
  using (public.is_org_member(org_id));
-- Writes are service-role only (inline processor + cron).

alter table public.event_consumer_runs enable row level security;
drop policy if exists "event_consumer_runs_select" on public.event_consumer_runs;
create policy "event_consumer_runs_select" on public.event_consumer_runs for select
  using (public.is_org_member(org_id));

alter table public.tool_runs enable row level security;
drop policy if exists "tool_runs_select" on public.tool_runs;
create policy "tool_runs_select" on public.tool_runs for select
  using (public.is_org_member(org_id));
drop policy if exists "tool_runs_insert" on public.tool_runs;
create policy "tool_runs_insert" on public.tool_runs for insert
  with check (public.can_edit_org(org_id) and user_id = auth.uid());
drop policy if exists "tool_runs_update" on public.tool_runs;
create policy "tool_runs_update" on public.tool_runs for update
  using (public.can_edit_org(org_id) and user_id = auth.uid())
  with check (public.can_edit_org(org_id) and user_id = auth.uid());
-- No delete policy: the approval/execution audit trail stays.

grant select, insert on public.domain_events to authenticated;
grant select on public.event_outbox to authenticated;
grant select on public.event_consumer_runs to authenticated;
grant select, insert, update on public.tool_runs to authenticated;
grant all on public.domain_events to service_role;
grant all on public.event_outbox to service_role;
grant all on public.event_consumer_runs to service_role;
grant all on public.tool_runs to service_role;

notify pgrst, 'reload schema';

select 'YourBizz cross-app events migration applied successfully' as status;
