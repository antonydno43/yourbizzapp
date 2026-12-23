-- QA remediation: custom_modules / custom_records RLS hardening.
-- Additive only; no existing migration is changed. Apply AFTER
-- 20261219170000_custom_apps.sql (columns are re-asserted with
-- IF NOT EXISTS so a missed earlier paste still lands safely).
--
-- Before this migration the policies were:
--   custom_modules: any member SELECT (drafts + draft schema +
--     permission config included); manager+ write.
--   custom_records: any member SELECT + INSERT (any module, any
--     owner_id, live or test, restricted fields included);
--     UPDATE for manager+ OR the record owner, with a WITH CHECK
--     that let an owner move their record into ANOTHER workspace
--     (org_id/module_id/environment were all mutable);
--     DELETE for manager+.
-- Per-entity permissions, field visibility, record scope and the
-- draft/test lifecycle were app-layer only, so direct PostgREST
-- access bypassed all of them.
--
-- After: record-level access is enforced in RLS from the module's
-- published config (permissions + recordScope), draft/archived
-- modules and test/sample records are manager-only, inserts must
-- be own records in a published module the actor may edit, and a
-- trigger makes org/module/owner/environment immutable for
-- authenticated users and checks contact/account/related links
-- stay inside the workspace. Service-role paths (public page
-- embeds, reviews, automation) bypass RLS as before and keep
-- their own checks.
--
-- Honest limit: RLS cannot strip individual keys from the `values`
-- jsonb, so a role that may view a record can still read its
-- restricted FIELD values via direct PostgREST. App paths strip
-- them; closing the direct path needs reads moved behind the
-- service role (or column-level revoke of `values`), which would
-- break every authenticated-client reader and is a separate change.

alter table public.custom_modules
  add column if not exists status text not null default 'published',
  add column if not exists app_key text,
  add column if not exists draft_fields jsonb,
  add column if not exists draft_config jsonb not null default '{}'::jsonb,
  add column if not exists config jsonb not null default '{}'::jsonb,
  add column if not exists version integer not null default 1,
  add column if not exists published_at timestamptz;
alter table public.custom_records
  add column if not exists environment text not null default 'live',
  add column if not exists is_sample boolean not null default false,
  add column if not exists related_record_id uuid
    references public.custom_records (id) on delete set null;

-- Permission check from stored config, mirroring
-- canModuleAccess() in src/lib/custom-apps/plan.ts: owner/admin
-- bypass, viewer never edits/deletes, edit/delete require view,
-- absent config = defaults (view all, edit owner/admin/manager/rep,
-- delete owner/admin/manager).
create or replace function public.custom_module_can(
  p_org_id uuid, p_config jsonb, p_action text
) returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select case
    when public.org_role(p_org_id) is null then false
    when public.org_role(p_org_id) in ('owner', 'admin') then true
    when p_action <> 'view' and public.org_role(p_org_id) = 'viewer'
      then false
    else coalesce(
      (p_config -> 'permissions' -> p_action)
        @> to_jsonb(public.org_role(p_org_id)),
      case p_action
        when 'view' then true
        when 'edit' then public.org_role(p_org_id)
          in ('owner', 'admin', 'manager', 'rep')
        when 'delete' then public.org_role(p_org_id)
          in ('owner', 'admin', 'manager')
        else false
      end
    ) and (
      p_action = 'view' or coalesce(
        (p_config -> 'permissions' -> 'view')
          @> to_jsonb(public.org_role(p_org_id)), true)
    )
  end;
$$;

-- One gate for a record row: module in the same org, lifecycle,
-- environment, entity permission and record-owner scope.
-- recordScope 'team' has no team table, so RLS fails closed to
-- own records (the app layer may widen for named teammates only
-- through service-role reads; authenticated reads stay own-only).
create or replace function public.custom_record_access(
  p_org_id uuid, p_module_id uuid, p_owner_id uuid,
  p_environment text, p_is_sample boolean, p_action text
) returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.custom_modules m
    where m.id = p_module_id and m.org_id = p_org_id
      and public.is_org_member(p_org_id)
      -- Draft/archived modules and test/sample records: manager+.
      and (coalesce(m.status, 'published') = 'published'
           or public.can_edit_org(p_org_id))
      and (coalesce(p_environment, 'live') = 'live'
           and not coalesce(p_is_sample, false)
           or public.can_edit_org(p_org_id))
      and public.custom_module_can(p_org_id, m.config, p_action)
      and (
        public.org_role(p_org_id) in ('owner', 'admin')
        or coalesce(m.config ->> 'recordScope',
                    m.config ->> 'ownerScope',
                    m.config ->> 'record_scope', 'org') = 'org'
        or p_owner_id = auth.uid()
      )
  );
