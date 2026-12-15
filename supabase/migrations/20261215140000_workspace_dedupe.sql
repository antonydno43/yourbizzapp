-- =====================================================================
-- YourBizz migration 3 — one click, one workspace (additive, idempotent)
--
-- Why: pressing Enter / clicking "Create workspace" several times
-- created several identical workspaces. Fixed at three layers:
--   1. the button locks while submitting (app code),
--   2. the server action reuses a same-name workspace created in the
--      last 10 minutes (app code),
--   3. this migration: create_org_with_owner now serializes per user
--      with an advisory lock and returns the existing workspace when
--      a same-name one was just created — so even parallel requests
--      cannot duplicate. It also self-heals the profile row.
-- Finally it cleans up exact-duplicate EMPTY workspaces left behind
-- by the bug (same owner, same name, no business data — the earliest
-- one is kept). Workspaces containing any real data are never touched.
-- Existing migrations, tables and policies are unchanged.
-- =====================================================================

create or replace function public.create_org_with_owner(p_name text, p_slug text)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_org_id uuid;
begin
  if auth.uid() is null then
    raise exception 'not authenticated';
  end if;

  -- Serialize workspace creation per user for this transaction, so two
  -- simultaneous submissions cannot both pass the dedupe check below.
  perform pg_advisory_xact_lock(hashtext('yourbizz:create-org:' || auth.uid()::text));

  -- Self-heal the profile (accounts created before the core migration).
  insert into public.profiles (id, email, full_name)
  select u.id,
         coalesce(u.email, ''),
         coalesce(u.raw_user_meta_data ->> 'full_name',
                  split_part(coalesce(u.email, ''), '@', 1))
  from auth.users u
  where u.id = auth.uid()
  on conflict (id) do nothing;

  -- Duplicate-submit guard: same owner + same name + created within
  -- the last 10 minutes means this is a repeat click, not a new
  -- workspace. Return the existing one.
  select o.id into v_org_id
  from public.organizations o
  join public.organization_members m
    on m.org_id = o.id
   and m.profile_id = auth.uid()
   and m.role = 'owner'
  where lower(trim(o.name)) = lower(trim(p_name))
    and o.created_at >= now() - interval '10 minutes'
  order by o.created_at asc
  limit 1;

  if v_org_id is not null then
    return v_org_id;
  end if;

  insert into public.organizations (name, slug)
  values (p_name, p_slug)
  returning id into v_org_id;

  insert into public.organization_members (org_id, profile_id, role)
  values (v_org_id, auth.uid(), 'owner')
  on conflict (org_id, profile_id) do nothing;

  return v_org_id;
end;
$$;

grant execute on function public.create_org_with_owner(text, text) to authenticated;

-- ---------------------------------------------------------------------
-- Cleanup: exact-duplicate empty workspaces created by the bug.
-- Keep the earliest per (owner, lower(name)); delete later duplicates
-- ONLY when they hold no business data in any app. Seeded rows
-- (deal_stages, workflows, subscriptions, audit) cascade away.
-- ---------------------------------------------------------------------
with ranked as (
  select o.id,
         row_number() over (
           partition by m.profile_id, lower(trim(o.name))
           order by o.created_at asc, o.id asc
         ) as rn
  from public.organizations o
  join public.organization_members m
    on m.org_id = o.id and m.role = 'owner'
),
dupes as (select id from ranked where rn > 1)
delete from public.organizations o
where o.id in (select id from dupes)
  and not exists (select 1 from public.leads       x where x.org_id = o.id)
  and not exists (select 1 from public.contacts    x where x.org_id = o.id)
  and not exists (select 1 from public.accounts    x where x.org_id = o.id)
  and not exists (select 1 from public.deals       x where x.org_id = o.id)
  and not exists (select 1 from public.activities  x where x.org_id = o.id)
  and not exists (select 1 from public.tasks       x where x.org_id = o.id)
  and not exists (select 1 from public.quotes      x where x.org_id = o.id)
  and not exists (select 1 from public.invoices    x where x.org_id = o.id)
  and not exists (select 1 from public.expenses    x where x.org_id = o.id)
  and not exists (select 1 from public.cases       x where x.org_id = o.id)
  and not exists (select 1 from public.projects    x where x.org_id = o.id)
  and not exists (select 1 from public.employees   x where x.org_id = o.id)
  and not exists (select 1 from public.campaigns   x where x.org_id = o.id)
  and not exists (select 1 from public.web_forms   x where x.org_id = o.id)
  and not exists (select 1 from public.products    x where x.org_id = o.id);

select 'YourBizz workspace dedupe applied successfully' as status,
       (select count(*) from public.organizations) as workspaces_total;
