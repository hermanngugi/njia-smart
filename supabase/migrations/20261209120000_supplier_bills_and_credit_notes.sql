-- Supplier bills (what we owe), bill payments, and credit notes (reduce/cancel an invoice).
-- Bills and credit notes are queued for QuickBooks (Bill, Bill Payment, Credit Memo).

-- ---------------------------------------------------------------- suppliers
create table if not exists public.suppliers (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(trim(name)) > 0),
  kra_pin text,
  email text,
  phone text,
  notes text,
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now()
);
create unique index if not exists suppliers_name_uq on public.suppliers (lower(trim(name)));

create table if not exists public.qbo_vendor_links (
  supplier_id uuid not null references public.suppliers(id) on delete cascade,
  realm_id text not null,
  qbo_vendor_id text not null,
  primary key (supplier_id, realm_id)
);

-- --------------------------------------------------------------------- bills
create table if not exists public.supplier_bills (
  id uuid primary key default gen_random_uuid(),
  bill_number text not null unique default '',
  supplier_id uuid not null references public.suppliers(id),
  supplier_ref text,                       -- the supplier's own invoice number
  bill_date date not null default current_date,
  due_date date not null default current_date,
  category text,
  description text,
  amount numeric(14,2) not null check (amount > 0),
  amount_paid numeric(14,2) not null default 0,
  status text not null default 'open' check (status in ('open','partial','paid')),
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists supplier_bills_supplier_idx on public.supplier_bills (supplier_id);
create index if not exists supplier_bills_due_idx on public.supplier_bills (due_date) where status <> 'paid';

create table if not exists public.supplier_bill_payments (
  id uuid primary key default gen_random_uuid(),
  bill_id uuid not null references public.supplier_bills(id) on delete cascade,
  amount numeric(14,2) not null check (amount > 0),
  payment_date date not null default current_date,
  method text not null default 'bank',
  reference text,
  notes text,
  recorded_by uuid default auth.uid(),
  created_at timestamptz not null default now()
);
create index if not exists supplier_bill_payments_bill_idx on public.supplier_bill_payments (bill_id);

create or replace function public.next_bill_number()
returns text language plpgsql security definer set search_path = public as $$
declare v_year text := to_char((now() at time zone 'Africa/Nairobi')::date, 'YYYY'); v_count integer;
begin
  perform pg_advisory_xact_lock(hashtextextended('bill-number:' || v_year, 0));
  select count(*) + 1 into v_count from public.supplier_bills where bill_number like 'BILL-' || v_year || '-%';
  return 'BILL-' || v_year || '-' || lpad(v_count::text, 4, '0');
end $$;

create or replace function private.tg_bill_defaults()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    if new.bill_number is null or new.bill_number = '' then new.bill_number := public.next_bill_number(); end if;
    new.amount_paid := 0; new.status := 'open';
  else
    new.updated_at := now();
  end if;
  return new;
end $$;

drop trigger if exists trg_bill_defaults on public.supplier_bills;
create trigger trg_bill_defaults before insert or update on public.supplier_bills
  for each row execute function private.tg_bill_defaults();

create or replace function private.tg_bill_payment_check()
returns trigger language plpgsql security definer set search_path = public as $$
declare v_amount numeric; v_paid numeric;
begin
  perform 1 from public.supplier_bills where id = new.bill_id for update;
  select amount into v_amount from public.supplier_bills where id = new.bill_id;
  select coalesce(sum(amount), 0) into v_paid from public.supplier_bill_payments
    where bill_id = new.bill_id and (tg_op = 'INSERT' or id <> new.id);
  if v_paid + new.amount > v_amount then
    raise exception 'Payment of % is more than the % still owing on this bill', new.amount, v_amount - v_paid;
  end if;
  return new;
end $$;
drop trigger if exists trg_bill_payment_check on public.supplier_bill_payments;
create trigger trg_bill_payment_check before insert or update on public.supplier_bill_payments
  for each row execute function private.tg_bill_payment_check();

create or replace function private.tg_bill_recompute()
returns trigger language plpgsql security definer set search_path = public as $$
declare v_bill uuid := coalesce(new.bill_id, old.bill_id); v_paid numeric; v_amount numeric;
begin
  select coalesce(sum(amount), 0) into v_paid from public.supplier_bill_payments where bill_id = v_bill;
  select amount into v_amount from public.supplier_bills where id = v_bill;
  if v_amount is null then return coalesce(new, old); end if;
  update public.supplier_bills
     set amount_paid = v_paid,
         status = case when v_paid >= v_amount then 'paid' when v_paid > 0 then 'partial' else 'open' end
   where id = v_bill;
  return coalesce(new, old);
end $$;
drop trigger if exists trg_bill_recompute on public.supplier_bill_payments;
create trigger trg_bill_recompute after insert or update or delete on public.supplier_bill_payments
  for each row execute function private.tg_bill_recompute();

-- ------------------------------------------------------------- credit notes
create table if not exists public.credit_notes (
  id uuid primary key default gen_random_uuid(),
  credit_number text not null unique,
  invoice_id uuid not null references public.invoices(id),
  client_id uuid not null,
  issue_date date not null default current_date,
  amount numeric(14,2) not null check (amount > 0),
  reason_code text not null check (reason_code in ('wrong_amount','wrong_client','service_cancelled','duplicate','discount','other')),
  reason text not null check (length(trim(reason)) > 0),
  status text not null default 'issued' check (status in ('issued')),
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now()
);
create index if not exists credit_notes_invoice_idx on public.credit_notes (invoice_id);

alter table public.invoices add column if not exists credited numeric(14,2) not null default 0;

create or replace function public.next_credit_note_number()
returns text language plpgsql security definer set search_path = public as $$
declare v_year text := to_char((now() at time zone 'Africa/Nairobi')::date, 'YYYY'); v_count integer;
begin
  perform pg_advisory_xact_lock(hashtextextended('credit-number:' || v_year, 0));
  select count(*) + 1 into v_count from public.credit_notes where credit_number like 'CN-' || v_year || '-%';
  return 'CN-' || v_year || '-' || lpad(v_count::text, 4, '0');
end $$;
revoke all on function public.next_credit_note_number(), public.next_bill_number() from public, anon, authenticated;

-- Credits count against the invoice like payments do.
create or replace function public.recompute_invoice(_invoice_id uuid)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_sub numeric(14,2); v_taxable numeric(14,2); v_rate numeric(5,2); v_vat numeric(14,2);
  v_total numeric(14,2); v_paid numeric(14,2); v_credit numeric(14,2); v_due date; v_status text;
begin
  select coalesce(sum(amount),0),
         coalesce(sum(amount) filter (where coalesce(tax_code,'Standard') = 'Standard'),0)
    into v_sub, v_taxable from public.invoice_items where invoice_id = _invoice_id;
  select vat_rate, due_date, status into v_rate, v_due, v_status from public.invoices where id = _invoice_id;
  v_vat := round(v_taxable * coalesce(v_rate,0) / 100, 2);
  v_total := v_sub + v_vat;
  select coalesce(sum(amount),0) into v_paid from public.payments where invoice_id = _invoice_id;
  select coalesce(sum(amount),0) into v_credit from public.credit_notes where invoice_id = _invoice_id;

  if v_status = 'draft' then
    null;
  elsif v_total > 0 and v_credit >= v_total and v_paid = 0 then
    v_status := 'credited';
  elsif v_total > 0 and v_paid + v_credit >= v_total then
    v_status := 'paid';
  elsif v_paid + v_credit > 0 then
    v_status := 'partial';
  elsif v_due < current_date then
    v_status := 'overdue';
  else
    v_status := coalesce(nullif(nullif(v_status,'paid'),'credited'),'sent');
  end if;

  update public.invoices
     set subtotal = v_sub, vat_amount = v_vat, total = v_total, amount_paid = v_paid,
         credited = v_credit, status = v_status, updated_at = now()
   where id = _invoice_id;
end $$;

create or replace function private.tg_credit_recompute()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  perform public.recompute_invoice(new.invoice_id);
  return new;
end $$;
drop trigger if exists trg_credit_recompute on public.credit_notes;
create trigger trg_credit_recompute after insert on public.credit_notes
  for each row execute function private.tg_credit_recompute();

-- Credit notes are permanent records: no update or delete.
create or replace function private.tg_credit_immutable()
returns trigger language plpgsql as $$
begin raise exception 'Credit notes cannot be changed or deleted'; end $$;
drop trigger if exists trg_credit_immutable on public.credit_notes;
create trigger trg_credit_immutable before update or delete on public.credit_notes
  for each row execute function private.tg_credit_immutable();

create or replace function public.issue_credit_note(
  _invoice_id uuid, _amount numeric, _reason_code text, _reason text
) returns uuid language plpgsql security definer set search_path = public as $$
declare v_inv public.invoices%rowtype; v_open numeric; v_id uuid;
begin
  if auth.uid() is null or not public.is_staff(auth.uid()) then raise exception 'Not allowed'; end if;
  select * into v_inv from public.invoices where id = _invoice_id for update;
  if not found then raise exception 'Invoice not found'; end if;
  if not (public.has_full_module(auth.uid(), 'accounts') or public.is_my_invoice(auth.uid(), _invoice_id)) then
    raise exception 'You are not authorised to credit this invoice';
  end if;
  if not public.can_access_client(v_inv.client_id) then raise exception 'Client is paused or inaccessible'; end if;
  if v_inv.status = 'draft' then raise exception 'A draft invoice can simply be edited or deleted'; end if;
  if coalesce(trim(_reason), '') = '' then raise exception 'Give the reason for this credit note'; end if;
  if _amount is null or _amount <= 0 then raise exception 'Enter a credit amount greater than zero'; end if;
  v_open := v_inv.total - v_inv.amount_paid - v_inv.credited;
  if _amount > v_open then
    raise exception 'The credit (%) is more than the % still unpaid on this invoice. Refund payments separately.', _amount, v_open;
  end if;
  insert into public.credit_notes (credit_number, invoice_id, client_id, amount, reason_code, reason)
  values (public.next_credit_note_number(), _invoice_id, v_inv.client_id, _amount, _reason_code, trim(_reason))
  returning id into v_id;
  return v_id;
end $$;
revoke all on function public.issue_credit_note(uuid, numeric, text, text) from public, anon;
grant execute on function public.issue_credit_note(uuid, numeric, text, text) to authenticated;

-- ------------------------------------------------------------- QuickBooks queue
alter table public.qbo_sync_queue drop constraint if exists qbo_sync_queue_local_type_check;
alter table public.qbo_sync_queue add constraint qbo_sync_queue_local_type_check
  check (local_type = any (array['invoice','payment','expense','topup','bill','bill_payment','credit_note']));
alter table public.qbo_sync_queue add column if not exists extra_qbo_id text;

create or replace function private.qbo_bill_changed()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'DELETE' then perform private.qbo_mark('bill', old.id, 'delete'); return old; end if;
  if tg_op = 'INSERT'
     or (old.bill_number, old.supplier_id, old.supplier_ref, old.bill_date, old.due_date, old.amount, old.description, old.category)
        is distinct from
        (new.bill_number, new.supplier_id, new.supplier_ref, new.bill_date, new.due_date, new.amount, new.description, new.category)
  then perform private.qbo_mark('bill', new.id, 'upsert'); end if;
  return new;
end $$;
drop trigger if exists qbo_push_bill on public.supplier_bills;
create trigger qbo_push_bill after insert or update or delete on public.supplier_bills
  for each row execute function private.qbo_bill_changed();

create or replace function private.qbo_bill_payment_changed()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'DELETE' then perform private.qbo_mark('bill_payment', old.id, 'delete'); return old; end if;
  if tg_op = 'INSERT'
     or (old.amount, old.payment_date, old.method, old.reference) is distinct from
        (new.amount, new.payment_date, new.method, new.reference)
  then perform private.qbo_mark('bill_payment', new.id, 'upsert'); end if;
  return new;
end $$;
drop trigger if exists qbo_push_bill_payment on public.supplier_bill_payments;
create trigger qbo_push_bill_payment after insert or update or delete on public.supplier_bill_payments
  for each row execute function private.qbo_bill_payment_changed();

create or replace function private.qbo_credit_changed()
returns trigger language plpgsql security definer set search_path = public as $$
begin perform private.qbo_mark('credit_note', new.id, 'upsert'); return new; end $$;
drop trigger if exists qbo_push_credit_note on public.credit_notes;
create trigger qbo_push_credit_note after insert on public.credit_notes
  for each row execute function private.qbo_credit_changed();

revoke all on function private.qbo_bill_changed(), private.qbo_bill_payment_changed(),
  private.qbo_credit_changed() from public, anon, authenticated;

-- ------------------------------------------------------------------- security
alter table public.suppliers enable row level security;
alter table public.qbo_vendor_links enable row level security;
alter table public.supplier_bills enable row level security;
alter table public.supplier_bill_payments enable row level security;
alter table public.credit_notes enable row level security;

do $$
declare t text;
begin
  foreach t in array array['suppliers','supplier_bills','supplier_bill_payments'] loop
    execute format('drop policy if exists "%1$s staff select" on public.%1$s', t);
    execute format('drop policy if exists "%1$s accounts insert" on public.%1$s', t);
    execute format('drop policy if exists "%1$s accounts update" on public.%1$s', t);
    execute format('drop policy if exists "%1$s accounts delete" on public.%1$s', t);
    execute format('create policy "%1$s staff select" on public.%1$s for select to authenticated using (public.has_full_module((select auth.uid()), ''accounts''))', t);
    execute format('create policy "%1$s accounts insert" on public.%1$s for insert to authenticated with check (public.has_full_module((select auth.uid()), ''accounts''))', t);
    execute format('create policy "%1$s accounts update" on public.%1$s for update to authenticated using (public.has_full_module((select auth.uid()), ''accounts'')) with check (public.has_full_module((select auth.uid()), ''accounts''))', t);
    execute format('create policy "%1$s accounts delete" on public.%1$s for delete to authenticated using (public.has_full_module((select auth.uid()), ''accounts''))', t);
    execute format('revoke all on public.%I from anon', t);
    execute format('grant select, insert, update, delete on public.%I to authenticated', t);
  end loop;
end $$;

drop policy if exists "credit_notes select" on public.credit_notes;
create policy "credit_notes select" on public.credit_notes for select to authenticated
  using (public.has_full_module((select auth.uid()), 'accounts')
         or public.is_my_invoice((select auth.uid()), invoice_id));
revoke all on public.credit_notes from anon, authenticated;
grant select on public.credit_notes to authenticated;
revoke all on public.qbo_vendor_links from anon, authenticated;
