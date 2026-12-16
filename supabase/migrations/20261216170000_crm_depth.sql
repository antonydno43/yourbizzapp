-- =====================================================================
-- YourBizz migration 14 — CRM depth (additive, idempotent).
-- Benchmark: Zoho CRM (multiple pipelines, Blueprint stage gating,
-- custom modules, territories, cadences) + HubSpot Sales Hub
-- (required properties per stage, forecast categories, playbooks).
-- Existing migrations untouched. Existing deals/stages keep working:
-- a default pipeline is backfilled and linked; gating defaults off.
-- =====================================================================

-- ---------- Multiple pipelines ---------------------------------------
create table if not exists public.pipelines (
  id         uuid primary key default gen_random_uuid(),
  org_id     uuid not null references public.organizations (id) on delete cascade,
  name       text not null check (char_length(name) between 1 and 80),
  color      text not null default 'indigo',
  is_default boolean not null default false,
  position   integer not null default 0,
  created_at timestamptz not null default now(),
  unique (org_id, name)
);
create index if not exists pipelines_org_idx on public.pipelines (org_id, position);

alter table public.deal_stages
  add column if not exists pipeline_id uuid references public.pipelines (id) on delete cascade,
  -- Blueprint-lite gating: fields that must be filled to ENTER this stage.
  add column if not exists required_fields jsonb not null default '[]'::jsonb,
  add column if not exists requires_note boolean not null default false,
  add column if not exists forecast_category text not null default 'pipeline'
    check (forecast_category in ('pipeline', 'best_case', 'most_likely', 'commit', 'closed', 'omitted')),
  -- Playbook checklist for this stage: ["Confirm budget", ...]
  add column if not exists playbook jsonb not null default '[]'::jsonb;

-- Stage names must be unique per pipeline, not per org, once pipelines exist.
alter table public.deal_stages drop constraint if exists deal_stages_org_id_name_key;
create unique index if not exists deal_stages_pipeline_name_uidx
  on public.deal_stages (org_id, pipeline_id, name)
  where pipeline_id is not null;

alter table public.deals
  add column if not exists pipeline_id uuid references public.pipelines (id) on delete set null,
  add column if not exists next_step text,
  add column if not exists decision_maker text,
  add column if not exists competitors text,
  add column if not exists territory text,
  -- Playbook progress: {"<stage>": {"<item>": true}}
  add column if not exists playbook_done jsonb not null default '{}'::jsonb;
create index if not exists deals_pipeline_idx on public.deals (org_id, pipeline_id, stage);

-- Backfill: one default pipeline per org that has stages, link stages+deals.
insert into public.pipelines (org_id, name, is_default, position)
select distinct s.org_id, 'Sales pipeline', true, 0
from public.deal_stages s
where not exists (
  select 1 from public.pipelines p where p.org_id = s.org_id
)
on conflict (org_id, name) do nothing;

update public.deal_stages s
set pipeline_id = p.id
from public.pipelines p
where p.org_id = s.org_id and p.is_default and s.pipeline_id is null;

update public.deals d
set pipeline_id = p.id
from public.pipelines p
where p.org_id = d.org_id and p.is_default and d.pipeline_id is null;

-- Sensible forecast categories for the seeded stage names.
update public.deal_stages set forecast_category = 'closed'
where is_closed_won or is_closed_lost;
update public.deal_stages set forecast_category = 'commit'
where probability_default >= 80 and not is_closed_won and not is_closed_lost
  and forecast_category = 'pipeline';
update public.deal_stages set forecast_category = 'best_case'
where probability_default between 50 and 79
  and not is_closed_won and not is_closed_lost
  and forecast_category = 'pipeline';

-- ---------- Custom modules (Zoho custom modules / HubSpot objects) ---
create table if not exists public.custom_modules (
  id         uuid primary key default gen_random_uuid(),
  org_id     uuid not null references public.organizations (id) on delete cascade,
  name       text not null check (char_length(name) between 1 and 60),
  slug       text not null check (slug ~ '^[a-z0-9][a-z0-9-]{0,49}$'),
  icon       text not null default '🧩',
  -- [{key,label,type,options,required}] type: text/number/date/select/checkbox/textarea
  fields     jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now(),
  unique (org_id, slug)
);

