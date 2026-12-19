-- YourBizz Studio Phase 1: persistent builder projects (spec §6, §13,
-- §16 Phase 1; detail spec §30, §40, §41).
-- Additive + idempotent. Existing migrations untouched.
--
-- No duplicate features: a Studio project does not re-implement Pages or
-- Urbis. It links to the existing `pages` row via page_id (artifact ref)
-- and to other artifacts (form slug, workflow id, ...) via artifact_ref
-- jsonb; Urbis actions stay in ai_actions. These tables only add the
-- project/thread/message/run/version persistence layer around them.
--
-- RLS follows the pages/ai_actions pattern from 20261218180000:
-- members select, editors (can_edit_org = owner/admin/manager) insert and
-- update, managers (same can_edit_org set, as with pages_delete) delete.
-- Child tables carry org_id denormalised so policies stay single-table.

create table if not exists public.builder_projects (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  owner_id uuid,
  name text not null check (char_length(name) between 1 and 160),
  type text not null default 'website'
    check (type in ('website','form','custom_app','workflow','dashboard','mixed')),
  goal text,
  status text not null default 'idea'
    check (status in ('idea','planning','building','needs_review','testing',
                      'published','paused','failed','archived')),
  brief jsonb not null default '{}'::jsonb,
  plan jsonb not null default '{}'::jsonb,
  summary text,
  -- Artifact links: the page this project builds (existing Pages module),
  -- plus refs to other artifacts, e.g. {"form_slug":"...","workflow_id":"..."}.
  page_id uuid references public.pages(id) on delete set null,
  artifact_ref jsonb not null default '{}'::jsonb,
  active_version_id uuid,
  published_version_id uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists builder_projects_org_idx
  on public.builder_projects (org_id, updated_at desc);
create index if not exists builder_projects_page_idx
  on public.builder_projects (page_id) where page_id is not null;
drop trigger if exists builder_projects_updated_at on public.builder_projects;
create trigger builder_projects_updated_at before update on public.builder_projects
  for each row execute function public.set_updated_at();

create table if not exists public.builder_threads (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  project_id uuid not null references public.builder_projects(id) on delete cascade,
  title text not null default 'Build chat' check (char_length(title) between 1 and 160),
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists builder_threads_project_idx
  on public.builder_threads (project_id, created_at);
drop trigger if exists builder_threads_updated_at on public.builder_threads;
create trigger builder_threads_updated_at before update on public.builder_threads
  for each row execute function public.set_updated_at();

create table if not exists public.builder_messages (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  project_id uuid not null references public.builder_projects(id) on delete cascade,
  thread_id uuid not null references public.builder_threads(id) on delete cascade,
  role text not null check (role in ('user','assistant','tool','system_event')),
  content text not null default '',
  payload jsonb not null default '{}'::jsonb,
  sequence integer not null check (sequence >= 1),
  created_by uuid,
  created_at timestamptz not null default now(),
  unique (thread_id, sequence)
);
create index if not exists builder_messages_thread_idx
  on public.builder_messages (thread_id, sequence);

create table if not exists public.builder_runs (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  project_id uuid not null references public.builder_projects(id) on delete cascade,
  kind text not null check (kind in ('plan','build','edit','validate','publish')),
  status text not null default 'queued'
    check (status in ('queued','running','needs_review','succeeded','failed','cancelled')),
  provider text,
  model text,
  error text,
  idempotency_key text,
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists builder_runs_project_idx
  on public.builder_runs (project_id, created_at desc);
create unique index if not exists builder_runs_idempotency_idx
  on public.builder_runs (org_id, idempotency_key)
  where idempotency_key is not null;
drop trigger if exists builder_runs_updated_at on public.builder_runs;
create trigger builder_runs_updated_at before update on public.builder_runs
  for each row execute function public.set_updated_at();

create table if not exists public.builder_versions (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  project_id uuid not null references public.builder_projects(id) on delete cascade,
  version_number integer not null check (version_number >= 1),
  snapshot jsonb not null default '{}'::jsonb,
  change_summary text,
  prompt text,
  created_by uuid,
  created_at timestamptz not null default now(),
  unique (project_id, version_number)
);
create index if not exists builder_versions_project_idx
  on public.builder_versions (project_id, version_number desc);

-- Version pointers on the project (added after builder_versions exists;
-- the two tables reference each other, so FKs go on in a second step).
do $$
begin
  if not exists (select 1 from pg_constraint
                 where conname = 'builder_projects_active_version_fk') then
    alter table public.builder_projects
      add constraint builder_projects_active_version_fk
      foreign key (active_version_id) references public.builder_versions(id)
      on delete set null;
  end if;
  if not exists (select 1 from pg_constraint
                 where conname = 'builder_projects_published_version_fk') then
    alter table public.builder_projects
      add constraint builder_projects_published_version_fk
      foreign key (published_version_id) references public.builder_versions(id)
      on delete set null;
  end if;
end $$;

alter table public.builder_projects enable row level security;
alter table public.builder_threads enable row level security;
alter table public.builder_messages enable row level security;
alter table public.builder_runs enable row level security;
alter table public.builder_versions enable row level security;

-- Member select / editor insert+update / manager delete, per table.
do $$
declare t text;
begin
  foreach t in array array['builder_projects','builder_threads','builder_messages',
                           'builder_runs','builder_versions'] loop
    execute format('drop policy if exists %I on public.%I', t || '_select', t);
    execute format('create policy %I on public.%I for select using (public.is_org_member(org_id))',
                   t || '_select', t);
    execute format('drop policy if exists %I on public.%I', t || '_insert', t);
    execute format('create policy %I on public.%I for insert with check (public.can_edit_org(org_id))',
                   t || '_insert', t);
    execute format('drop policy if exists %I on public.%I', t || '_update', t);
    execute format('create policy %I on public.%I for update using (public.can_edit_org(org_id)) with check (public.can_edit_org(org_id))',
                   t || '_update', t);
    execute format('drop policy if exists %I on public.%I', t || '_delete', t);
    execute format('create policy %I on public.%I for delete using (public.can_edit_org(org_id))',
                   t || '_delete', t);
    -- Table-level GRANTs alongside RLS (the Dec-18 42501 lesson).
    execute format('grant select, insert, update, delete on public.%I to authenticated', t);
    execute format('grant all on public.%I to service_role', t);
  end loop;
end $$;

-- Pages theme check predates 6 of the 10 code themes (generation with
-- rose/ocean/royal/terracotta/lavender/slate failed at insert). Widen it.
do $$
begin
  if to_regclass('public.pages') is not null then
    execute 'alter table public.pages drop constraint if exists pages_theme_check';
    execute $c$alter table public.pages add constraint pages_theme_check
      check (theme in ('cream','dark','minimal','sunshine','rose','ocean',
                       'royal','terracotta','lavender','slate'))$c$;
  end if;
end $$;

notify pgrst, 'reload schema';

select 'YourBizz Studio builder projects migration applied successfully' as status;
