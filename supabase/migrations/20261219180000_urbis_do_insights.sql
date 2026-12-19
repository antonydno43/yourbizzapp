-- =====================================================================
-- YourBizz migration — Phase 6 Urbis Do/Insights breadth (additive).
--
-- Purchase orders gain a real 'draft' status so Urbis can draft a PO
-- without pretending it was ordered (existing statuses ordered /
-- received / cancelled keep working; no rows are rewritten), plus a
-- provenance column the Setup page can probe honestly.
-- Existing migrations untouched; safe to re-run.
-- =====================================================================

alter table public.purchase_orders
  add column if not exists source text;

-- Widen the status check to include 'draft'. The original inline
-- check has a Postgres-generated name, so find and drop any check
-- constraint on this table that enumerates the old statuses, then
-- add the widened one under a stable name.
do $$
declare
  c record;
begin
  for c in
    select conname
    from pg_constraint
    where conrelid = 'public.purchase_orders'::regclass
      and contype = 'c'
      and pg_get_constraintdef(oid) ilike '%status%'
      and pg_get_constraintdef(oid) ilike '%ordered%'
  loop
    execute format(
      'alter table public.purchase_orders drop constraint %I', c.conname);
  end loop;
end $$;

do $$
begin
  alter table public.purchase_orders
    add constraint purchase_orders_status_check
    check (status in ('draft', 'ordered', 'received', 'cancelled'));
exception
  when duplicate_object then null;
end $$;

-- Table-level grants alongside RLS (existing policies unchanged).
grant select, insert, update, delete
  on public.purchase_orders to authenticated;
grant all on public.purchase_orders to service_role;

notify pgrst, 'reload schema';
