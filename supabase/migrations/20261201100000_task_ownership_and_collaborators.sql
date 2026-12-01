-- Only the owner (assignee), giver, supervisor, Director/Admin, a step owner or a collaborator
-- may change a task. Everyone else can read it and add notes, join as a collaborator, or take over.

create table if not exists public.task_collaborators (
  task_id uuid not null references public.tasks(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  added_by uuid,
  created_at timestamptz not null default now(),
  primary key (task_id, user_id)
);
alter table public.task_collaborators enable row level security;
drop policy if exists "task collaborators read" on public.task_collaborators;
create policy "task collaborators read" on public.task_collaborators
  for select to authenticated using (private.task_can_view(task_id, (select auth.uid())));
-- no write policies: joining / leaving / removing go through the functions below

create or replace function private.task_has_access(_task_id uuid, _user_id uuid)
returns boolean language sql stable security definer set search_path to 'public' as $function$
  select coalesce(_user_id is not null and (
    public.is_admin(_user_id)
    or exists (select 1 from public.tasks t where t.id = _task_id
         and (t.assigned_to = _user_id or t.created_by = _user_id or t.supervisor_id = _user_id))
    or exists (select 1 from public.task_subtasks s where s.task_id = _task_id and s.assigned_to = _user_id)
    or exists (select 1 from public.task_collaborators c where c.task_id = _task_id and c.user_id = _user_id)
  ), false);
$function$;

create or replace function private.join_task_collaboration(_task_id uuid, _reason text)
returns void language plpgsql security definer set search_path to 'public' as $function$
declare t public.tasks; me uuid := auth.uid(); my_name text;
begin
  if me is null or not private.is_staff(me) then raise exception 'Only staff can join a task' using errcode = '42501'; end if;
  if nullif(btrim(_reason), '') is null then raise exception 'Say what you will help with'; end if;
  select * into t from public.tasks where id = _task_id;
  if not found or not private.task_can_view(_task_id, me) or not private.can_access_client(t.client_id) then
    raise exception 'Task not available' using errcode = '42501';
  end if;
  if t.status::text in ('done','cancelled') then raise exception 'This task is closed'; end if;
  if private.task_has_access(_task_id, me) then raise exception 'You already work on this task'; end if;
  insert into public.task_collaborators(task_id, user_id, added_by) values (_task_id, me, me) on conflict do nothing;
  select full_name into my_name from public.profiles where id = me;
  insert into public.task_comments(task_id, author_id, kind, body)
  values (_task_id, me, 'system', coalesce(my_name,'A colleague') || ' joined as a collaborator. ' || btrim(_reason));
  insert into public.notifications(user_id, type, title, body, link, actor_id)
  select distinct u, 'task_collaborator', coalesce(my_name,'A colleague') || ' joined a task as a collaborator', t.title || ' - ' || btrim(_reason), '/tasks?task=' || _task_id, me
  from unnest(array[t.assigned_to, t.created_by, t.supervisor_id]) u where u is not null and u <> me;
end $function$;

create or replace function private.remove_task_collaborator(_task_id uuid, _user_id uuid)
returns void language plpgsql security definer set search_path to 'public' as $function$
declare me uuid := auth.uid(); who text;
begin
  if me is null then raise exception 'Authentication required' using errcode = '42501'; end if;
  if _user_id <> me and not private.task_is_lead(_task_id, me) then
    raise exception 'Only the owner, giver, supervisor or Director/Admin can remove a collaborator' using errcode = '42501';
  end if;
  delete from public.task_collaborators where task_id = _task_id and user_id = _user_id;
  if found then
    select full_name into who from public.profiles where id = _user_id;
    insert into public.task_comments(task_id, author_id, kind, body)
    values (_task_id, me, 'system', coalesce(who,'A collaborator') || case when _user_id = me then ' left the task.' else ' was removed as a collaborator.' end);
  end if;
end $function$;

create or replace function public.join_task_collaboration(_task_id uuid, _reason text)
returns void language sql set search_path to 'pg_catalog' as $$ select private.join_task_collaboration(_task_id, _reason) $$;
create or replace function public.remove_task_collaborator(_task_id uuid, _user_id uuid)
returns void language sql set search_path to 'pg_catalog' as $$ select private.remove_task_collaborator(_task_id, _user_id) $$;

revoke all on function private.join_task_collaboration(uuid, text), private.remove_task_collaborator(uuid, uuid),
  public.join_task_collaboration(uuid, text), public.remove_task_collaborator(uuid, uuid) from public, anon;
grant execute on function private.join_task_collaboration(uuid, text), private.remove_task_collaborator(uuid, uuid),
  public.join_task_collaboration(uuid, text), public.remove_task_collaborator(uuid, uuid) to authenticated;
revoke all on public.task_collaborators from anon;
grant select on public.task_collaborators to authenticated;