$$;

alter table public.custom_modules enable row level security;
alter table public.custom_records enable row level security;

drop policy if exists "custom_modules_select" on public.custom_modules;
create policy "custom_modules_select" on public.custom_modules
  for select using (
    public.can_edit_org(org_id)
    or (coalesce(status, 'published') = 'published'
        and public.custom_module_can(org_id, config, 'view'))
  );
drop policy if exists "custom_modules_insert" on public.custom_modules;
create policy "custom_modules_insert" on public.custom_modules
  for insert with check (public.can_edit_org(org_id));
drop policy if exists "custom_modules_update" on public.custom_modules;
create policy "custom_modules_update" on public.custom_modules
  for update using (public.can_edit_org(org_id))
  with check (public.can_edit_org(org_id));
drop policy if exists "custom_modules_delete" on public.custom_modules;
create policy "custom_modules_delete" on public.custom_modules
  for delete using (public.can_edit_org(org_id));

drop policy if exists "custom_records_select" on public.custom_records;
create policy "custom_records_select" on public.custom_records
  for select using (
    public.custom_record_access(
      org_id, module_id, owner_id, environment, is_sample, 'view')
  );
drop policy if exists "custom_records_insert" on public.custom_records;
create policy "custom_records_insert" on public.custom_records
  for insert with check (
    -- Own records only; samples/test are manager-only (the access
    -- gate enforces both), live records need a published module.
    owner_id = auth.uid()
    and public.custom_record_access(
      org_id, module_id, owner_id, environment, is_sample, 'edit')
  );
drop policy if exists "custom_records_update" on public.custom_records;
create policy "custom_records_update" on public.custom_records
  for update using (
    public.custom_record_access(
      org_id, module_id, owner_id, environment, is_sample, 'edit')
  ) with check (
    public.custom_record_access(
      org_id, module_id, owner_id, environment, is_sample, 'edit')
  );
drop policy if exists "custom_records_delete" on public.custom_records;
create policy "custom_records_delete" on public.custom_records
  for delete using (
    public.custom_record_access(
      org_id, module_id, owner_id, environment, is_sample, 'delete')
  );

-- Write integrity RLS cannot express (OLD vs NEW, cross-table org
-- checks). Authenticated users only: service-role public flows
-- (website submissions with no owner, moderation) are unaffected.
create or replace function public.custom_records_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.role() is distinct from 'authenticated' then
    return new;
  end if;
  if tg_op = 'UPDATE' then
    if new.org_id is distinct from old.org_id
       or new.module_id is distinct from old.module_id
       or new.owner_id is distinct from old.owner_id
       or new.environment is distinct from old.environment
       or new.is_sample is distinct from old.is_sample then
      raise exception
        'custom record workspace/module/owner/environment cannot be changed';
    end if;
  end if;
  if new.contact_id is not null and not exists (
    select 1 from public.contacts c
    where c.id = new.contact_id and c.org_id = new.org_id
  ) then
    raise exception 'contact does not belong to this workspace';
  end if;
  if new.account_id is not null and not exists (
    select 1 from public.accounts a
    where a.id = new.account_id and a.org_id = new.org_id
  ) then
    raise exception 'account does not belong to this workspace';
  end if;
  if new.related_record_id is not null and not exists (
    select 1 from public.custom_records r
    where r.id = new.related_record_id and r.org_id = new.org_id
      and (new.environment = 'test'
           or (coalesce(r.environment, 'live') = 'live'
               and not coalesce(r.is_sample, false)))
  ) then
    raise exception 'related record does not belong to this workspace';
  end if;
  return new;
end;
$$;

drop trigger if exists custom_records_guard on public.custom_records;
create trigger custom_records_guard
  before insert or update on public.custom_records
  for each row execute function public.custom_records_guard();

revoke all on public.custom_modules from anon;
grant select, insert, update, delete on public.custom_modules to authenticated;
grant all on public.custom_modules to service_role;
revoke all on public.custom_records from anon;
grant select, insert, update, delete on public.custom_records to authenticated;
grant all on public.custom_records to service_role;
grant execute on function public.custom_module_can(uuid, jsonb, text)
  to authenticated;
grant execute on function
  public.custom_record_access(uuid, uuid, uuid, text, boolean, text)
  to authenticated;

notify pgrst, 'reload schema';

select 'YourBizz custom-apps RLS hardening applied successfully' as status;
