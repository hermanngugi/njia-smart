-- Send join/leave changes live, so a joined task shows up without a page reload.
do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'task_collaborators'
  ) then
    alter publication supabase_realtime add table public.task_collaborators;
  end if;
end $$;
