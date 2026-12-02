-- Client lookup: staff find a client by searching, and get access to it while working on it.
-- (Closing the browsable client list is a separate, later step: supabase/pending/.)

create table if not exists public.client_lookup_log (
  id bigint generated always as identity primary key,
  user_id uuid not null,
  kind text not null check (kind in ('search','open')),
  client_id uuid,
  query text,
  created_at timestamptz not null default now()
);
create index if not exists client_lookup_log_user_time on public.client_lookup_log (user_id, kind, created_at desc);
alter table public.client_lookup_log enable row level security;
drop policy if exists "client lookup log admin read" on public.client_lookup_log;
create policy "client lookup log admin read" on public.client_lookup_log
  for select to authenticated using (private.is_admin((select auth.uid())));

create table if not exists public.client_access_grants (
  user_id uuid not null,
  client_id uuid not null references public.clients(id) on delete cascade,
  granted_at timestamptz not null default now(),
  expires_at timestamptz not null,
  primary key (user_id, client_id)
);
alter table public.client_access_grants enable row level security;
drop policy if exists "client access grants own read" on public.client_access_grants;
create policy "client access grants own read" on public.client_access_grants
  for select to authenticated using (user_id = (select auth.uid()));

-- Search: 3+ characters, at most 10 matches, name and KRA PIN only, rate limited.
create or replace function private.search_clients(_q text)
returns table(id uuid, company_name text, kra_pin text)
language plpgsql security definer set search_path to 'public' as $function$
declare me uuid := auth.uid(); q text := btrim(coalesce(_q,'')); pat text;
begin
  if me is null or not private.is_staff(me) then raise exception 'Only staff can search clients' using errcode = '42501'; end if;
  if length(q) < 3 then return; end if;
  if (select count(*) from public.client_lookup_log l where l.user_id = me and l.kind = 'search' and l.created_at > now() - interval '1 minute') >= 20 then
    raise exception 'Too many searches. Wait a moment and try again.' using errcode = '54000';
  end if;
  insert into public.client_lookup_log(user_id, kind, query) values (me, 'search', left(q, 80));
  pat := '%' || replace(replace(replace(q, '\', '\\'), '%', '\%'), '_', '\_') || '%';
  return query
    select c.id, c.company_name, c.kra_pin
    from public.clients c
    where (not coalesce(c.is_paused, false) or private.is_admin(me))
      and (c.company_name ilike pat or c.kra_pin ilike pat or concat_ws(' ', c.first_name, c.last_name) ilike pat)
    order by c.company_name
    limit 10;
end $function$;

-- Picking a client from the search opens it for 4 hours (work items keep it open until finished).
create or replace function private.open_client(_client_id uuid)
returns void language plpgsql security definer set search_path to 'public' as $function$
declare me uuid := auth.uid();
begin
  if me is null or not private.is_staff(me) then raise exception 'Only staff can open clients' using errcode = '42501'; end if;
  if (select count(*) from public.client_lookup_log l where l.user_id = me and l.kind = 'open' and l.created_at > now() - interval '1 minute') >= 30 then
    raise exception 'Too many clients opened. Wait a moment and try again.' using errcode = '54000';
  end if;
  if not exists (select 1 from public.clients c where c.id = _client_id and (not coalesce(c.is_paused, false) or private.is_admin(me))) then
    raise exception 'Client not available' using errcode = '42501';
  end if;
  insert into public.client_access_grants(user_id, client_id, expires_at)
  values (me, _client_id, now() + interval '4 hours')
  on conflict (user_id, client_id) do update set granted_at = now(), expires_at = excluded.expires_at;
  insert into public.client_lookup_log(user_id, kind, client_id) values (me, 'open', _client_id);
end $function$;

-- Who may read a client's details: Director/Admin; a client opened by search (4h);
-- or a client they work on right now (an open task they run, or an open filing they own).
create or replace function private.can_view_client(_client_id uuid, _user_id uuid)
returns boolean language sql stable security definer set search_path to 'public' as $function$
  select coalesce(_user_id is not null and _client_id is not null and (
    private.is_admin(_user_id)
    or exists (select 1 from public.client_access_grants g where g.user_id = _user_id and g.client_id = _client_id and g.expires_at > now())
    or exists (select 1 from public.tasks t where t.client_id = _client_id and t.status::text not in ('done','cancelled')
               and private.task_has_access(t.id, _user_id))
    or exists (select 1 from public.tax_returns r where r.client_id = _client_id and r.status::text <> 'filed'
               and (r.assigned_to = _user_id or exists (select 1 from public.tax_return_assignees a where a.tax_return_id = r.id and a.user_id = _user_id)))
  ), false);
$function$;

create or replace function public.search_clients(_q text)
returns table(id uuid, company_name text, kra_pin text)
language sql set search_path to 'pg_catalog' as $$ select * from private.search_clients(_q) $$;
create or replace function public.open_client(_client_id uuid)
returns void language sql set search_path to 'pg_catalog' as $$ select private.open_client(_client_id) $$;

revoke all on function private.search_clients(text), private.open_client(uuid), private.can_view_client(uuid, uuid),
  public.search_clients(text), public.open_client(uuid) from public, anon;
grant execute on function private.search_clients(text), private.open_client(uuid), private.can_view_client(uuid, uuid),
  public.search_clients(text), public.open_client(uuid) to authenticated;
revoke all on public.client_lookup_log, public.client_access_grants from anon;
grant select on public.client_lookup_log, public.client_access_grants to authenticated;
