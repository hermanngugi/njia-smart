-- Supplier bill payments now need a director/admin to approve them before they
-- count against the bill or go to QuickBooks.
-- Existing and QuickBooks-imported payments are 'approved'. Payments recorded by a
-- signed-in user are forced to 'pending' by the guard below.

alter table public.supplier_bill_payments
  add column if not exists status text not null default 'approved'
    check (status in ('pending','approved','rejected')),
  add column if not exists approved_by uuid references auth.users(id),
  add column if not exists approved_at timestamptz,
  add column if not exists reject_reason text;

create index if not exists supplier_bill_payments_status_idx
  on public.supplier_bill_payments (status) where status = 'pending';

-- Guard: signed-in users cannot self-approve into existence; only admins decide.
create or replace function private.tg_bill_payment_approval()
returns trigger language plpgsql security definer set search_path to 'public' as $$
declare
  uid uuid := auth.uid();
  data_cols text[] := array['status','approved_by','approved_at','reject_reason'];
begin
  if uid is null then return new; end if;  -- service role / imports
  if tg_op = 'INSERT' then
    new.status := 'pending'; new.recorded_by := uid;
    new.approved_by := null; new.approved_at := null; new.reject_reason := null;
    return new;
  end if;
  if old.status <> 'pending' then
    raise exception 'This payment has already been % and can no longer be changed.', old.status;
  end if;
  if new.status <> old.status then
    if not private.is_admin(uid) then
      raise exception 'Only a director or admin can approve or reject a payment.';
    end if;
    if (to_jsonb(new) - data_cols) is distinct from (to_jsonb(old) - data_cols) then
      raise exception 'Amounts and details cannot change while approving.';
    end if;
    if new.status = 'rejected' and coalesce(btrim(new.reject_reason), '') = '' then
      raise exception 'Give a reason when rejecting.';
    end if;
    new.approved_by := uid; new.approved_at := now();
  else
    if old.recorded_by <> uid and not private.is_admin(uid) then
      raise exception 'Only the person who requested this payment can edit it.';
    end if;
    new.recorded_by := old.recorded_by; new.approved_by := null; new.approved_at := null;
  end if;
  return new;
end $$;

drop trigger if exists trg_bill_payment_approval on public.supplier_bill_payments;
create trigger trg_bill_payment_approval before insert or update on public.supplier_bill_payments
  for each row execute function private.tg_bill_payment_approval();
-- Triggers fire alphabetically: approval < check < ... (trg_bill_payment_approval runs before trg_bill_payment_check).

-- Overpay check: pending + approved payments reserve the balance; rejected ones do not.
create or replace function private.tg_bill_payment_check()
returns trigger language plpgsql security definer set search_path to 'public' as $$
declare v_amount numeric; v_paid numeric;
begin
  if new.status = 'rejected' then return new; end if;
  perform 1 from public.supplier_bills where id = new.bill_id for update;
  select amount into v_amount from public.supplier_bills where id = new.bill_id;
  select coalesce(sum(amount), 0) into v_paid from public.supplier_bill_payments
    where bill_id = new.bill_id and status <> 'rejected' and (tg_op = 'INSERT' or id <> new.id);
  if v_paid + new.amount > v_amount then
    raise exception 'Payment of % is more than the % still owing on this bill', new.amount, v_amount - v_paid;
  end if;
  return new;
end $$;

-- Only approved payments count toward the bill.
create or replace function private.tg_bill_recompute()
returns trigger language plpgsql security definer set search_path to 'public' as $$
declare v_bill uuid := coalesce(new.bill_id, old.bill_id); v_paid numeric; v_amount numeric;
begin
  select coalesce(sum(amount), 0) into v_paid from public.supplier_bill_payments
    where bill_id = v_bill and status = 'approved';
  select amount into v_amount from public.supplier_bills where id = v_bill;
  if v_amount is null then return coalesce(new, old); end if;
  update public.supplier_bills
     set amount_paid = v_paid,
         status = case when v_paid >= v_amount then 'paid' when v_paid > 0 then 'partial' else 'open' end
   where id = v_bill;
  return coalesce(new, old);
end $$;

-- QuickBooks: queue only once a payment is approved.
create or replace function private.qbo_bill_payment_changed()
returns trigger language plpgsql security definer set search_path to 'public' as $$
begin
  if coalesce(current_setting('app.qbo_import', true), '') = 'on' then return coalesce(new, old); end if;
  if tg_op = 'DELETE' then
    if old.status = 'approved' then perform private.qbo_mark('bill_payment', old.id, 'delete'); end if;
    return old;
  end if;
  if new.status = 'approved' and (
       tg_op = 'INSERT' or old.status <> 'approved'
       or (old.amount, old.payment_date, old.method, old.reference) is distinct from
          (new.amount, new.payment_date, new.method, new.reference)
     ) then
    perform private.qbo_mark('bill_payment', new.id, 'upsert');
  end if;
  return new;
end $$;

revoke all on function private.tg_bill_payment_approval() from public, anon, authenticated;
