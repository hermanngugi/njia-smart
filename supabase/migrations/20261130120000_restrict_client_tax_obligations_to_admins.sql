-- Only directors and admins may add, change or stop a client's tax obligations.
-- (Table RLS policies are already admin-only; this tightens the RPC the client page calls.)
create or replace function private.set_client_tax_obligation(_client_id uuid, _tax_type text, _active boolean)
returns void language plpgsql security definer set search_path to 'public' as $function$
declare v_exists boolean; v_due date; v_guard integer:=0;
begin
 if auth.uid() is null or not private.is_admin(auth.uid()) then
  raise exception 'Only admins and directors can manage client tax obligations';
 end if;
 if not public.can_access_client(_client_id) then raise exception 'Client is paused or inaccessible'; end if;
 perform pg_advisory_xact_lock(hashtextextended(_client_id::text||':'||_tax_type,0));
 insert into public.client_tax_obligations(client_id,tax_type,active)
 values(_client_id,_tax_type,_active)
 on conflict(client_id,tax_type) do update set active=excluded.active,updated_at=now();
 if _active then
  select exists(select 1 from public.tax_returns where client_id=_client_id and return_type=_tax_type and status::text<>'filed') into v_exists;
  if not v_exists then
   v_due:=make_date(extract(year from (now() at time zone 'Africa/Nairobi'))::int,
    extract(month from (now() at time zone 'Africa/Nairobi'))::int,
    public.tax_return_due_day(_tax_type));
   if v_due<(now() at time zone 'Africa/Nairobi')::date then v_due:=public.next_tax_due_date(_tax_type,v_due); end if;
   while v_guard<36 and exists(select 1 from public.tax_returns where client_id=_client_id and return_type=_tax_type and due_date=v_due) loop
    v_due:=public.next_tax_due_date(_tax_type,v_due); v_guard:=v_guard+1;
   end loop;
   insert into public.tax_returns(client_id,return_type,due_date,status) values(_client_id,_tax_type,v_due,'pending');
  end if;
 end if;
end;
$function$;
