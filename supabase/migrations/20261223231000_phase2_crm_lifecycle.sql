-- Phase 2-A CRM lifecycle: canonical customer FK linking,
-- lead→deal trace, cadence stop-on-reply (audit crm-sales R4/R7,
-- S3/S4, T4/T5). Additive only; no existing migration is modified.
-- Idempotent and safe to re-run. Code degrades gracefully before
-- this is applied (resolver in src/lib/crm-lifecycle.ts, enrollment
-- FK insert + stopped status fall back to the old shapes).
--
-- 1. Missing FK columns: deals.lead_id (was deals.source='lead:<id>'
--    text), lead_id on invoices/quotes/cases, account_id+lead_id on
--    appointments/pos_orders, contact/account/lead + customer
--    email/phone on pos_sales (was customer_name only).
-- 2. sequence_enrollments: enrolled_by (cadence tasks go to the
--    enrolling rep, not the workspace owner), stopped_at +
--    stop_reason, status widened with 'stopped' for stop-on-reply.
-- 3. email_logs: direction (inbound replies are recorded too) +
--    contact_id/lead_id canonical links beside related_*.
-- 4. Backfill by email (then phone suffix for appointments/POS)
--    strictly within the same org, filling NULLs only — explicit
--    links are never overwritten, name-only rows are never guessed.
-- 5. BEFORE INSERT/UPDATE trigger fills null customer links at
--    every creation door (UI, Urbis, workflows, API, public forms)
--    and drops forged cross-org FK ids, so no door can create an
--    unlinked or cross-tenant-linked customer record again.

-- ---------- 1) Missing FK columns ----------
alter table public.deals
  add column if not exists lead_id uuid
    references public.leads (id) on delete set null;
alter table public.invoices
  add column if not exists lead_id uuid
    references public.leads (id) on delete set null;
alter table public.quotes
  add column if not exists lead_id uuid
    references public.leads (id) on delete set null;
alter table public.cases
  add column if not exists lead_id uuid
    references public.leads (id) on delete set null;
alter table public.appointments
  add column if not exists account_id uuid
    references public.accounts (id) on delete set null,
  add column if not exists lead_id uuid
    references public.leads (id) on delete set null;
alter table public.pos_orders
  add column if not exists account_id uuid
    references public.accounts (id) on delete set null,
  add column if not exists lead_id uuid
    references public.leads (id) on delete set null;
alter table public.pos_sales
  add column if not exists contact_id uuid
    references public.contacts (id) on delete set null,
  add column if not exists account_id uuid
    references public.accounts (id) on delete set null,
  add column if not exists lead_id uuid
    references public.leads (id) on delete set null,
  add column if not exists customer_email text,
  add column if not exists customer_phone text;

create index if not exists deals_org_lead_idx
  on public.deals (org_id, lead_id) where lead_id is not null;
create index if not exists invoices_org_contact_idx
  on public.invoices (org_id, contact_id) where contact_id is not null;
create index if not exists invoices_org_lead_idx
  on public.invoices (org_id, lead_id) where lead_id is not null;
create index if not exists quotes_org_contact_idx
  on public.quotes (org_id, contact_id) where contact_id is not null;
create index if not exists quotes_org_lead_idx
  on public.quotes (org_id, lead_id) where lead_id is not null;
create index if not exists cases_org_contact_idx
  on public.cases (org_id, contact_id) where contact_id is not null;
create index if not exists cases_org_lead_idx
  on public.cases (org_id, lead_id) where lead_id is not null;
create index if not exists appointments_org_contact_idx
  on public.appointments (org_id, contact_id) where contact_id is not null;
create index if not exists appointments_org_lead_idx
  on public.appointments (org_id, lead_id) where lead_id is not null;
create index if not exists pos_orders_org_contact_idx
  on public.pos_orders (org_id, contact_id) where contact_id is not null;
create index if not exists pos_sales_org_contact_idx
  on public.pos_sales (org_id, contact_id) where contact_id is not null;

