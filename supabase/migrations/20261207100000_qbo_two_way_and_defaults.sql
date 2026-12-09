-- 1. New invoices default to 0% VAT and "Due on receipt" (due date = issue date).
-- 2. Invoices and payments that were created in QuickBooks can be brought into Njia Smart
--    without being pushed straight back to QuickBooks (which would duplicate them).

alter table public.invoices alter column vat_rate set default 0;

-- Same function as before, with 0% VAT and same-day due date as the defaults.
CREATE OR REPLACE FUNCTION public.create_completion_invoice(
 _source text,_source_id uuid,_description text,_amount numeric,_vat_rate numeric DEFAULT 0
) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE
 v_client uuid; v_existing uuid; v_line text; v_module text; v_assignee uuid;
 v_found boolean:=false; v_allowed boolean:=false; v_inv uuid;
BEGIN
 IF auth.uid() IS NULL OR NOT public.is_staff(auth.uid()) THEN RAISE EXCEPTION 'Not allowed'; END IF;
 IF _amount IS NULL OR _amount<=0 THEN RAISE EXCEPTION 'Enter an invoice amount greater than zero'; END IF;

 IF _source='tax_returns' THEN
  SELECT client_id,invoice_id,'Tax','tax',assigned_to INTO v_client,v_existing,v_line,v_module,v_assignee
  FROM public.tax_returns WHERE id=_source_id FOR UPDATE;
  v_found:=FOUND;
 ELSIF _source='engagements' THEN
  SELECT client_id,invoice_id,initcap(type::text),type::text,assigned_to INTO v_client,v_existing,v_line,v_module,v_assignee
  FROM public.engagements WHERE id=_source_id FOR UPDATE;
  v_found:=FOUND;
 ELSIF _source='advisory_projects' THEN
  SELECT client_id,invoice_id,'Advisory','advisory',created_by INTO v_client,v_existing,v_line,v_module,v_assignee
  FROM public.advisory_projects WHERE id=_source_id FOR UPDATE;
  v_found:=FOUND;
 ELSIF _source='service_projects' THEN
  SELECT client_id,invoice_id,public.normalize_service_line(module::text),module::text,created_by
  INTO v_client,v_existing,v_line,v_module,v_assignee
  FROM public.service_projects WHERE id=_source_id FOR UPDATE;
  v_found:=FOUND;
 ELSE
  RAISE EXCEPTION 'Unknown invoice source %',_source;
 END IF;
 IF NOT v_found THEN RAISE EXCEPTION 'Record not found'; END IF;
 IF NOT public.can_access_client(v_client) THEN RAISE EXCEPTION 'Client is paused or inaccessible'; END IF;

 IF public.has_full_module(auth.uid(),v_module) THEN
  v_allowed:=true;
 ELSIF public.is_module_assigned_only(auth.uid(),v_module) AND (
  v_assignee=auth.uid() OR EXISTS(
   SELECT 1 FROM public.client_assignments ca WHERE ca.client_id=v_client AND ca.user_id=auth.uid()
  )
 ) THEN
  v_allowed:=true;
 END IF;
 IF NOT v_allowed THEN RAISE EXCEPTION 'You are not authorised to invoice this record'; END IF;

 IF v_existing IS NOT NULL THEN RETURN v_existing; END IF;
 INSERT INTO public.invoices(invoice_number,client_id,issue_date,due_date,service_line,vat_rate,created_by)
 VALUES(public.next_invoice_number(),v_client,CURRENT_DATE,CURRENT_DATE,v_line,COALESCE(_vat_rate,0),auth.uid())
 RETURNING id INTO v_inv;
 INSERT INTO public.invoice_items(invoice_id,description,quantity,unit_price,amount,sort_order)
 VALUES(v_inv,COALESCE(NULLIF(trim(_description),''),v_line||' services'),1,_amount,_amount,0);
 IF _source='tax_returns' THEN
  UPDATE public.tax_returns SET invoice_id=v_inv WHERE id=_source_id;
 ELSIF _source='engagements' THEN
  UPDATE public.engagements SET invoice_id=v_inv WHERE id=_source_id;
 ELSIF _source='advisory_projects' THEN
  UPDATE public.advisory_projects SET invoice_id=v_inv WHERE id=_source_id;
 ELSE
  UPDATE public.service_projects SET invoice_id=v_inv WHERE id=_source_id;
 END IF;
 RETURN v_inv;
END;
$$;
REVOKE ALL ON FUNCTION public.create_completion_invoice(text,uuid,text,numeric,numeric) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.create_completion_invoice(text,uuid,text,numeric,numeric) TO authenticated;

-- The push triggers ignore changes made by the QuickBooks import (it sets app.qbo_import for
-- its own transaction only), so an imported record is not sent straight back to QuickBooks.
create or replace function private.qbo_invoice_changed()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if coalesce(current_setting('app.qbo_import', true), '') = 'on' then
    return coalesce(new, old);
  end if;
  if tg_op = 'DELETE' then
    perform private.qbo_mark('invoice', old.id, 'delete');
    return old;
  end if;
  if new.status = 'draft' then
    return new;
  end if;
  if tg_op = 'INSERT'
     or old.status = 'draft'
     or (old.invoice_number, old.client_id, old.issue_date, old.due_date, old.total, old.subtotal,
         old.vat_amount, old.currency, old.notes, old.memo)
        is distinct from
        (new.invoice_number, new.client_id, new.issue_date, new.due_date, new.total, new.subtotal,
         new.vat_amount, new.currency, new.notes, new.memo)
  then
    perform private.qbo_mark('invoice', new.id, 'upsert');
  end if;
  return new;
end $$;

