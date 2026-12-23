-- Billing atomicity: one transaction for payment ledger + entitlement.
--
-- Before this migration activatePlan() inserted the payments row, then
-- upserted subscriptions / updated organizations / inserted audit as
-- separate unchecked calls. Any failure after the ledger insert left
-- a captured payment with an inactive subscription, and every retry
-- hit the unique payment id and returned "already applied" — the
-- customer paid and never got the plan, with no recovery path.
--
-- activate_paid_plan() does all four writes in one transaction,
-- idempotent by razorpay_payment_id:
--   * new payment            -> record + activate + audit, returns true
--   * duplicate, applied     -> reconcile subscription id / period end
--                               only, returns false (never re-extends,
--                               never un-cancels)
--   * duplicate, NOT applied -> legacy partial activation: finishes
--     (entitlement_applied_at   the entitlement from the payment's own
--      is null)                 created_at, so an expired replay can
--                               never resurrect a plan; superseded by
--                               a newer payment -> no-op
--   * same payment id but different org/plan/amount/currency
--                            -> raises payment_mismatch (replay attack)
--
-- Also: downgrade_expired_subscription() (cron downgrade under row
-- locks, so a renewal landing mid-cron can never be overwritten) and
-- record_invoice_link_payment() (payment-link ledger + invoice update
-- atomically, duplicate webhooks cannot double-count partials).
-- All three are service_role-only.

alter table public.payments
  add column if not exists entitlement_applied_at timestamptz;

-- Razorpay invoice-link payments get reference 'razorpay:<payment_id>';
-- the partial unique index makes webhook replays idempotent without
-- constraining free-text manual references.
create unique index if not exists invoice_payments_razorpay_ref_uidx
  on public.invoice_payments (reference)
  where reference like 'razorpay:%';