-- ---------- 2) Cadence enrollment: owner + stop-on-reply ----------
alter table public.sequence_enrollments
  add column if not exists enrolled_by uuid
    references public.profiles (id) on delete set null,
  add column if not exists stopped_at timestamptz,
  add column if not exists stop_reason text
    check (stop_reason is null or stop_reason in
      ('replied_email', 'replied_whatsapp', 'manual', 'unsubscribed'));
create index if not exists sequence_enrollments_lead_idx
  on public.sequence_enrollments (org_id, lead_id) where lead_id is not null;
create index if not exists sequence_enrollments_contact_idx
  on public.sequence_enrollments (org_id, contact_id)
  where contact_id is not null;
create index if not exists sequence_enrollments_email_idx
  on public.sequence_enrollments (org_id, lower(email));

do $$
begin
  alter table public.sequence_enrollments
    drop constraint if exists sequence_enrollments_status_check;
  alter table public.sequence_enrollments
    add constraint sequence_enrollments_status_check check (status in
      ('active', 'completed', 'unsubscribed', 'paused', 'stopped'));
exception when others then
  null; -- never block the migration on constraint naming differences
end $$;

-- ---------- 3) Email activity canonical links ----------
alter table public.email_logs
  add column if not exists direction text not null default 'outbound'
    check (direction in ('outbound', 'inbound')),
  add column if not exists contact_id uuid
    references public.contacts (id) on delete set null,
  add column if not exists lead_id uuid
    references public.leads (id) on delete set null;
create index if not exists email_logs_org_contact_idx
  on public.email_logs (org_id, contact_id, created_at desc)
  where contact_id is not null;
create index if not exists email_logs_org_lead_idx
  on public.email_logs (org_id, lead_id, created_at desc)
  where lead_id is not null;
create index if not exists email_logs_org_to_idx
  on public.email_logs (org_id, lower(to_email), created_at desc);

-- ---------- 4) Backfill (same org only, NULLs only) ----------
-- Deals: legacy source marker → real FK, then converted links.
update public.deals d
set lead_id = substring(d.source from 6)::uuid
from public.leads l
where d.lead_id is null
  and d.source ~ '^lead:[0-9a-fA-F-]{36}$'
  and l.id = substring(d.source from 6)::uuid
  and l.org_id = d.org_id;
update public.deals d
set contact_id = coalesce(d.contact_id, l.converted_contact_id),
    account_id = coalesce(d.account_id, l.converted_account_id)
from public.leads l
where d.lead_id = l.id and l.org_id = d.org_id
  and (d.contact_id is null or d.account_id is null);

-- Email-carrying customer records → contact/account/lead.
-- (One statement per table: email column names differ.)
update public.invoices i
set contact_id = coalesce(i.contact_id, c.id),
    account_id = coalesce(i.account_id, c.account_id)
from public.contacts c
where c.org_id = i.org_id
  and i.customer_email is not null and i.customer_email <> ''
  and lower(c.email) = lower(i.customer_email)
  and (i.contact_id is null or i.account_id is null);
update public.invoices i
set lead_id = l.id,
    contact_id = coalesce(i.contact_id, l.converted_contact_id),
    account_id = coalesce(i.account_id, l.converted_account_id)
from public.leads l
where i.lead_id is null and l.org_id = i.org_id
  and i.customer_email is not null and i.customer_email <> ''
  and lower(l.email) = lower(i.customer_email);

update public.quotes q
set contact_id = coalesce(q.contact_id, c.id),
    account_id = coalesce(q.account_id, c.account_id)
from public.contacts c
where c.org_id = q.org_id
  and q.customer_email is not null and q.customer_email <> ''
  and lower(c.email) = lower(q.customer_email)
  and (q.contact_id is null or q.account_id is null);
update public.quotes q
set lead_id = l.id,
    contact_id = coalesce(q.contact_id, l.converted_contact_id),
    account_id = coalesce(q.account_id, l.converted_account_id)
