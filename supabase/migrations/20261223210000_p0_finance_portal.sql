-- =====================================================================
-- YourBizz migration — P0-A finance/portal fixes (MASTER_AUDIT §2.2/2.6).
-- Additive + idempotent; existing migrations untouched; safe to re-run.
--
-- 1. invoices.status gains 'partially_paid'. The core check allowed
--    only ('draft','sent','paid','overdue','cancelled'), but
--    recordInvoicePayment (phase2-actions) and the Urbis payment tool
--    write 'partially_paid' for a part-payment: the payment row saved
--    and the invoice update then failed the constraint, half-applying
--    the payment. This widens the check, keeping every old value.
-- 2. expense_claims.requested_by records who submitted a claim so
--    decideExpenseClaim can block self-approval (approvals already
--    has requested_by). Nullable: pre-existing claims have no known
--    submitter and fall back to an employee-email comparison in code.
--
-- No new tables, so no new table GRANTs/RLS are needed: both tables
-- already carry grants + RLS from earlier migrations, and a column
-- inherits the table-level grants. notify reloads the PostgREST
-- schema cache so the new column/constraint are visible immediately.
-- =====================================================================

-- 1. Widen the invoices status check (drop whatever check constraint
--    currently governs status, by definition rather than assumed name,
--    then add the widened one under the conventional name).
do $$
declare
  c record;
begin
  if to_regclass('public.invoices') is not null then
    for c in
      select conname
        from pg_constraint
       where conrelid = 'public.invoices'::regclass
         and contype = 'c'
         and pg_get_constraintdef(oid) like '%status%'
         and pg_get_constraintdef(oid) like '%cancelled%'
    loop
      execute format('alter table public.invoices drop constraint %I', c.conname);
    end loop;
    alter table public.invoices
      add constraint invoices_status_check
      check (status in ('draft', 'sent', 'partially_paid', 'paid',
                        'overdue', 'cancelled'));
  end if;
end $$;

-- 2. Who submitted an expense claim (self-approval block).
alter table public.expense_claims
  add column if not exists requested_by uuid
    references public.profiles (id) on delete set null;
create index if not exists expense_claims_requested_by_idx
  on public.expense_claims (org_id, requested_by);

notify pgrst, 'reload schema';

select 'YourBizz P0-A finance/portal migration applied successfully' as status;
