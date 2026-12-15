-- Tax filings no longer need an invoice to be closed. Closing a filing makes it "ready to invoice";
-- the accountant then raises the draft invoices for all filed returns in bulk (Recurring tab).

-- 1. Tax filings are exempt from the completion-invoice guard (other work types keep it).
create or replace function public.tg_require_completion_invoice()
returns trigger language plpgsql security definer set search_path = public as $$
declare v_new boolean; v_old boolean;
begin
  if TG_TABLE_NAME = 'tax_returns' then
    return NEW;
  elsif TG_TABLE_NAME = 'engagements' then
    v_new := NEW.status::text = 'completed'; v_old := OLD.status::text = 'completed';
  else
    v_new := NEW.status::text = 'completed' or NEW.stage = 'closed';
    v_old := OLD.status::text = 'completed' or OLD.stage = 'closed';
  end if;
  if v_new and not v_old and NEW.invoice_id is null then
    raise exception 'Generate an invoice for this client before marking this complete.'
      using hint = 'Use the "Generate invoice" step when completing the task.';
  end if;
  return NEW;
end $$;

-- 2. Bulk billing now works on FILED returns that have a fee rule and no invoice yet.
drop function if exists public.bill_upcoming_filings(date, uuid[]);
drop function if exists private.bill_filings(date, uuid[]);

create or replace function private.bill_filings(_ids uuid[] default null)
returns integer language plpgsql security definer set search_path = public as $$
declare x record; v_inv uuid; v_today date := (now() at time zone 'Africa/Nairobi')::date; n integer := 0;
begin
  for x in
    select t.id as filing_id, t.client_id, t.return_type, t.due_date,
           r.description, r.amount, r.vat_rate, r.due_days, r.created_by
      from public.tax_returns t
      join public.recurring_invoices r
        on r.client_id = t.client_id and r.return_type = t.return_type and r.active
     where t.invoice_id is null and t.status::text = 'filed'
       and (_ids is null or t.id = any(_ids))
     order by t.filed_at nulls last
     for update of t skip locked
  loop
    insert into public.invoices (invoice_number, client_id, issue_date, due_date, service_line, vat_rate, status, notes, created_by)
    values (public.next_invoice_number(), x.client_id, v_today, v_today + x.due_days, 'Tax', x.vat_rate, 'draft',
            'Tax filing invoice: ' || upper(x.return_type) || ' due ' || to_char(x.due_date, 'DD Mon YYYY'), x.created_by)
    returning id into v_inv;
    insert into public.invoice_items (invoice_id, description, quantity, unit_price, amount, sort_order)
    values (v_inv, x.description || ' (' || upper(x.return_type) || ' return due ' || to_char(x.due_date, 'DD Mon YYYY') || ')', 1, x.amount, x.amount, 0);
    perform public.recompute_invoice(v_inv);
    update public.tax_returns set invoice_id = v_inv where id = x.filing_id;
    n := n + 1;
  end loop;
  return n;
end $$;

create or replace function public.bill_filed_returns(_ids uuid[] default null)
returns integer language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null or not public.has_full_module(auth.uid(), 'accounts') then raise exception 'Not allowed'; end if;
  return private.bill_filings(_ids);
end $$;
revoke all on function public.bill_filed_returns(uuid[]) from public, anon;
grant execute on function public.bill_filed_returns(uuid[]) to authenticated;
revoke all on function private.bill_filings(uuid[]) from public, anon, authenticated;

-- 3. The daily job goes back to calendar rules only; filing invoices are raised by the accountant.
create or replace function private.run_recurring_invoices()
returns integer language plpgsql security definer set search_path = public as $$
declare x uuid; n integer := 0; v_today date := (now() at time zone 'Africa/Nairobi')::date;
begin
  for x in select id from public.recurring_invoices
            where active and return_type is null and next_run <= v_today order by next_run loop
    begin
      if private.generate_recurring(x) is not null then n := n + 1; end if;
    exception when others then
      raise warning 'recurring invoice % failed: %', x, sqlerrm;
    end;
  end loop;
  return n;
end $$;
revoke all on function private.run_recurring_invoices() from public, anon, authenticated;