from public.leads l
where q.lead_id is null and l.org_id = q.org_id
  and q.customer_email is not null and q.customer_email <> ''
  and lower(l.email) = lower(q.customer_email);
-- Quote inherits its deal's customer when it has none of its own.
update public.quotes q
set contact_id = coalesce(q.contact_id, d.contact_id),
    account_id = coalesce(q.account_id, d.account_id),
    lead_id = coalesce(q.lead_id, d.lead_id)
from public.deals d
where q.deal_id = d.id and d.org_id = q.org_id
  and (q.contact_id is null or q.account_id is null or q.lead_id is null);
-- Invoice inherits its quote's customer likewise.
update public.invoices i
set contact_id = coalesce(i.contact_id, q.contact_id),
    account_id = coalesce(i.account_id, q.account_id),
    lead_id = coalesce(i.lead_id, q.lead_id)
from public.quotes q
where i.quote_id = q.id and q.org_id = i.org_id
  and (i.contact_id is null or i.account_id is null or i.lead_id is null);

update public.cases cs
set contact_id = coalesce(cs.contact_id, c.id),
    account_id = coalesce(cs.account_id, c.account_id)
from public.contacts c
where c.org_id = cs.org_id
  and cs.customer_email is not null and cs.customer_email <> ''
  and lower(c.email) = lower(cs.customer_email)
  and (cs.contact_id is null or cs.account_id is null);
update public.cases cs
set lead_id = l.id,
    contact_id = coalesce(cs.contact_id, l.converted_contact_id),
    account_id = coalesce(cs.account_id, l.converted_account_id)
from public.leads l
where cs.lead_id is null and l.org_id = cs.org_id
  and cs.customer_email is not null and cs.customer_email <> ''
  and lower(l.email) = lower(cs.customer_email);

update public.appointments a
set contact_id = coalesce(a.contact_id, c.id),
    account_id = coalesce(a.account_id, c.account_id)
from public.contacts c
where c.org_id = a.org_id
  and ((a.email is not null and a.email <> ''
        and lower(c.email) = lower(a.email))
       or (a.phone is not null
           and length(regexp_replace(a.phone, '\D', '', 'g')) >= 7
           and right(regexp_replace(c.phone, '\D', '', 'g'), 10)
               = right(regexp_replace(a.phone, '\D', '', 'g'), 10)))
  and (a.contact_id is null or a.account_id is null);
update public.appointments a
set lead_id = l.id,
    contact_id = coalesce(a.contact_id, l.converted_contact_id),
    account_id = coalesce(a.account_id, l.converted_account_id)
from public.leads l
where a.lead_id is null and l.org_id = a.org_id
  and ((a.email is not null and a.email <> ''
        and lower(l.email) = lower(a.email))
       or (a.phone is not null
           and length(regexp_replace(a.phone, '\D', '', 'g')) >= 7
           and right(regexp_replace(l.phone, '\D', '', 'g'), 10)
               = right(regexp_replace(a.phone, '\D', '', 'g'), 10)));

update public.pos_orders p
set contact_id = coalesce(p.contact_id, c.id),
    account_id = coalesce(p.account_id, c.account_id)
from public.contacts c
where c.org_id = p.org_id
  and ((p.customer_email is not null and p.customer_email <> ''
        and lower(c.email) = lower(p.customer_email))
       or (p.customer_phone is not null
           and length(regexp_replace(p.customer_phone, '\D', '', 'g')) >= 7
           and right(regexp_replace(c.phone, '\D', '', 'g'), 10)
               = right(regexp_replace(p.customer_phone, '\D', '', 'g'), 10)))
  and (p.contact_id is null or p.account_id is null);
update public.pos_orders p
set lead_id = l.id,
    contact_id = coalesce(p.contact_id, l.converted_contact_id),
    account_id = coalesce(p.account_id, l.converted_account_id)
from public.leads l
where p.lead_id is null and l.org_id = p.org_id
  and p.customer_email is not null and p.customer_email <> ''
  and lower(l.email) = lower(p.customer_email);
