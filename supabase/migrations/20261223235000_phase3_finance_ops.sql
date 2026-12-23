-- =====================================================================
-- YourBizz migration — Phase 3-A finance/ops (docs/audit/finance-ops.md).
-- Additive + idempotent; existing migrations untouched; safe to re-run.
--
-- Books:    journal_entries gains journal_id (lines of one balanced
--           journal share it); vendor_bills gains tds_section,
--           vendor_pan, tds_amount_paise (TDS on ex-GST base, stored);
--           invoice_items gains hsn_code for the GSTR-1 HSN summary.
-- Inventory: products gains cost_price_paise (valuation/COGS/weighted
--           average) + hsn_code.
-- POS:      pos_returns (returns/refunds against a pos_sales bill,
--           restock + refund trail) — new table, grants + RLS below.
-- Bank:     bank_reconciliation_matches (one statement line -> one
--           invoice; unique line fingerprint stops re-runs flipping
--           the same money twice) — new table, grants + RLS below.
-- Code degrades gracefully before this runs (schema-gated inserts
-- retry without the new columns / report the migration hint).
-- =====================================================================

alter table public.journal_entries
  add column if not exists journal_id uuid;
create index if not exists journal_entries_group_idx
  on public.journal_entries (org_id, journal_id);

alter table public.vendor_bills
  add column if not exists tds_section text,
  add column if not exists vendor_pan text,
  add column if not exists tds_amount_paise bigint not null default 0
    check (tds_amount_paise >= 0);

alter table public.invoice_items
  add column if not exists hsn_code text;

alter table public.products
  add column if not exists cost_price_paise bigint not null default 0
    check (cost_price_paise >= 0),
  add column if not exists hsn_code text;

create table if not exists public.pos_returns (
  id            uuid primary key default gen_random_uuid(),
  org_id        uuid not null references public.organizations (id) on delete cascade,
  pos_sale_id   uuid references public.pos_sales (id) on delete set null,
  customer_name text,
  items_json    jsonb not null default '[]'::jsonb,
  refund_paise  bigint not null default 0 check (refund_paise >= 0),
  tax_paise     bigint not null default 0 check (tax_paise >= 0),
  payment_mode  text not null default 'cash'
    check (payment_mode in ('cash', 'upi', 'card', 'khata')),
  reason        text,
  created_at    timestamptz not null default now()
);
create index if not exists pos_returns_org_idx
  on public.pos_returns (org_id, created_at desc);
create index if not exists pos_returns_sale_idx
  on public.pos_returns (pos_sale_id);

create table if not exists public.bank_reconciliation_matches (
  id             uuid primary key default gen_random_uuid(),
  org_id         uuid not null references public.organizations (id) on delete cascade,
  invoice_id     uuid not null references public.invoices (id) on delete cascade,
  statement_date date,
  amount_paise   bigint not null check (amount_paise > 0),
  reference      text,
  -- date|amount|reference fingerprint of the statement line, so the
  -- same pasted statement can never pay a second invoice.
  line_key       text not null,
  created_at     timestamptz not null default now(),
  unique (org_id, line_key)
);
create index if not exists bank_recon_org_idx
  on public.bank_reconciliation_matches (org_id, created_at desc);

-- ---------- RLS + grants for the new tables (Dec 18 lesson: table
-- grants alongside policies, or PostgREST returns 42501) -------------
do $$
declare t text;
begin
  foreach t in array array['pos_returns', 'bank_reconciliation_matches'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon', t);
    execute format('grant select, insert, update, delete on public.%I to authenticated', t);
    execute format('grant all on public.%I to service_role', t);
    execute format('drop policy if exists "%s_select" on public.%I', t, t);
    execute format('create policy "%s_select" on public.%I for select using (public.is_org_member(org_id))', t, t);
    execute format('drop policy if exists "%s_insert" on public.%I', t, t);
    execute format('create policy "%s_insert" on public.%I for insert with check (public.is_org_member(org_id))', t, t);
    execute format('drop policy if exists "%s_update" on public.%I', t, t);
    execute format('create policy "%s_update" on public.%I for update using (public.can_edit_org(org_id) or public.is_org_member(org_id)) with check (public.is_org_member(org_id))', t, t);
    execute format('drop policy if exists "%s_delete" on public.%I', t, t);
    execute format('create policy "%s_delete" on public.%I for delete using (public.can_edit_org(org_id))', t, t);
  end loop;
end $$;

notify pgrst, 'reload schema';

select 'YourBizz phase3 finance/ops migration applied successfully' as status;