create table if not exists public.custom_records (
  id         uuid primary key default gen_random_uuid(),
  org_id     uuid not null references public.organizations (id) on delete cascade,
  module_id  uuid not null references public.custom_modules (id) on delete cascade,
  owner_id   uuid references public.profiles (id) on delete set null,
  contact_id uuid references public.contacts (id) on delete set null,
  account_id uuid references public.accounts (id) on delete set null,
  title      text not null check (char_length(title) between 1 and 200),
  values     jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists custom_records_module_idx
  on public.custom_records (org_id, module_id, created_at desc);
drop trigger if exists custom_records_updated_at on public.custom_records;
create trigger custom_records_updated_at before update on public.custom_records
  for each row execute function public.set_updated_at();

-- ---------- Territories ----------------------------------------------
create table if not exists public.territories (
  id         uuid primary key default gen_random_uuid(),
  org_id     uuid not null references public.organizations (id) on delete cascade,
  name       text not null check (char_length(name) between 1 and 80),
  region     text,
  owner_id   uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  unique (org_id, name)
);

alter table public.leads    add column if not exists territory text;
alter table public.accounts add column if not exists territory text;

-- ---------- Validation rules on custom fields ------------------------
alter table public.custom_fields
  add column if not exists is_required boolean not null default false,
  -- {"regex": "...", "min": 0, "max": 100, "message": "..."}
  add column if not exists validation jsonb not null default '{}'::jsonb;

-- ---------- Cadences: sequence steps can be call / WhatsApp / task ---
alter table public.sequence_steps
  add column if not exists step_kind text not null default 'email'
    check (step_kind in ('email', 'call', 'whatsapp', 'task'));

-- ---------- RLS -------------------------------------------------------
do $$
declare t text;
begin
  -- Editor-managed configuration (like Zoho admin setup).
  foreach t in array array['pipelines', 'custom_modules', 'territories'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon', t);
    execute format('grant select, insert, update, delete on public.%I to authenticated', t);
    execute format('grant all on public.%I to service_role', t);
    execute format('drop policy if exists "%s_select" on public.%I', t, t);
    execute format('create policy "%s_select" on public.%I for select using (public.is_org_member(org_id))', t, t);
    execute format('drop policy if exists "%s_insert" on public.%I', t, t);
    execute format('create policy "%s_insert" on public.%I for insert with check (public.can_edit_org(org_id))', t, t);
    execute format('drop policy if exists "%s_update" on public.%I', t, t);
    execute format('create policy "%s_update" on public.%I for update using (public.can_edit_org(org_id)) with check (public.can_edit_org(org_id))', t, t);
    execute format('drop policy if exists "%s_delete" on public.%I', t, t);
    execute format('create policy "%s_delete" on public.%I for delete using (public.can_edit_org(org_id))', t, t);
  end loop;
end $$;

-- Custom records: any member creates, editor or owner edits, editor deletes.
alter table public.custom_records enable row level security;
revoke all on public.custom_records from anon;
grant select, insert, update, delete on public.custom_records to authenticated;
grant all on public.custom_records to service_role;
drop policy if exists "custom_records_select" on public.custom_records;
create policy "custom_records_select" on public.custom_records
  for select using (public.is_org_member(org_id));
drop policy if exists "custom_records_insert" on public.custom_records;
create policy "custom_records_insert" on public.custom_records
  for insert with check (public.is_org_member(org_id));
drop policy if exists "custom_records_update" on public.custom_records;
create policy "custom_records_update" on public.custom_records
  for update using (public.can_edit_org(org_id) or owner_id = auth.uid())
  with check (public.can_edit_org(org_id) or owner_id = auth.uid());
drop policy if exists "custom_records_delete" on public.custom_records;
create policy "custom_records_delete" on public.custom_records
  for delete using (public.can_edit_org(org_id));

select 'YourBizz CRM-depth migration applied successfully' as status;