-- Account from an already-linked contact (all POS/appointment rows).
update public.pos_orders p
set account_id = c.account_id
from public.contacts c
where p.account_id is null and p.contact_id = c.id and c.org_id = p.org_id;
update public.appointments a
set account_id = c.account_id
from public.contacts c
where a.account_id is null and a.contact_id = c.id and c.org_id = a.org_id;
update public.pos_sales p
set account_id = c.account_id
from public.contacts c
where p.account_id is null and p.contact_id = c.id and c.org_id = p.org_id;

-- Cadence enrollments: free-typed email → record FKs.
update public.sequence_enrollments e
set contact_id = c.id
from public.contacts c
where e.contact_id is null and c.org_id = e.org_id
  and lower(c.email) = lower(e.email);
update public.sequence_enrollments e
set lead_id = l.id,
    contact_id = coalesce(e.contact_id, l.converted_contact_id)
from public.leads l
where e.lead_id is null and l.org_id = e.org_id
  and lower(l.email) = lower(e.email);

-- Email logs: related_* first, then recipient email.
update public.email_logs e
set contact_id = e.related_id
where e.contact_id is null and e.related_type = 'contact'
  and exists (select 1 from public.contacts c
              where c.id = e.related_id and c.org_id = e.org_id);
update public.email_logs e
set lead_id = e.related_id
where e.lead_id is null and e.related_type = 'lead'
  and exists (select 1 from public.leads l
              where l.id = e.related_id and l.org_id = e.org_id);
update public.email_logs e
set contact_id = c.id
from public.contacts c
where e.contact_id is null and c.org_id = e.org_id
  and lower(c.email) = lower(e.to_email);
update public.email_logs e
set lead_id = l.id
from public.leads l
where e.lead_id is null and l.org_id = e.org_id
  and lower(l.email) = lower(e.to_email);

-- ---------- 5) Canonical-link trigger (every door) ----------
-- Fills NULL contact/account/lead from the row's customer email /
-- phone inside the same org; validates explicit FK ids belong to
-- the row's org (a forged cross-org id is dropped, never linked).
-- Explicit in-org links are never overwritten. SECURITY DEFINER so
-- matching works under RLS; it only writes ids into the row the
-- caller is already writing, matched strictly within that org.
create or replace function public.link_customer_record()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  j jsonb := to_jsonb(new);
  v_org uuid := (j ->> 'org_id')::uuid;
  v_email text := lower(trim(coalesce(
    j ->> 'customer_email', j ->> 'email', j ->> 'to_email', '')));
  v_phone text := coalesce(
    j ->> 'customer_phone', j ->> 'phone', '');
  v_suffix text := case
    when length(regexp_replace(v_phone, '\D', '', 'g')) >= 7
    then right(regexp_replace(v_phone, '\D', '', 'g'), 10)
    else '' end;
  v_contact uuid := nullif(j ->> 'contact_id', '')::uuid;
  v_account uuid := nullif(j ->> 'account_id', '')::uuid;
  v_lead uuid := nullif(j ->> 'lead_id', '')::uuid;
  v_contact_account uuid;
  v_converted_contact uuid;
  v_converted_account uuid;
