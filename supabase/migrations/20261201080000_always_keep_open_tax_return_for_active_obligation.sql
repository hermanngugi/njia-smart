-- An active client tax obligation must always have an open (non-filed) return.
create or replace function private.ensure_open_tax_return(_client_id uuid, _tax_type text)
returns void language plpgsql security definer set search_path to 'public' as $function$
declare v_due date; v_guard integer:=0;
begin
 perform pg_advisory_xact_lock(hashtextextended(_client_id::text||':'||_tax_type,0));
 if exists(select 1 from public.client_tax_obligations where client_id=_client_id and tax_type=_tax_type and active is not true) then return; end if;
 if not exists(select 1 from public.client_tax_obligations where client_id=_client_id and tax_type=_tax_type) then return; end if;
 if exists(select 1 from public.tax_returns where client_id=_client_id and return_type=_tax_type and status::text<>'filed') then return; end if;
 v_due:=make_date(extract(year from (now() at time zone 'Africa/Nairobi'))::int,
  extract(month from (now() at time zone 'Africa/Nairobi'))::int,
  public.tax_return_due_day(_tax_type));
 if v_due<(now() at time zone 'Africa/Nairobi')::date then v_due:=public.next_tax_due_date(_tax_type,v_due); end if;
 while v_guard<36 and exists(select 1 from public.tax_returns where client_id=_client_id and return_type=_tax_type and due_date=v_due) loop
  v_due:=public.next_tax_due_date(_tax_type,v_due); v_guard:=v_guard+1;
 end loop;
 insert into public.tax_returns(client_id,return_type,due_date,status) values(_client_id,_tax_type,v_due,'pending');
end;
$function$;

create or replace function private.tg_obligation_ensure_open()
returns trigger language plpgsql security definer set search_path to 'public' as $function$
begin
 if new.active is true then perform private.ensure_open_tax_return(new.client_id,new.tax_type); end if;
 return null;
end;
$function$;

drop trigger if exists trg_obligation_ensure_open on public.client_tax_obligations;
create trigger trg_obligation_ensure_open after insert or update of active on public.client_tax_obligations
 for each row execute function private.tg_obligation_ensure_open();

do $$ declare r record; begin
 for r in select client_id,tax_type from public.client_tax_obligations o where active
   and not exists(select 1 from public.tax_returns t where t.client_id=o.client_id and t.return_type=o.tax_type and t.status::text<>'filed')
 loop perform private.ensure_open_tax_return(r.client_id,r.tax_type); end loop;
end $$;
