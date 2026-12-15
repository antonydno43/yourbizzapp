-- =====================================================================
-- YourBizz migration 2 — backfill missing profiles (additive, idempotent)
--
-- Why: accounts created BEFORE the core migration was applied never
-- got a public.profiles row (the on_auth_user_created trigger did not
-- exist yet). organization_members.profile_id references profiles(id),
-- so creating a workspace failed with:
--   insert or update on table "organization_members" violates foreign
--   key constraint "organization_members_profile_id_fkey"
--
-- This migration backfills a profile for every auth user who lacks
-- one and re-asserts the signup trigger. It does not modify or drop
-- anything from the core migration, and it is safe to run more than
-- once. (The app also self-heals the profile at workspace creation
-- and invite acceptance, so this is belt and braces.)
-- =====================================================================

-- 1) Backfill profiles for existing auth users.
insert into public.profiles (id, email, full_name)
select
  u.id,
  coalesce(u.email, ''),
  coalesce(
    u.raw_user_meta_data ->> 'full_name',
    split_part(coalesce(u.email, ''), '@', 1)
  )
from auth.users u
on conflict (id) do nothing;

-- 2) Re-assert the signup trigger so future users always get a profile.
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.profiles (id, email, full_name)
  values (
    new.id,
    coalesce(new.email, ''),
    coalesce(new.raw_user_meta_data ->> 'full_name', split_part(coalesce(new.email, ''), '@', 1))
  )
  on conflict (id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

select 'YourBizz profile backfill applied successfully' as status,
       (select count(*) from public.profiles) as profiles_total;