begin
  if v_org is null then
    return new;
  end if;

  -- Deals born from qualify carry the legacy text marker.
  if v_lead is null and (j ->> 'source') ~ '^lead:[0-9a-fA-F-]{36}$' then
    v_lead := substring(j ->> 'source' from 6)::uuid;
  end if;

  -- Validate explicit ids against this org; drop cross-org ids.
  if v_contact is not null then
    select c.account_id into v_contact_account
    from public.contacts c
    where c.id = v_contact and c.org_id = v_org;
    if not found then
      v_contact := null;
      v_contact_account := null;
    end if;
  end if;
  if v_account is not null and not exists (
    select 1 from public.accounts a
    where a.id = v_account and a.org_id = v_org
  ) then
    v_account := null;
  end if;
  if v_lead is not null then
    select l.converted_contact_id, l.converted_account_id
      into v_converted_contact, v_converted_account
    from public.leads l
    where l.id = v_lead and l.org_id = v_org;
    if not found then
      v_lead := null;
    end if;
  end if;

  -- Resolve the lead by email, then phone suffix.
  if v_lead is null and v_email <> '' then
    select l.id, l.converted_contact_id, l.converted_account_id
      into v_lead, v_converted_contact, v_converted_account
    from public.leads l
    where l.org_id = v_org and lower(l.email) = v_email
    limit 1;
  end if;
  if v_lead is null and v_suffix <> '' then
    select l.id, l.converted_contact_id, l.converted_account_id
      into v_lead, v_converted_contact, v_converted_account
    from public.leads l
    where l.org_id = v_org and l.phone is not null
      and right(regexp_replace(l.phone, '\D', '', 'g'), 10) = v_suffix
    limit 1;
  end if;

  -- Resolve the contact by email, then phone, then conversion.
  if v_contact is null and v_email <> '' then
    select c.id, c.account_id into v_contact, v_contact_account
    from public.contacts c
    where c.org_id = v_org and lower(c.email) = v_email
    limit 1;
  end if;
  if v_contact is null and v_suffix <> '' then
    select c.id, c.account_id into v_contact, v_contact_account
    from public.contacts c
    where c.org_id = v_org and c.phone is not null
      and right(regexp_replace(c.phone, '\D', '', 'g'), 10) = v_suffix
    limit 1;
  end if;
  if v_contact is null and v_converted_contact is not null then
    v_contact := v_converted_contact;
  end if;
  if v_account is null then
    v_account := coalesce(v_contact_account, v_converted_account);
  end if;

  -- Write back only columns this table actually has.
  if j ? 'contact_id' then
    j := jsonb_set(j, '{contact_id}',
      coalesce(to_jsonb(v_contact), 'null'::jsonb));
  end if;
  if j ? 'account_id' then
    j := jsonb_set(j, '{account_id}',
      coalesce(to_jsonb(v_account), 'null'::jsonb));
  end if;
  if j ? 'lead_id' then
    j := jsonb_set(j, '{lead_id}',
      coalesce(to_jsonb(v_lead), 'null'::jsonb));
  end if;
  return jsonb_populate_record(new, j);
end;
$$;

revoke all on function public.link_customer_record() from public, anon;

do $$
declare
  t text;
begin
  foreach t in array array[
    'deals', 'invoices', 'quotes', 'cases', 'appointments',
    'pos_orders', 'pos_sales', 'sequence_enrollments', 'email_logs'
  ] loop
    execute format(
      'drop trigger if exists %I on public.%I',
      t || '_link_customer', t);
    execute format(
      'create trigger %I before insert or update on public.%I '
      'for each row execute function public.link_customer_record()',
      t || '_link_customer', t);
  end loop;
end $$;

-- Grants: no new tables; re-assert access on the tables whose
-- columns this migration adds (RLS policies unchanged).
grant select, insert, update, delete on public.deals to authenticated;
grant select, insert, update, delete on public.invoices to authenticated;
grant select, insert, update, delete on public.quotes to authenticated;
grant select, insert, update, delete on public.cases to authenticated;
grant select, insert, update, delete on public.appointments to authenticated;
grant select, insert, update, delete on public.pos_orders to authenticated;
grant select, insert, update, delete on public.pos_sales to authenticated;
grant select, insert, update, delete
  on public.sequence_enrollments to authenticated;
grant select, insert, update on public.email_logs to authenticated;
grant all on public.deals to service_role;
grant all on public.invoices to service_role;
grant all on public.quotes to service_role;
grant all on public.cases to service_role;
grant all on public.appointments to service_role;
grant all on public.pos_orders to service_role;
grant all on public.pos_sales to service_role;
grant all on public.sequence_enrollments to service_role;
grant all on public.email_logs to service_role;

notify pgrst, 'reload schema';

select 'YourBizz Phase 2 CRM lifecycle migration applied successfully'
  as status;
