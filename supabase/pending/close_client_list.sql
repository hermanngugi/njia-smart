-- STEP 2 of the client lookup rollout. Apply ONLY after the app with the client picker is live,
-- otherwise staff screens that still list clients would go empty.
--
-- After this, only Directors/Admins can browse the clients table. Everyone else reads a client
-- only while it is opened by search (4h), or while an open task/filing of theirs is for it.

drop policy if exists "clients select by rank" on public.clients;
create policy "clients select by lookup" on public.clients
  for select to authenticated
  using (
    (not coalesce(is_paused, false) or private.is_admin((select auth.uid())))
    and private.can_view_client(id, (select auth.uid()))
  );

drop policy if exists "client contacts select by rank" on public.client_contacts;
create policy "client contacts select by lookup" on public.client_contacts
  for select to authenticated
  using (private.can_view_client(client_id, (select auth.uid())));

-- A person who adds a client keeps access to it (4h) so the save can read it back.
create or replace function private.grant_creator_client_access()
returns trigger language plpgsql security definer set search_path to 'public' as $function$
begin
  if new.created_by is not null then
    insert into public.client_access_grants(user_id, client_id, expires_at)
    values (new.created_by, new.id, now() + interval '4 hours')
    on conflict (user_id, client_id) do update set expires_at = excluded.expires_at;
  end if;
  return null;
end $function$;
drop trigger if exists trg_client_creator_access on public.clients;
create trigger trg_client_creator_access after insert on public.clients
  for each row execute function private.grant_creator_client_access();