create or replace function public.activate_paid_plan(
  p_org_id uuid,
  p_plan text,
  p_payment_id text,
  p_order_id text,
  p_amount_paise bigint,
  p_currency text,
  p_period_days integer,
  p_current_period_end timestamptz default null,
  p_razorpay_subscription_id text default null
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_org_plan text;
  v_sub record;
  v_payment record;
  v_is_new boolean := false;
  v_base timestamptz := now();
  v_end timestamptz;
begin
  if p_plan not in ('starter', 'growth', 'scale') then
    raise exception 'payment_mismatch: unknown plan %', p_plan;
  end if;
  if p_currency is distinct from 'INR' or p_amount_paise is null or p_amount_paise <= 0 then
    raise exception 'payment_mismatch: bad amount/currency';
  end if;
  if p_payment_id is null or p_payment_id = '' then
    raise exception 'payment_mismatch: missing payment id';
  end if;
  if p_period_days not in (30, 365) then
    raise exception 'payment_mismatch: bad period';
  end if;

  -- Lock org then subscription (consistent order everywhere) so a
  -- concurrent webhook + checkout-verify + cron downgrade serialise.
  select plan into v_org_plan
    from public.organizations where id = p_org_id for update;
  if not found then
    raise exception 'payment_mismatch: workspace not found';
  end if;
  select * into v_sub
    from public.subscriptions where org_id = p_org_id for update;

  insert into public.payments
    (org_id, plan, amount_paise, currency, razorpay_order_id, razorpay_payment_id, status)
  values
    (p_org_id, p_plan, p_amount_paise, 'INR', p_order_id, p_payment_id, 'captured')
  on conflict (razorpay_payment_id) do nothing
  returning * into v_payment;

  if v_payment.id is not null then
    v_is_new := true;
  else
    select * into v_payment
      from public.payments
     where razorpay_payment_id = p_payment_id
     for update;
    if v_payment.org_id <> p_org_id
       or v_payment.plan <> p_plan
       or v_payment.amount_paise <> p_amount_paise
       or v_payment.currency <> 'INR' then
      raise exception 'payment_mismatch: payment already recorded for a different workspace/plan/amount';
    end if;
    v_base := v_payment.created_at;

    if v_payment.entitlement_applied_at is not null then
      -- Already applied. Reconcile only facts a racing first writer
      -- could not know (subscription id, authoritative period end);
      -- never touch status/cancel flags, so a replay after the user
      -- cancelled cannot un-cancel.
      if v_sub.id is not null and v_sub.plan = p_plan and v_sub.status = 'active' then
        update public.subscriptions
           set razorpay_subscription_id =
                 coalesce(p_razorpay_subscription_id, razorpay_subscription_id),
               current_period_end = greatest(
                 current_period_end,
                 coalesce(p_current_period_end, current_period_end))
         where org_id = p_org_id;
      end if;
      return false;
    end if;

    -- Legacy partial activation (ledger row, entitlement missing).
    -- A newer payment for this workspace supersedes this one.
    if exists (
      select 1 from public.payments
       where org_id = p_org_id and created_at > v_payment.created_at
    ) then
      update public.payments set entitlement_applied_at = now()
       where id = v_payment.id;
      return false;
    end if;
    -- Already fully applied by the old code (it just never marked it).
    if v_org_plan = p_plan
       and v_sub.id is not null and v_sub.plan = p_plan
       and v_sub.current_period_end is not null
       and v_sub.current_period_end >=
             coalesce(p_current_period_end,
                      v_payment.created_at + make_interval(days => p_period_days))
             - interval '2 days' then
      update public.payments set entitlement_applied_at = now()
       where id = v_payment.id;
      if p_razorpay_subscription_id is not null and v_sub.status = 'active' then
        update public.subscriptions
           set razorpay_subscription_id = p_razorpay_subscription_id
         where org_id = p_org_id;
      end if;
      return false;
    end if;
  end if;

  v_end := coalesce(p_current_period_end,
                    v_base + make_interval(days => p_period_days));

  if v_is_new and p_current_period_end is null
     and v_sub.id is not null and v_sub.status = 'active'
     and v_sub.plan = p_plan
     and v_sub.current_period_end is not null
     and v_sub.current_period_end > now() then
    -- Early same-plan renewal extends from the paid-through date
    -- instead of silently eating the remaining days.
    v_end := v_sub.current_period_end + make_interval(days => p_period_days);
  end if;

  if p_current_period_end is not null
     and v_sub.id is not null and v_sub.status = 'active'
     and v_sub.current_period_end is not null
     and v_sub.current_period_end > v_end then
    if v_sub.plan = p_plan then
      v_end := v_sub.current_period_end; -- out-of-order charge: never shorten
    else
      -- Stale subscription charge for a plan the workspace has moved
      -- past: record the money, do not clobber the newer entitlement.
      update public.payments set entitlement_applied_at = now()
       where id = v_payment.id;
      return false;
    end if;
  end if;

  if v_end <= now() then
    -- Period already over (very late replay): record, never resurrect.
    update public.payments set entitlement_applied_at = now()
     where id = v_payment.id;
    return false;
  end if;

  insert into public.subscriptions
    (org_id, plan, status, current_period_end, razorpay_subscription_id, cancel_at_period_end)
  values
    (p_org_id, p_plan, 'active', v_end, p_razorpay_subscription_id, false)
  on conflict (org_id) do update
    set plan = excluded.plan,
        status = 'active',
        current_period_end = excluded.current_period_end,
        razorpay_subscription_id = coalesce(
          excluded.razorpay_subscription_id, public.subscriptions.razorpay_subscription_id),
        cancel_at_period_end = case
          when excluded.razorpay_subscription_id is not null then false
          else public.subscriptions.cancel_at_period_end end;

  update public.organizations set plan = p_plan where id = p_org_id;

  update public.payments set entitlement_applied_at = now()
   where id = v_payment.id;

  insert into public.audit_events (org_id, actor_id, action, target_type, detail)
  values (p_org_id, null, 'billing.plan_changed', 'subscription',
          jsonb_build_object('plan', p_plan, 'payment_id', p_payment_id,
                             'amount_paise', p_amount_paise,
                             'recovered', not v_is_new));
  return true;
end;
$$;

create or replace function public.downgrade_expired_subscription(p_org_id uuid)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_org_plan text;
  v_sub record;
begin
  select plan into v_org_plan
    from public.organizations where id = p_org_id for update;
  if not found then return false; end if;
  select * into v_sub
    from public.subscriptions where org_id = p_org_id for update;
  if v_sub.id is null or v_sub.plan = 'free'
     or v_sub.current_period_end is null
     or v_sub.current_period_end >= now() then
    return false; -- renewed (or never paid) since the cron read it
  end if;
  if v_org_plan <> v_sub.plan and v_org_plan <> 'free' then
    return false; -- divergent legacy state: leave for activation recovery
  end if;
  update public.subscriptions
     set plan = 'free', status = 'cancelled', cancel_at_period_end = true
   where org_id = p_org_id;
  -- Clamp any trial end left in the future (e.g. coupon redeemed
  -- while paid) so downgrading cannot resurrect Growth trial limits.
  update public.organizations
     set plan = 'free', trial_ends_at = least(trial_ends_at, now())
   where id = p_org_id;
  return true;
end;
$$;

create or replace function public.record_invoice_link_payment(
  p_org_id uuid,
  p_invoice_id uuid,
  p_payment_id text,
  p_amount_paise bigint,
  p_currency text
)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_invoice record;
  v_inserted uuid;
  v_new_paid bigint;
begin
  if p_currency is distinct from 'INR' or p_amount_paise is null or p_amount_paise <= 0
     or p_payment_id is null or p_payment_id = '' then
    return 'invalid';
  end if;
  select * into v_invoice
    from public.invoices
   where id = p_invoice_id and org_id = p_org_id
   for update;
  if not found then return 'not_found'; end if;

  insert into public.invoice_payments
    (org_id, invoice_id, amount_paise, method, reference)
  values
    (p_org_id, p_invoice_id, p_amount_paise, 'razorpay', 'razorpay:' || p_payment_id)
  on conflict (reference) where reference like 'razorpay:%' do nothing
  returning id into v_inserted;
  if v_inserted is null then return 'duplicate'; end if;

  if v_invoice.status = 'cancelled' then
    -- Money was taken for a cancelled invoice: ledger it for refund
    -- handling, never resurrect the invoice as paid.
    insert into public.audit_events (org_id, actor_id, action, target_type, target_id, detail)
    values (p_org_id, null, 'invoice.paid_via_link_cancelled', 'invoice', p_invoice_id,
            jsonb_build_object('payment_id', p_payment_id, 'amount_paise', p_amount_paise));
    return 'cancelled';
  end if;

  v_new_paid := least(v_invoice.total_paise,
                      coalesce(v_invoice.amount_paid_paise, 0) + p_amount_paise);
  update public.invoices
     set amount_paid_paise = v_new_paid,
         status = case when v_new_paid >= total_paise then 'paid' else status end,
         paid_at = case when v_new_paid >= total_paise
                        then coalesce(paid_at, now()) else paid_at end
   where id = p_invoice_id and org_id = p_org_id;

  insert into public.audit_events (org_id, actor_id, action, target_type, target_id, detail)
  values (p_org_id, null, 'invoice.paid_via_link', 'invoice', p_invoice_id,
          jsonb_build_object('payment_id', p_payment_id, 'amount_paise', p_amount_paise,
                             'fully_paid', v_new_paid >= v_invoice.total_paise));
  return case when v_new_paid >= v_invoice.total_paise then 'paid' else 'partial' end;
end;
$$;

revoke all on function public.activate_paid_plan(uuid, text, text, text, bigint, text, integer, timestamptz, text)
  from public, anon, authenticated;
grant execute on function public.activate_paid_plan(uuid, text, text, text, bigint, text, integer, timestamptz, text)
  to service_role;
revoke all on function public.downgrade_expired_subscription(uuid)
  from public, anon, authenticated;
grant execute on function public.downgrade_expired_subscription(uuid) to service_role;
revoke all on function public.record_invoice_link_payment(uuid, uuid, text, bigint, text)
  from public, anon, authenticated;
grant execute on function public.record_invoice_link_payment(uuid, uuid, text, bigint, text)
  to service_role;

notify pgrst, 'reload schema';
