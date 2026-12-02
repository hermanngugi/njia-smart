-- Undo close_client_list.sql (restores the rank-based client reading).
drop policy if exists "clients select by lookup" on public.clients;
create policy "clients select by rank" on public.clients
  for select to authenticated
  using (
    (not coalesce(is_paused, false) or private.is_admin((select auth.uid())))
    and (
      private.can_view_module_all((select auth.uid()), 'clients')
      or (private.is_module_assigned_only((select auth.uid()), 'clients')
          and exists (select 1 from public.client_assignments ca
                      where ca.client_id = clients.id and ca.user_id = (select auth.uid())))
    )
  );
drop policy if exists "client contacts select by lookup" on public.client_contacts;
create policy "client contacts select by rank" on public.client_contacts
  for select to authenticated
  using (exists (select 1 from public.clients c where c.id = client_contacts.client_id
    and (private.can_view_module_all((select auth.uid()), 'clients')
      or (private.is_module_assigned_only((select auth.uid()), 'clients')
          and exists (select 1 from public.client_assignments ca
                      where ca.client_id = c.id and ca.user_id = (select auth.uid()))))));
drop trigger if exists trg_client_creator_access on public.clients;
