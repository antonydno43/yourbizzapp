-- =====================================================================
-- YourBizz migration — public page flows 1-4 (live menu, online order,
-- reservation, enquiry). Additive + idempotent; existing migrations
-- untouched; safe to re-run.
--
-- Why each piece exists (no duplicates of existing models):
--   * products gains the menu-facing fields Inventory never had:
--     category, dietary_tags, per-item gst_rate (null = org/default
--     rate) and menu_published (active=false already hides an item
--     everywhere; menu_published=false keeps it sellable in POS while
--     hiding it from the public menu). Price/stock stay where they
--     are (price_paise / stock_quantity) — one source of truth.
--   * pos_orders gains online-order provenance: idempotency_key
--     (double-submit = same order, enforced by a unique index, not
--     hope), order_number, order_type, contact/invoice links,
--     payment_status (unpaid | pending | paid — payment_mode alone
--     could not say "COD, not yet paid"), customer phone/email,
--     delivery address and notes. KOT already exists (kot_number +
--     status 'kot_sent') and is reused as-is.
--   * appointments (the Calendar's event table) gains reservation
--     detail: contact link, party_size, occasion, requests, ends_at,
--     source and idempotency_key. No second calendar table.
--   * leads gains utm_medium (utm_source/utm_campaign already exist)
--     so website enquiries keep full UTM attribution.
--   * approvals kind check widens to include 'reservation' (large
--     party review); existing kinds/rows unchanged.
--   * page_flow_submissions is the QA/audit record for every public
--     flow submission: flow, timestamp, idempotency key, per-step
--     pass/fail, created record ids + dashboard links, and email
--     statuses — so "did that order/enquiry actually work?" is
--     answerable from data, and a retried submit returns the original
--     result instead of creating duplicates.
--
-- Code in src/lib/page-flows/* degrades gracefully before this runs
-- (missing-column fallbacks), but idempotency + the QA record only
-- become hard guarantees once it is applied.
-- =====================================================================

-- ---------- Inventory: menu-facing fields ----------------------------
alter table public.products
  add column if not exists category text,
  add column if not exists dietary_tags text[] not null default '{}',
  add column if not exists gst_rate numeric(5,2)
    check (gst_rate is null or (gst_rate >= 0 and gst_rate <= 100)),
  add column if not exists menu_published boolean not null default true;

create index if not exists products_org_menu_idx
  on public.products (org_id, active, menu_published, category, name);

-- ---------- POS orders: online-order provenance ----------------------
alter table public.pos_orders
  add column if not exists idempotency_key text,
  add column if not exists order_number text,
  add column if not exists source text not null default 'pos',
  add column if not exists order_type text
    check (order_type is null
      or order_type in ('pickup', 'dine_in', 'delivery')),
  add column if not exists contact_id uuid
    references public.contacts (id) on delete set null,
  add column if not exists invoice_id uuid
    references public.invoices (id) on delete set null,
  add column if not exists payment_status text not null default 'unpaid'
    check (payment_status in ('unpaid', 'pending', 'paid')),
  add column if not exists customer_phone text,
  add column if not exists customer_email text,
  add column if not exists delivery_address text,
  add column if not exists notes text;

create unique index if not exists pos_orders_org_idempotency_uidx
  on public.pos_orders (org_id, idempotency_key)
  where idempotency_key is not null;
create unique index if not exists pos_orders_org_order_number_uidx
  on public.pos_orders (org_id, order_number)
  where order_number is not null;

-- ---------- Appointments: reservation detail -------------------------
alter table public.appointments
  add column if not exists contact_id uuid
    references public.contacts (id) on delete set null,
  add column if not exists party_size integer
    check (party_size is null or (party_size >= 1 and party_size <= 500)),
  add column if not exists occasion text,
  add column if not exists requests text,
  add column if not exists ends_at timestamptz,
  add column if not exists source text not null default 'dashboard',
  add column if not exists idempotency_key text;

create unique index if not exists appointments_org_idempotency_uidx
  on public.appointments (org_id, idempotency_key)
  where idempotency_key is not null;

-- ---------- Leads: full UTM ------------------------------------------
alter table public.leads
  add column if not exists utm_medium text;

-- ---------- Approvals: reservation kind ------------------------------
-- The original inline check has a Postgres-generated name, so find and
-- drop any check constraint on approvals that enumerates the old kinds,
-- then add the widened one under a stable name (same pattern as
-- 20261219180000). Existing rows keep working.
do $$
declare
  c record;
begin
  for c in
    select conname
    from pg_constraint
    where conrelid = 'public.approvals'::regclass
      and contype = 'c'
      and pg_get_constraintdef(oid) ilike '%kind%'
      and pg_get_constraintdef(oid) ilike '%discount%'
  loop
    execute format(
      'alter table public.approvals drop constraint %I', c.conname);
  end loop;
end $$;

do $$
begin
  alter table public.approvals
    add constraint approvals_kind_check
    check (kind in ('discount', 'expense', 'leave', 'reservation', 'other'));
exception
  when duplicate_object then null;
end $$;

-- ---------- QA / audit record for public flow submissions ------------
create table if not exists public.page_flow_submissions (
  id              uuid primary key default gen_random_uuid(),
  org_id          uuid not null references public.organizations (id)
                    on delete cascade,
  page_id         uuid references public.pages (id) on delete set null,
  flow            text not null
                    check (char_length(flow) between 1 and 40),
  idempotency_key text,
  status          text not null default 'received'
                    check (status in ('received', 'processing',
                      'completed', 'partial', 'failed',
                      'duplicate', 'rejected')),
  -- Sanitised summary of what was submitted (never honeypot/tokens).
  payload_summary jsonb not null default '{}'::jsonb,
  -- { contact_id, pos_order_id, invoice_id, lead_id, ... }
  record_ids      jsonb not null default '{}'::jsonb,
  -- { pos_order: '/dashboard/pos?order=...', invoice: '...', ... }
  record_links    jsonb not null default '{}'::jsonb,
  -- [{ step, status: ok|failed|skipped, detail }] — per-step truth.
  steps           jsonb not null default '[]'::jsonb,
  -- [{ kind, to, status: queued|sent|failed|skipped, error? }]
  email_statuses  jsonb not null default '[]'::jsonb,
  error           text,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);

create unique index if not exists page_flow_submissions_idempotency_uidx
  on public.page_flow_submissions (org_id, flow, idempotency_key)
  where idempotency_key is not null;
create index if not exists page_flow_submissions_org_flow_idx
  on public.page_flow_submissions (org_id, flow, created_at desc);

drop trigger if exists page_flow_submissions_updated_at
  on public.page_flow_submissions;
create trigger page_flow_submissions_updated_at before update
  on public.page_flow_submissions
  for each row execute function public.set_updated_at();

alter table public.page_flow_submissions enable row level security;

drop policy if exists page_flow_submissions_select
  on public.page_flow_submissions;
create policy page_flow_submissions_select
  on public.page_flow_submissions
  for select using (public.is_org_member(org_id));
drop policy if exists page_flow_submissions_insert
  on public.page_flow_submissions;
create policy page_flow_submissions_insert
  on public.page_flow_submissions
  for insert with check (public.can_edit_org(org_id));
drop policy if exists page_flow_submissions_update
  on public.page_flow_submissions;
create policy page_flow_submissions_update
  on public.page_flow_submissions
  for update using (public.can_edit_org(org_id))
  with check (public.can_edit_org(org_id));
drop policy if exists page_flow_submissions_delete
  on public.page_flow_submissions;
create policy page_flow_submissions_delete
  on public.page_flow_submissions
  for delete using (public.can_edit_org(org_id));

-- ---------- Grants (table-level, alongside RLS — Dec-18 lesson) ------
revoke all on public.page_flow_submissions from anon;
grant select, insert, update, delete
  on public.page_flow_submissions to authenticated;
grant all on public.page_flow_submissions to service_role;

grant select, insert, update, delete on public.products to authenticated;
grant all on public.products to service_role;
grant select, insert, update, delete on public.pos_orders to authenticated;
grant all on public.pos_orders to service_role;
grant select, insert, update, delete on public.appointments to authenticated;
grant all on public.appointments to service_role;
grant select, insert, update, delete on public.leads to authenticated;
grant all on public.leads to service_role;
grant select, insert, update, delete on public.approvals to authenticated;
grant all on public.approvals to service_role;

-- ---------- Page analytics events (flow 10) ---------------------------
-- DDL exactly as specified in src/lib/page-flows/analytics.ts header.
-- Member-read only; NO anon insert (the server action inserts with the
-- service client after rate limiting).
create table if not exists public.page_flow_events (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  page_id uuid references public.pages(id) on delete set null,
  event_type text not null check (event_type in
    ('page_view','view_menu','add_to_cart','checkout_start',
     'order_paid','form_submit')),
  session_id text, path text, referrer text,
  utm_source text, utm_medium text, utm_campaign text,
  metadata jsonb not null default '{}'::jsonb,
  is_test boolean not null default false,
  created_at timestamptz not null default now()
);

create index if not exists page_flow_events_org_created_idx
  on public.page_flow_events (org_id, created_at desc);
create index if not exists page_flow_events_org_type_created_idx
  on public.page_flow_events (org_id, event_type, created_at desc);
create index if not exists page_flow_events_org_page_created_idx
  on public.page_flow_events (org_id, page_id, created_at desc);

alter table public.page_flow_events enable row level security;

drop policy if exists page_flow_events_select
  on public.page_flow_events;
create policy page_flow_events_select
  on public.page_flow_events
  for select using (public.is_org_member(org_id));

revoke all on public.page_flow_events from anon;
grant select on public.page_flow_events to authenticated;
grant all on public.page_flow_events to service_role;

-- ---------- WhatsApp inbound idempotency support ----------------------
-- provider_message_id already exists (core migration); the webhook
-- checks it before inserting so Meta retries do not duplicate the
-- inbound row / auto-reply. Non-unique index on purpose: the live
-- table may already hold duplicate provider ids from past retries,
-- and a unique index would fail this whole migration on those rows.
create index if not exists whatsapp_messages_provider_message_idx
  on public.whatsapp_messages (provider_message_id)
  where provider_message_id is not null;

-- ---------- Schema audit note (integration gap-closer) ----------------
-- Every other table/column written by src/lib/page-flows/*.ts was
-- checked against all migrations and already exists, including:
-- contacts.custom_values (newsletter_status / newsletter_requested_at
-- / newsletter_confirmed_at / coupon_code are custom_values keys, not
-- columns — no contacts columns needed), audience_segments.filter_json,
-- leads.utm_source/utm_medium/utm_campaign/page_id/custom_values,
-- sequence_enrollments, notes, domain_events.idempotency_key,
-- custom_modules.status, custom_records.environment,
-- whatsapp_conversations.contact_id. page_flow_events above was the
-- only missing table.

notify pgrst, 'reload schema';

select 'YourBizz page-flows migration applied successfully' as status;
