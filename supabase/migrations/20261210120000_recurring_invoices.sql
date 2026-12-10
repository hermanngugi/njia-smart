-- Recurring invoices: a standing instruction (client, service, amount, frequency) that raises a
-- DRAFT invoice on schedule. Drafts are never sent or pushed to QuickBooks until the accountant
-- reviews and sends them.
create table if not exists public.recurring_invoices (
  id uuid primary key default gen_random_uuid(),
  client_id uuid not null references public.clients(id) on delete cascade,
  description text not null check (length(trim(description)) > 0),
  service_line text,
  amount numeric(14,2) not null check (amount > 0),
  vat_rate numeric(5,2) not null default 16 check (vat_rate >= 0 and vat_rate <= 100),
  frequency text not null check (frequency in ('monthly','quarterly','annually')),
  due_days integer not null default 14 check (due_days between 0 and 120),
  next_run date not null,
  end_date date,
  active boolean not null default true,
  last_run_at timestamptz,
  last_invoice_id uuid references public.invoices(id) on delete set null,
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now()
);
create index if not exists recurring_invoices_due_idx on public.recurring_invoices (next_run) where active;

alter table public.recurring_invoices enable row level security;
drop policy if exists "recurring_invoices accounts all" on public.recurring_invoices;
create policy "recurring_invoices accounts all" on public.recurring_invoices for all to authenticated
  using (public.has_full_module((select auth.uid()), 'accounts'))
  with check (public.has_full_module((select auth.uid()), 'accounts'));
revoke all on public.recurring_invoices from anon;
grant select, insert, update, delete on public.recurring_invoices to authenticated;

create or replace function private.generate_recurring(_id uuid)
returns uuid language plpgsql security definer set search_path = public as $$
declare r public.recurring_invoices%rowtype; v_inv uuid; v_num text; v_today date := (now() at time zone 'Africa/Nairobi')::date;
        v_step interval; v_next date;
begin
  select * into r from public.recurring_invoices where id = _id for update;
  if not found or not r.active then return null; end if;
  v_step := case r.frequency when 'monthly' then interval '1 month' when 'quarterly' then interval '3 months' else interval '1 year' end;
  v_num := public.next_invoice_number();
  insert into public.invoices (invoice_number, client_id, issue_date, due_date, service_line, vat_rate, status, notes, created_by)
  values (v_num, r.client_id, v_today, v_today + r.due_days, r.service_line, r.vat_rate, 'draft',
          'Recurring invoice (' || r.frequency || ')', r.created_by)
  returning id into v_inv;
  insert into public.invoice_items (invoice_id, description, quantity, unit_price, amount, sort_order)
  values (v_inv, r.description, 1, r.amount, r.amount, 0);
  perform public.recompute_invoice(v_inv);
  -- advance past today so a missed run produces one invoice, not a backlog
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

create or replace function private.run_recurring_invoices()
returns integer language plpgsql security definer set search_path = public as $$
declare x uuid; n integer := 0;
begin
  for x in select id from public.recurring_invoices
            where active and next_run <= (now() at time zone 'Africa/Nairobi')::date order by next_run loop
    begin
      if private.generate_recurring(x) is not null then n := n + 1; end if;
    exception when others then
      raise warning 'recurring invoice % failed: %', x, sqlerrm;
    end;
  end loop;
  return n;
end $$;

create or replace function public.generate_recurring_invoice(_id uuid)
returns uuid language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null or not public.has_full_module(auth.uid(), 'accounts') then raise exception 'Not allowed'; end if;
  return private.generate_recurring(_id);
end $$;
revoke all on function public.generate_recurring_invoice(uuid) from public, anon;
grant execute on function public.generate_recurring_invoice(uuid) to authenticated;
revoke all on function private.generate_recurring(uuid), private.run_recurring_invoices() from public, anon, authenticated;

select cron.unschedule('recurring-invoices') where exists (select 1 from cron.job where jobname = 'recurring-invoices');
select cron.schedule('recurring-invoices', '10 4 * * *', 'select private.run_recurring_invoices()');
