-- Two-way sync for supplier bills, bill payments and credit notes: records entered directly in
-- QuickBooks can be brought into Njia Smart without being pushed straight back.

-- The push triggers ignore changes made by the QuickBooks import (app.qbo_import = 'on').
create or replace function private.qbo_bill_changed()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if coalesce(current_setting('app.qbo_import', true), '') = 'on' then return coalesce(new, old); end if;
  if tg_op = 'DELETE' then perform private.qbo_mark('bill', old.id, 'delete'); return old; end if;
  if tg_op = 'INSERT'
     or (old.bill_number, old.supplier_id, old.supplier_ref, old.bill_date, old.due_date, old.amount, old.description, old.category)
        is distinct from
        (new.bill_number, new.supplier_id, new.supplier_ref, new.bill_date, new.due_date, new.amount, new.description, new.category)
  then perform private.qbo_mark('bill', new.id, 'upsert'); end if;
  return new;
end $$;

create or replace function private.qbo_bill_payment_changed()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if coalesce(current_setting('app.qbo_import', true), '') = 'on' then return coalesce(new, old); end if;
  if tg_op = 'DELETE' then perform private.qbo_mark('bill_payment', old.id, 'delete'); return old; end if;
  if tg_op = 'INSERT'
     or (old.amount, old.payment_date, old.method, old.reference) is distinct from
        (new.amount, new.payment_date, new.method, new.reference)
  then perform private.qbo_mark('bill_payment', new.id, 'upsert'); end if;
  return new;
end $$;

create or replace function private.qbo_credit_changed()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if coalesce(current_setting('app.qbo_import', true), '') = 'on' then return new; end if;
  perform private.qbo_mark('credit_note', new.id, 'upsert');
  return new;
end $$;

revoke all on function private.qbo_bill_changed(), private.qbo_bill_payment_changed(),
  private.qbo_credit_changed() from public, anon, authenticated;

-- A bill entered in QuickBooks. The supplier is matched by name and created if new.
create or replace function public.qbo_import_bill(
  _realm text, _qbo_id text, _supplier text, _ref text, _bill_date date, _due date,
  _amount numeric, _category text, _description text
) returns uuid language plpgsql security definer set search_path = public as $$
declare _sup uuid; _id uuid;
begin
  perform pg_advisory_xact_lock(hashtext('qbo_bill:' || _realm || ':' || _qbo_id));
  if exists (select 1 from public.qbo_sync_queue
              where local_type = 'bill' and realm_id = _realm and qbo_id = _qbo_id) then
    return null;
  end if;
  if coalesce(_amount, 0) <= 0 then return null; end if;
  if coalesce(trim(_supplier), '') = '' then raise exception 'The bill has no vendor'; end if;

  perform set_config('app.qbo_import', 'on', true);
  select id into _sup from public.suppliers where lower(trim(name)) = lower(trim(_supplier));
  if _sup is null then
    insert into public.suppliers (name, notes) values (trim(_supplier), 'Added from QuickBooks')
    returning id into _sup;
  end if;
  insert into public.supplier_bills (supplier_id, supplier_ref, bill_date, due_date, category, description, amount)
  values (_sup, nullif(_ref, ''), coalesce(_bill_date, current_date), coalesce(_due, _bill_date, current_date),
          nullif(_category, ''), nullif(_description, ''), _amount)
  returning id into _id;
  insert into public.qbo_sync_queue
    (local_type, local_id, action, status, realm_id, qbo_id, attempts, synced_at, dirty_at, updated_at)
  values ('bill', _id, 'upsert', 'synced', _realm, _qbo_id, 0, now(), now(), now());
  perform set_config('app.qbo_import', 'off', true);
  return _id;
end $$;

