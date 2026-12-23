-- Phase 7 custom apps: many-to-many links, record/schema approvals,
-- schema-version snapshots, DB-enforced field edit/visibility guard,
-- a stripped-values read RPC, and custom-record outbound webhooks.
-- Additive only; no existing migration is changed. Apply AFTER
-- 20261223170000_custom_apps_rls_hardening.sql (custom_module_can /
-- custom_record_access are re-asserted only as dependencies — this
-- file does not redefine them).
--
-- File fields need no table: values store the private org-files
-- bucket path "<org>/custom/<module>/<uuid>-<name>" and the bucket
-- policies from the core migration already scope by org prefix.
--
-- Honest limit (unchanged from 20261223170000): RLS cannot strip
-- individual keys from custom_records.values, so a role that may
-- view a record can still read restricted FIELD values via direct
-- PostgREST SELECT on the table. This migration adds (a) a write
-- guard so restricted fields cannot be SET by roles that may not
-- see/edit them, and (b) custom_records_visible(), a security-
-- definer RPC returning rows with restricted keys stripped, for
-- direct-API readers. Closing the raw table read needs column
-- revoke + moving every authenticated reader to the RPC/service
-- role — a separate, breaking change.

-- ---------- many-to-many junction ----------
create table if not exists public.custom_record_links (
  id               uuid primary key default gen_random_uuid(),
  org_id           uuid not null references public.organizations (id) on delete cascade,
  module_id        uuid not null references public.custom_modules (id) on delete cascade,
  record_id        uuid not null references public.custom_records (id) on delete cascade,
  field_key        text not null check (field_key ~ '^[a-z][a-z0-9_]{0,49}$'),
  target_module_id uuid references public.custom_modules (id) on delete cascade,
  target_record_id uuid not null references public.custom_records (id) on delete cascade,
  environment      text not null default 'live' check (environment in ('live', 'test')),
  created_at       timestamptz not null default now(),
  unique (record_id, field_key, target_record_id)
);
create index if not exists custom_record_links_org_record_idx
  on public.custom_record_links (org_id, record_id);
create index if not exists custom_record_links_target_idx
  on public.custom_record_links (org_id, target_record_id);
create index if not exists custom_record_links_module_idx
  on public.custom_record_links (org_id, module_id, environment);

-- ---------- record + schema approvals ----------
create table if not exists public.custom_app_approvals (
  id             uuid primary key default gen_random_uuid(),
  org_id         uuid not null references public.organizations (id) on delete cascade,
  kind           text not null check (kind in ('record', 'schema')),
  module_id      uuid not null references public.custom_modules (id) on delete cascade,
  record_id      uuid references public.custom_records (id) on delete cascade,
  title          text not null check (char_length(title) between 1 and 200),
  detail         text,
  payload        jsonb not null default '{}'::jsonb,
  approver_roles text[] not null default array['owner', 'admin', 'manager'],
  status         text not null default 'pending'
    check (status in ('pending', 'approved', 'rejected')),
  requested_by   uuid references public.profiles (id) on delete set null,
  decided_by     uuid references public.profiles (id) on delete set null,
  decided_at     timestamptz,
  decision_note  text,
  created_at     timestamptz not null default now(),
  check (kind <> 'record' or record_id is not null)
);
create unique index if not exists custom_app_approvals_pending_record_uidx
  on public.custom_app_approvals (org_id, record_id)
  where status = 'pending' and kind = 'record' and record_id is not null;
create index if not exists custom_app_approvals_org_status_idx
  on public.custom_app_approvals (org_id, status, created_at desc);
create index if not exists custom_app_approvals_module_idx
  on public.custom_app_approvals (org_id, module_id, created_at desc);

-- ---------- schema-version snapshots ----------
create table if not exists public.custom_schema_versions (
  id          uuid primary key default gen_random_uuid(),
  org_id      uuid not null references public.organizations (id) on delete cascade,
  module_id   uuid not null references public.custom_modules (id) on delete cascade,
  version     integer not null default 1,
  fields      jsonb not null default '[]'::jsonb,
  config      jsonb not null default '{}'::jsonb,
  schema_hash text not null,
  note        text,
  created_by  uuid references public.profiles (id) on delete set null,
  created_at  timestamptz not null default now(),
  unique (module_id, schema_hash)
);
create index if not exists custom_schema_versions_module_idx
  on public.custom_schema_versions (org_id, module_id, created_at desc);

