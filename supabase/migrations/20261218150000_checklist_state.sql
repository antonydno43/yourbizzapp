-- YourBizz: interactive checklist state (People onboarding/exit etc.)
-- Additive + idempotent. Existing migrations untouched.
create table if not exists public.checklist_state (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  scope text not null,
  item_key text not null,
  done boolean not null default false,
  done_by uuid,
  updated_at timestamptz not null default now(),
  unique (org_id, scope, item_key)
);
alter table public.checklist_state enable row level security;
drop policy if exists "checklist_state_select" on public.checklist_state;
create policy "checklist_state_select" on public.checklist_state
  for select using (public.is_org_member(org_id));
drop policy if exists "checklist_state_insert" on public.checklist_state;
create policy "checklist_state_insert" on public.checklist_state
  for insert with check (public.is_org_member(org_id));
drop policy if exists "checklist_state_update" on public.checklist_state;
create policy "checklist_state_update" on public.checklist_state
  for update using (public.is_org_member(org_id)) with check (public.is_org_member(org_id));
drop policy if exists "checklist_state_delete" on public.checklist_state;
create policy "checklist_state_delete" on public.checklist_state
  for delete using (public.can_edit_org(org_id));
select 'YourBizz checklist-state migration applied successfully' as status;
