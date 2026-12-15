-- Daily nudge to the staff who handle an invoice when it goes overdue.
-- Stages: 1, 7, 14 and 30 days late. Each stage fires once per invoice and person.
-- Nothing is emailed automatically: the notification opens the reminder draft in the
-- client's Messages tab, so the email is sent from the person's own address.
create or replace function private.run_overdue_nudges()
returns integer language plpgsql security definer set search_path = public as $$
declare r record; v_days int; v_stage int; n int := 0; v_users uuid[];
begin
  for r in
    select i.id, i.invoice_number, i.client_id, i.due_date, i.created_by,
           (i.total - coalesce(i.amount_paid,0) - coalesce(i.credited,0)) as bal
      from public.invoices i
     where i.status in ('sent','partial','overdue')
       and i.due_date is not null
       and i.due_date < (now() at time zone 'Africa/Nairobi')::date
       and (i.total - coalesce(i.amount_paid,0) - coalesce(i.credited,0)) > 0.5
  loop
    v_days := (now() at time zone 'Africa/Nairobi')::date - r.due_date;
    v_stage := case when v_days >= 30 then 30 when v_days >= 14 then 14 when v_days >= 7 then 7 else 1 end;
    select array_agg(distinct u) into v_users from (
      select user_id as u from public.invoice_handlers where invoice_id = r.id
      union select r.created_by where r.created_by is not null
    ) s;
    if v_users is null then
      select array_agg(distinct user_id) into v_users from public.user_roles
       where role in ('director','admin','accountant','accounts_assistant');
    end if;
    insert into public.notifications (user_id, type, title, body, link, dedupe_key)
    select u, 'invoice',
           'Invoice ' || r.invoice_number || ' is ' || v_days || ' day' || case when v_days = 1 then '' else 's' end || ' overdue',
           'Balance ' || to_char(r.bal, 'FM999,999,990.00') || '. Open the reminder draft, check it and send.',
           '/clients/' || r.client_id || '?tab=Messages&compose=reminder&ref=' || r.id,
           'overdue:' || r.id || ':' || v_stage || ':' || u
      from unnest(v_users) u
    on conflict do nothing;
    n := n + 1;
  end loop;
  return n;
end $$;
revoke all on function private.run_overdue_nudges() from public, anon, authenticated;

select cron.unschedule('overdue-invoice-nudges') where exists (select 1 from cron.job where jobname = 'overdue-invoice-nudges');
select cron.schedule('overdue-invoice-nudges', '15 4 * * *', 'select private.run_overdue_nudges()');