-- Snapshot every published schema change, whoever writes it
-- (builder publish, direct SQL, future code paths).
create or replace function public.custom_schema_snapshot()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if coalesce(new.status, 'published') = 'published'
     and (tg_op = 'INSERT'
          or new.fields is distinct from old.fields
          or new.config is distinct from old.config
          or coalesce(new.version, 1) is distinct from coalesce(old.version, 1)
          or coalesce(old.status, 'published') <> 'published') then
    insert into public.custom_schema_versions
      (org_id, module_id, version, fields, config, schema_hash, note, created_by)
    values
      (new.org_id, new.id, coalesce(new.version, 1), new.fields, new.config,
       md5(new.fields::text || new.config::text),
       'Snapshot on publish', auth.uid())
    on conflict (module_id, schema_hash) do nothing;
  end if;
  return new;
end;
$$;
drop trigger if exists custom_schema_snapshot on public.custom_modules;
create trigger custom_schema_snapshot
  after insert or update on public.custom_modules
  for each row execute function public.custom_schema_snapshot();

-- ---------- DB-enforced field visibility/edit guard ----------
-- Authenticated writes may not SET a field whose visibleRoles /
-- editableRoles (or config.fieldVisibility) exclude their role.
-- Owner/admin bypass; test/sample rows are manager-gated already.
create or replace function public.custom_records_field_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_role text;
  v_fields jsonb;
  v_config jsonb;
  f jsonb;
  v_roles jsonb;
  v_key text;
begin
  if auth.role() is distinct from 'authenticated' then
    return new;
  end if;
  if coalesce(new.environment, 'live') = 'test'
     or coalesce(new.is_sample, false) then
    return new;
  end if;
  v_role := public.org_role(new.org_id);
  if v_role is null or v_role in ('owner', 'admin') then
    return new;
  end if;
  select m.fields, m.config into v_fields, v_config
  from public.custom_modules m
  where m.id = new.module_id and m.org_id = new.org_id;
  if v_fields is null then
    return new;
  end if;
  for f in select value from jsonb_array_elements(v_fields) loop
    v_key := f ->> 'key';
    if v_key is null then
      continue;
    end if;
    -- config.fieldVisibility entry wins, even when empty.
    if v_config -> 'fieldVisibility' ? v_key then
      v_roles := v_config -> 'fieldVisibility' -> v_key;
    elsif jsonb_typeof(f -> 'visibleRoles') = 'array'
          and jsonb_array_length(f -> 'visibleRoles') > 0 then
      v_roles := f -> 'visibleRoles';
    elsif jsonb_typeof(f -> 'editableRoles') = 'array' then
      v_roles := f -> 'editableRoles';
    else
      continue;
    end if;
    if v_roles @> to_jsonb(v_role) then
      continue;
    end if;
    if tg_op = 'INSERT' then
      if new.values ? v_key
         and new.values -> v_key is distinct from 'null'::jsonb then
        raise exception 'field % is restricted for role %', v_key, v_role;
      end if;
    elsif new.values -> v_key is distinct from old.values -> v_key then
      raise exception 'field % is restricted for role %', v_key, v_role;
    end if;
  end loop;
  return new;
end;
$$;
drop trigger if exists custom_records_field_guard on public.custom_records;
create trigger custom_records_field_guard
  before insert or update on public.custom_records
  for each row execute function public.custom_records_field_guard();

-- ---------- stripped-values read RPC ----------
-- Rows the caller may view (custom_record_access), with fields
-- their role may not see removed from values. This is the
-- DB-enforced read path for direct PostgREST/API consumers.
create or replace function public.custom_records_visible(
  p_module_id uuid, p_environment text default 'live', p_limit int default 200
) returns setof public.custom_records
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_role text;
  v_fields jsonb;
  v_config jsonb;
  v_org uuid;
  rec public.custom_records;
  f jsonb;
  v_roles jsonb;
  v_key text;
