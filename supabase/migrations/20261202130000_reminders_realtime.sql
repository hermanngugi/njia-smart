-- Reminders subscribe to live changes (see src/components/reminders.tsx), but the table was
-- never added to the realtime publication, so changes in one tab never reached the others.
do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'reminders'
  ) then
    alter publication supabase_realtime add table public.reminders;
  end if;
end $$;