create or replace function private.qbo_invoice_items_changed()
returns trigger language plpgsql security definer set search_path = public as $$
declare _inv uuid := coalesce(new.invoice_id, old.invoice_id);
begin
  if coalesce(current_setting('app.qbo_import', true), '') = 'on' then
    return coalesce(new, old);
  end if;
  if exists (select 1 from public.invoices i where i.id = _inv and i.status <> 'draft') then
    perform private.qbo_mark('invoice', _inv, 'upsert');
  end if;
  return coalesce(new, old);
end $$;

create or replace function private.qbo_payment_changed()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if coalesce(current_setting('app.qbo_import', true), '') = 'on' then
    return coalesce(new, old);
  end if;
  if tg_op = 'DELETE' then
    perform private.qbo_mark('payment', old.id, 'delete');
    return old;
  end if;
  if tg_op = 'INSERT'
     or (old.amount, old.payment_date, old.invoice_id, old.reference, old.method)
        is distinct from (new.amount, new.payment_date, new.invoice_id, new.reference, new.method)
  then
    perform private.qbo_mark('payment', new.id, 'upsert');
  end if;
  return new;
end $$;

revoke all on function private.qbo_invoice_changed(), private.qbo_invoice_items_changed(),
  private.qbo_payment_changed() from public, anon, authenticated;

-- Record a payment that was made in QuickBooks against an invoice that exists in both places.
-- Safe to call repeatedly: a QuickBooks payment already recorded returns null.
create or replace function public.qbo_import_payment(
  _invoice_id uuid, _qbo_payment_id text, _realm text, _amount numeric, _date date,
  _method text, _reference text, _notes text
) returns uuid language plpgsql security definer set search_path = public as $$
declare _client uuid; _id uuid;
begin
  perform pg_advisory_xact_lock(hashtext('qbo_pay:' || _realm || ':' || _qbo_payment_id));
  if exists (select 1 from public.qbo_sync_queue
              where local_type = 'payment' and realm_id = _realm and qbo_id = _qbo_payment_id) then
    return null;
  end if;
  select client_id into _client from public.invoices where id = _invoice_id;
  if _client is null or coalesce(_amount, 0) <= 0 then return null; end if;

  perform set_config('app.qbo_import', 'on', true);
  insert into public.payments (invoice_id, client_id, amount, payment_date, method, reference, notes)
  values (_invoice_id, _client, _amount, coalesce(_date, current_date),
          coalesce(nullif(_method, ''), 'bank'), nullif(_reference, ''), _notes)
  returning id into _id;
  insert into public.qbo_sync_queue
    (local_type, local_id, action, status, realm_id, qbo_id, attempts, synced_at, dirty_at, updated_at)
  values ('payment', _id, 'upsert', 'synced', _realm, _qbo_payment_id, 0, now(), now(), now());
  perform set_config('app.qbo_import', 'off', true);
  return _id;
end $$;

-- Create an invoice that was raised in QuickBooks. _lines is a JSON array of
-- {item_name, description, service_date, quantity, unit_price, amount}. The invoice is created
-- with 0% VAT and kept only if its total equals QuickBooks' total; otherwise nothing is saved.
create or replace function public.qbo_import_invoice(
  _realm text, _qbo_id text, _client_id uuid, _number text, _issue date, _due date,
  _memo text, _total numeric, _lines jsonb
) returns uuid language plpgsql security definer set search_path = public as $$
declare _id uuid; _got numeric; l jsonb; n int := 0;
begin
  perform pg_advisory_xact_lock(hashtext('qbo_inv:' || _realm || ':' || _qbo_id));
  if exists (select 1 from public.qbo_sync_queue
              where local_type = 'invoice' and realm_id = _realm and qbo_id = _qbo_id) then
    return null;
  end if;
  if exists (select 1 from public.invoices where lower(invoice_number) = lower(_number)) then
    return null;
  end if;

  perform set_config('app.qbo_import', 'on', true);
  insert into public.invoices (invoice_number, client_id, issue_date, due_date, vat_rate, status, notes)
  values (_number, _client_id, coalesce(_issue, current_date),
          coalesce(_due, _issue, current_date), 0, 'sent', nullif(_memo, ''))
  returning id into _id;
  for l in select * from jsonb_array_elements(coalesce(_lines, '[]'::jsonb)) loop
    insert into public.invoice_items
      (invoice_id, item_name, description, service_date, quantity, unit_price, amount, sort_order)
    values (_id, nullif(l->>'item_name', ''), coalesce(nullif(l->>'description', ''), nullif(l->>'item_name', ''), 'Services'),
            nullif(l->>'service_date', '')::date, coalesce((l->>'quantity')::numeric, 1),
            coalesce((l->>'unit_price')::numeric, 0), coalesce((l->>'amount')::numeric, 0), n);
    n := n + 1;
  end loop;
  select total into _got from public.invoices where id = _id;
  if abs(coalesce(_got, 0) - coalesce(_total, 0)) > 0.01 then
    raise exception 'Totals differ: Njia Smart % vs QuickBooks %', _got, _total;
  end if;
  insert into public.qbo_sync_queue
    (local_type, local_id, action, status, realm_id, qbo_id, attempts, synced_at, dirty_at, updated_at)
  values ('invoice', _id, 'upsert', 'synced', _realm, _qbo_id, 0, now(), now(), now());
  perform set_config('app.qbo_import', 'off', true);
  return _id;
end $$;

revoke all on function public.qbo_import_payment(uuid, text, text, numeric, date, text, text, text),
  public.qbo_import_invoice(text, text, uuid, text, date, date, text, numeric, jsonb)
  from public, anon, authenticated;
grant execute on function public.qbo_import_payment(uuid, text, text, numeric, date, text, text, text),
  public.qbo_import_invoice(text, text, uuid, text, date, date, text, numeric, jsonb)
  to service_role;