begin
  select m.org_id, m.fields, m.config into v_org, v_fields, v_config
  from public.custom_modules m where m.id = p_module_id;
  if v_org is null or not public.is_org_member(v_org) then
    return;
  end if;
  v_role := public.org_role(v_org);
  for rec in
    select r.* from public.custom_records r
    where r.org_id = v_org and r.module_id = p_module_id
      and coalesce(r.environment, 'live') = coalesce(p_environment, 'live')
      and public.custom_record_access(
        r.org_id, r.module_id, r.owner_id, r.environment, r.is_sample, 'view')
    order by r.created_at desc
    limit least(greatest(coalesce(p_limit, 200), 1), 500)
  loop
    if v_role not in ('owner', 'admin') then
      for f in select value from jsonb_array_elements(coalesce(v_fields, '[]'::jsonb)) loop
        v_key := f ->> 'key';
        if v_key is null then
          continue;
        end if;
        if v_config -> 'fieldVisibility' ? v_key then
          v_roles := v_config -> 'fieldVisibility' -> v_key;
        elsif jsonb_typeof(f -> 'visibleRoles') = 'array'
              and jsonb_array_length(f -> 'visibleRoles') > 0 then
          v_roles := f -> 'visibleRoles';
        else
          continue;
        end if;
        if not (v_roles @> to_jsonb(v_role)) then
          rec.values := rec.values - v_key;
        end if;
      end loop;
    end if;
    return next rec;
  end loop;
  return;
end;
$$;

-- ---------- link integrity guard ----------
create or replace function public.custom_record_links_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if not exists (
    select 1 from public.custom_records r
    where r.id = new.record_id and r.org_id = new.org_id
      and r.module_id = new.module_id
      and coalesce(r.environment, 'live') = new.environment
  ) then
    raise exception 'link source record does not belong to this workspace/module/environment';
  end if;
  if not exists (
    select 1 from public.custom_records r
    where r.id = new.target_record_id and r.org_id = new.org_id
      and (new.environment = 'test'
           or (coalesce(r.environment, 'live') = 'live'
               and not coalesce(r.is_sample, false)))
      and (new.target_module_id is null
           or r.module_id = new.target_module_id)
  ) then
    raise exception 'link target record does not belong to this workspace/environment';
  end if;
  return new;
end;
$$;
drop trigger if exists custom_record_links_guard on public.custom_record_links;
create trigger custom_record_links_guard
  before insert or update on public.custom_record_links
  for each row execute function public.custom_record_links_guard();

-- ---------- approval transition guard ----------
create or replace function public.custom_app_approvals_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.role() is distinct from 'authenticated' then
    return new;
  end if;
  if new.org_id is distinct from old.org_id
     or new.module_id is distinct from old.module_id
     or new.record_id is distinct from old.record_id
     or new.kind is distinct from old.kind
     or new.requested_by is distinct from old.requested_by then
    raise exception 'approval identity cannot be changed';
  end if;
  if old.status <> 'pending' and new.status is distinct from old.status then
    raise exception 'approval already decided';
  end if;
  if new.status <> 'pending'
     and public.org_role(new.org_id) not in ('owner', 'admin')
     and not (new.approver_roles @> array[public.org_role(new.org_id)]) then
    raise exception 'role % cannot decide this approval',
      public.org_role(new.org_id);
  end if;
  if new.status <> 'pending'
     and old.requested_by is not null
     and old.requested_by = auth.uid()
     and public.org_role(new.org_id) not in ('owner', 'admin') then
    raise exception 'nobody approves their own request';
  end if;
  return new;
end;
$$;
drop trigger if exists custom_app_approvals_guard on public.custom_app_approvals;
create trigger custom_app_approvals_guard
  before update on public.custom_app_approvals
  for each row execute function public.custom_app_approvals_guard();

-- ---------- outbound webhooks for custom records ----------
do $$
declare c record;
begin
  for c in
    select conname from pg_constraint
    where conrelid = 'public.outbound_webhooks'::regclass and contype = 'c'
      and pg_get_constraintdef(oid) ilike '%lead.created%'
  loop
    execute format('alter table public.outbound_webhooks drop constraint %I', c.conname);
  end loop;
end $$;
do $$
begin
  alter table public.outbound_webhooks
    add constraint outbound_webhooks_event_check
    check (event in ('lead.created', 'deal.won', 'invoice.paid',
                     'form.submitted', 'custom_record.created',
                     'custom_record.updated', 'custom_record.deleted'));
