-- Completion times are set by the system, so scores cannot be changed by editing dates.
-- Cancelling work is written to the work history so Directors can review it.

begin;

create or replace function private.guard_completion_time()
returns trigger language plpgsql security definer set search_path to 'public' as $function$
declare admin boolean := private.is_admin(auth.uid());
begin
  if tg_table_name = 'tasks' then
    if old.status::text = 'done' and new.status::text = 'done' then
      new.completed_at := old.completed_at;
    end if;
  elsif tg_table_name = 'tax_returns' then
    if old.status::text = 'filed' and new.status::text = 'filed' and not admin then
      new.filed_at := old.filed_at;
    elsif new.status::text = 'filed' and old.status::text is distinct from 'filed' and not admin then
      new.filed_at := now();
    end if;
  elsif tg_table_name = 'service_milestones' then
    if new.done is distinct from old.done and not admin then
      new.completed_at := case when new.done then now() end;
    elsif new.completed_at is distinct from old.completed_at and not admin then
      new.completed_at := old.completed_at;
    end if;
  end if;
  return new;
end $function$;
revoke all on function private.guard_completion_time() from public, anon, authenticated;

drop trigger if exists zz_guard_completion on public.tasks;
create trigger zz_guard_completion before update on public.tasks
  for each row execute function private.guard_completion_time();
drop trigger if exists zz_guard_completion on public.tax_returns;
create trigger zz_guard_completion before update on public.tax_returns
  for each row execute function private.guard_completion_time();
drop trigger if exists zz_guard_completion on public.service_milestones;
create trigger zz_guard_completion before update on public.service_milestones
  for each row execute function private.guard_completion_time();

alter table public.work_item_events drop constraint if exists work_item_events_kind_check;
alter table public.work_item_events add constraint work_item_events_kind_check
  check (kind in ('due_changed','completed','reopened','sent_back','owner_changed','type_changed','cancelled'));

-- Same as before, plus a 'cancelled' event.
do $$
declare d text := pg_get_functiondef('private.sync_work_item(text,uuid,boolean)'::regprocedure);
begin
  if position('''cancelled'', null, null' in d) = 0 then
    d := replace(d, '(o.owner_id is distinct from v_owner, ''owner_changed'', o.owner_id::text, v_owner::text, null)',
      '(o.owner_id is distinct from v_owner, ''owner_changed'', o.owner_id::text, v_owner::text, null),
      (s.cancelled and not o.cancelled, ''cancelled'', o.state, s.state, null)');
    execute d;
  end if;
end $$;

commit;
