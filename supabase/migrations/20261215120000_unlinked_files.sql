-- Files sitting in storage that no record points to (failed uploads, deleted records).
-- Admin-only list for the Documents tidy-up panel; deleting goes through the storage API.
create or replace function public.list_unlinked_files()
returns table(bucket text, name text, size bigint, created_at timestamptz)
language sql security definer set search_path = public, storage as $$
  select o.bucket_id::text, o.name, coalesce((o.metadata->>'size')::bigint, 0), o.created_at
    from storage.objects o
   where private.is_admin((select auth.uid()))
     and o.bucket_id = 'client-documents'
     and o.created_at < now() - interval '1 hour'
     and not exists (select 1 from public.documents d where d.file_path = o.name)
     and not exists (select 1 from public.advisory_milestone_documents a where a.file_path = o.name)
     and not exists (select 1 from public.service_milestone_documents m where m.file_path = o.name)
     and not exists (select 1 from public.engagement_letters e where e.signed_file_path = o.name)
   order by o.created_at desc
   limit 500
$$;
revoke all on function public.list_unlinked_files() from public, anon;
grant execute on function public.list_unlinked_files() to authenticated;