-- A payment made against a bill in QuickBooks.
create or replace function public.qbo_import_bill_payment(
  _bill_id uuid, _qbo_id text, _realm text, _amount numeric, _date date, _method text, _reference text
) returns uuid language plpgsql security definer set search_path = public as $$
declare _id uuid;
begin
  perform pg_advisory_xact_lock(hashtext('qbo_billpay:' || _realm || ':' || _qbo_id));
  if exists (select 1 from public.qbo_sync_queue
              where local_type = 'bill_payment' and realm_id = _realm and qbo_id = _qbo_id) then
    return null;
  end if;
  if coalesce(_amount, 0) <= 0 or not exists (select 1 from public.supplier_bills where id = _bill_id) then
    return null;
  end if;
  perform set_config('app.qbo_import', 'on', true);
  insert into public.supplier_bill_payments (bill_id, amount, payment_date, method, reference, notes)
  values (_bill_id, _amount, coalesce(_date, current_date), coalesce(nullif(_method, ''), 'bank'),
          nullif(_reference, ''), 'Recorded in QuickBooks')
  returning id into _id;
  insert into public.qbo_sync_queue
    (local_type, local_id, action, status, realm_id, qbo_id, attempts, synced_at, dirty_at, updated_at)
  values ('bill_payment', _id, 'upsert', 'synced', _realm, _qbo_id, 0, now(), now(), now());
  perform set_config('app.qbo_import', 'off', true);
  return _id;
end $$;

-- A credit memo applied to an invoice in QuickBooks. Kept only if it fits the unpaid balance.
create or replace function public.qbo_import_credit_note(
  _realm text, _qbo_memo_id text, _invoice_id uuid, _number text, _date date, _amount numeric, _reason text
) returns uuid language plpgsql security definer set search_path = public as $$
declare _inv public.invoices%rowtype; _open numeric; _id uuid; _num text;
begin
  perform pg_advisory_xact_lock(hashtext('qbo_cn:' || _realm || ':' || _qbo_memo_id));
  if exists (select 1 from public.qbo_sync_queue
              where local_type = 'credit_note' and realm_id = _realm and qbo_id = _qbo_memo_id) then
    return null;
  end if;
  select * into _inv from public.invoices where id = _invoice_id for update;
  if not found or coalesce(_amount, 0) <= 0 then return null; end if;
  _open := _inv.total - _inv.amount_paid - _inv.credited;
  if _amount > _open then
    raise exception 'The credit (%) is more than the % unpaid on invoice %', _amount, _open, _inv.invoice_number;
  end if;
  _num := coalesce(nullif(trim(_number), ''), public.next_credit_note_number());
  if exists (select 1 from public.credit_notes where credit_number = _num) then
    _num := public.next_credit_note_number();
  end if;
  perform set_config('app.qbo_import', 'on', true);
  insert into public.credit_notes (credit_number, invoice_id, client_id, issue_date, amount, reason_code, reason)
  values (_num, _invoice_id, _inv.client_id, coalesce(_date, current_date), _amount, 'other',
          coalesce(nullif(trim(_reason), ''), 'Credit memo raised in QuickBooks'))
  returning id into _id;
  insert into public.qbo_sync_queue
    (local_type, local_id, action, status, realm_id, qbo_id, attempts, synced_at, dirty_at, updated_at)
  values ('credit_note', _id, 'upsert', 'synced', _realm, _qbo_memo_id, 0, now(), now(), now());
  perform set_config('app.qbo_import', 'off', true);
  return _id;
end $$;

revoke all on function
  public.qbo_import_bill(text, text, text, text, date, date, numeric, text, text),
  public.qbo_import_bill_payment(uuid, text, text, numeric, date, text, text),
  public.qbo_import_credit_note(text, text, uuid, text, date, numeric, text)
  from public, anon, authenticated;
grant execute on function
  public.qbo_import_bill(text, text, text, text, date, date, numeric, text, text),
  public.qbo_import_bill_payment(uuid, text, text, numeric, date, text, text),
  public.qbo_import_credit_note(text, text, uuid, text, date, numeric, text)
  to service_role;
