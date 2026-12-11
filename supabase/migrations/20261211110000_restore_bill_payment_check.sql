-- Restores the payment-approval-aware check after an overlapping migration replaced it, and removes
-- a duplicate bill-level approval (approval lives on supplier_bill_payments). Already applied.
drop trigger if exists trg_bill_approval_guard on public.supplier_bills;
drop function if exists private.tg_bill_approval_guard();
alter table public.supplier_bills drop column if exists approval_status, drop column if exists approved_by,
  drop column if exists approved_at, drop column if exists reject_reason;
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
