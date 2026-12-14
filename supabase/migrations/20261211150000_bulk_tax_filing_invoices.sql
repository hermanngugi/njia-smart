-- Tax invoicing that follows the filings. A recurring rule can be tied to a return type
-- (fee per filing). Invoices are raised as drafts in bulk, ahead of filing, and linked to the filing;
-- when the filing is closed it is simply checked off against that invoice.
alter table public.recurring_invoices add column if not exists return_type text; -- text, matching tax_returns.return_type
create unique index if not exists recurring_invoices_filing_uq
  on public.recurring_invoices (client_id, return_type) where return_type is not null and active;

-- Calendar-based generation ignores filing-based rules.
create or replace function private.generate_recurring(_id uuid)
returns uuid language plpgsql security definer set search_path = public as $$
declare r public.recurring_invoices%rowtype; v_inv uuid; v_num text; v_today date := (now() at time zone 'Africa/Nairobi')::date;
        v_step interval; v_next date;
begin
  select * into r from public.recurring_invoices where id = _id for update;
  if not found or not r.active or r.return_type is not null then return null; end if;
  v_step := case r.frequency when 'monthly' then interval '1 month' when 'quarterly' then interval '3 months' else interval '1 year' end;
  v_num := public.next_invoice_number();
  insert into public.invoices (invoice_number, client_id, issue_date, due_date, service_line, vat_rate, status, notes, created_by)
  values (v_num, r.client_id, v_today, v_today + r.due_days, r.service_line, r.vat_rate, 'draft',
          'Recurring invoice (' || r.frequency || ')', r.created_by)
  returning id into v_inv;
  insert into public.invoice_items (invoice_id, description, quantity, unit_price, amount, sort_order)
  values (v_inv, r.description, 1, r.amount, r.amount, 0);
  perform public.recompute_invoice(v_inv);
  v_next := r.next_run;
  loop v_next := (v_next + v_step)::date; exit when v_next > v_today; end loop;
  update public.recurring_invoices
     set next_run = v_next, last_run_at = now(), last_invoice_id = v_inv,
         active = case when end_date is not null and v_next > end_date then false else active end
   where id = r.id;
  insert into public.notifications (user_id, type, title, body, link, dedupe_key)
  select distinct ur.user_id, 'invoice', 'Recurring invoice ready to review',
         v_num || ' was raised as a draft for ' || r.description || '. Review and send it.',
         '/accounts/' || v_inv, 'recurring:' || v_inv || ':' || ur.user_id
    from public.user_roles ur where ur.role in ('director','admin','accountant','accounts_assistant');
  return v_inv;
end $$;

-- Raise a draft invoice for every open filing that has a fee rule and no invoice yet.
create or replace function private.bill_filings(_until date, _ids uuid[] default null)
returns integer language plpgsql security definer set search_path = public as $$
declare x record; v_inv uuid; v_today date := (now() at time zone 'Africa/Nairobi')::date; n integer := 0;
begin
  for x in
    select t.id as filing_id, t.client_id, t.return_type, t.due_date,
           r.description, r.amount, r.vat_rate, r.due_days, r.created_by
      from public.tax_returns t
      join public.recurring_invoices r
        on r.client_id = t.client_id and r.return_type = t.return_type and r.active
     where t.invoice_id is null and t.status::text <> 'filed' and t.due_date <= _until
       and (_ids is null or t.id = any(_ids))
     order by t.due_date
     for update of t skip locked
  loop
    insert into public.invoices (invoice_number, client_id, issue_date, due_date, service_line, vat_rate, status, notes, created_by)
    values (public.next_invoice_number(), x.client_id, v_today, v_today + x.due_days, 'Tax', x.vat_rate, 'draft',
            'Tax filing invoice: ' || upper(x.return_type::text) || ' due ' || to_char(x.due_date, 'DD Mon YYYY'), x.created_by)
    returning id into v_inv;
    insert into public.invoice_items (invoice_id, description, quantity, unit_price, amount, sort_order)
    values (v_inv, x.description || ' (' || upper(x.return_type::text) || ' return due ' || to_char(x.due_date, 'DD Mon YYYY') || ')', 1, x.amount, x.amount, 0);
    perform public.recompute_invoice(v_inv);
    update public.tax_returns set invoice_id = v_inv where id = x.filing_id;
    n := n + 1;
  end loop;
  if n > 0 then
    insert into public.notifications (user_id, type, title, body, link, dedupe_key)
    select distinct ur.user_id, 'invoice', 'Tax filing invoices ready to review',
           n || ' draft invoice(s) were raised for upcoming filings. Review and send them.', '/accounts?tab=recurring',
           'filing-bulk:' || v_today || ':' || ur.user_id
      from public.user_roles ur where ur.role in ('director','admin','accountant','accounts_assistant')
    on conflict do nothing;
  end if;
  return n;
end $$;

create or replace function public.bill_upcoming_filings(_until date, _ids uuid[] default null)
returns integer language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null or not public.has_full_module(auth.uid(), 'accounts') then raise exception 'Not allowed'; end if;
  return private.bill_filings(_until, _ids);
end $$;
revoke all on function public.bill_upcoming_filings(date, uuid[]) from public, anon;
grant execute on function public.bill_upcoming_filings(date, uuid[]) to authenticated;
revoke all on function private.bill_filings(date, uuid[]) from public, anon, authenticated;

-- Daily run: calendar rules as before, plus drafts for filings due in the next 30 days.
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
  begin
    n := n + private.bill_filings(v_today + 30);
  exception when others then
    raise warning 'filing invoices failed: %', sqlerrm;
  end;
  return n;
end $$;
revoke all on function private.generate_recurring(uuid), private.run_recurring_invoices() from public, anon, authenticated;