exception when duplicate_object then null;
end $$;

-- ---------- RLS + grants ----------
alter table public.custom_record_links enable row level security;
alter table public.custom_app_approvals enable row level security;
alter table public.custom_schema_versions enable row level security;

drop policy if exists "custom_record_links_select" on public.custom_record_links;
create policy "custom_record_links_select" on public.custom_record_links
  for select using (
    exists (
      select 1 from public.custom_records r
      where r.id = record_id and r.org_id = org_id
        and public.custom_record_access(
          r.org_id, r.module_id, r.owner_id, r.environment, r.is_sample, 'view')
    )
  );
drop policy if exists "custom_record_links_insert" on public.custom_record_links;
create policy "custom_record_links_insert" on public.custom_record_links
  for insert with check (
    exists (
      select 1 from public.custom_records r
      where r.id = record_id and r.org_id = org_id
        and public.custom_record_access(
          r.org_id, r.module_id, r.owner_id, r.environment, r.is_sample, 'edit')
    )
  );
drop policy if exists "custom_record_links_update" on public.custom_record_links;
create policy "custom_record_links_update" on public.custom_record_links
  for update using (
    exists (
      select 1 from public.custom_records r
      where r.id = record_id and r.org_id = org_id
        and public.custom_record_access(
          r.org_id, r.module_id, r.owner_id, r.environment, r.is_sample, 'edit')
    )
  ) with check (
    exists (
      select 1 from public.custom_records r
      where r.id = record_id and r.org_id = org_id
        and public.custom_record_access(
          r.org_id, r.module_id, r.owner_id, r.environment, r.is_sample, 'edit')
    )
  );
drop policy if exists "custom_record_links_delete" on public.custom_record_links;
create policy "custom_record_links_delete" on public.custom_record_links
  for delete using (
    exists (
      select 1 from public.custom_records r
      where r.id = record_id and r.org_id = org_id
        and public.custom_record_access(
          r.org_id, r.module_id, r.owner_id, r.environment, r.is_sample, 'edit')
    )
  );

drop policy if exists "custom_app_approvals_select" on public.custom_app_approvals;
create policy "custom_app_approvals_select" on public.custom_app_approvals
  for select using (
    public.is_org_member(org_id)
    and (public.can_edit_org(org_id)
         or requested_by = auth.uid()
         or approver_roles @> array[public.org_role(org_id)])
  );
drop policy if exists "custom_app_approvals_insert" on public.custom_app_approvals;
create policy "custom_app_approvals_insert" on public.custom_app_approvals
  for insert with check (
    public.is_org_member(org_id)
    and (requested_by is null or requested_by = auth.uid())
    and status = 'pending'
  );
drop policy if exists "custom_app_approvals_update" on public.custom_app_approvals;
create policy "custom_app_approvals_update" on public.custom_app_approvals
  for update using (
    public.org_role(org_id) in ('owner', 'admin')
    or approver_roles @> array[public.org_role(org_id)]
  ) with check (
    public.org_role(org_id) in ('owner', 'admin')
    or approver_roles @> array[public.org_role(org_id)]
  );
drop policy if exists "custom_app_approvals_delete" on public.custom_app_approvals;
create policy "custom_app_approvals_delete" on public.custom_app_approvals
  for delete using (public.org_role(org_id) in ('owner', 'admin'));

drop policy if exists "custom_schema_versions_select" on public.custom_schema_versions;
create policy "custom_schema_versions_select" on public.custom_schema_versions
  for select using (public.can_edit_org(org_id));
-- No authenticated insert/update/delete policies: snapshots are
-- written by the trigger / service role only.

revoke all on public.custom_record_links from anon;
grant select, insert, update, delete on public.custom_record_links to authenticated;
grant all on public.custom_record_links to service_role;
revoke all on public.custom_app_approvals from anon;
grant select, insert, update, delete on public.custom_app_approvals to authenticated;
grant all on public.custom_app_approvals to service_role;
revoke all on public.custom_schema_versions from anon;
grant select on public.custom_schema_versions to authenticated;
grant all on public.custom_schema_versions to service_role;
grant execute on function public.custom_records_visible(uuid, text, int)
  to authenticated;

notify pgrst, 'reload schema';

select 'YourBizz Phase 7 custom-apps migration applied successfully' as status;
