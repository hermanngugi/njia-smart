-- Performance records: a catalogue of work types with points, and one record per
-- piece of work (tasks, filings, audit steps, milestones, ICT tickets, logged work)
-- keeping the original due date, changes, completion, reopening and send-backs.
-- Records are written only by the database. Directors and Admins read them.

create table if not exists public.work_types (
  id uuid primary key default gen_random_uuid(),
  area text not null check (area in ('tax','audit','advisory','ict','accounting','marketing','admin','general')),
  name text not null check (btrim(name) <> ''),
  match_key text unique,          -- set for types the system applies by itself
  target_days integer check (target_days between 0 and 365), -- ICT tickets: days allowed
  active boolean not null default true,
  unique (area, name)
);

create table if not exists public.work_type_points (
  work_type_id uuid primary key references public.work_types(id) on delete cascade,
  points numeric(6,1) not null check (points between 0 and 1000)
);

alter table public.tasks add column if not exists work_type_id uuid references public.work_types(id) on delete set null;
alter table public.work_logs add column if not exists work_type_id uuid references public.work_types(id) on delete set null;
create index if not exists tasks_work_type_idx on public.tasks (work_type_id);
create index if not exists work_logs_work_type_idx on public.work_logs (work_type_id);

with seed(area, name, match_key, target_days, points) as (values
  ('tax','VAT return','tax_return:vat',null::int,3::numeric),
  ('tax','PAYE return','tax_return:paye',null,3),
  ('tax','Corporation tax return','tax_return:corp_tax',null,8),
  ('tax','Income tax return','tax_return:income_tax',null,5),
  ('tax','Turnover tax return','tax_return:tot',null,2),
  ('tax','Withholding tax return','tax_return:wht',null,2),
  ('tax','Rental income return','tax_return:rental',null,2),
  ('tax','Monthly rental income return','tax_return:mri',null,2),
  ('tax','Nil return','tax_return:nil',null,1),
  ('tax','NSSF return','tax_return:nssf',null,1),
  ('tax','SHA return','tax_return:sha',null,1),
  ('tax','eTIMS filing','tax_return:etims',null,2),
  ('tax','NITA return','tax_return:nita',null,1),
  ('tax','Excise duty return','tax_return:excise_duty',null,3),
  ('tax','Tax query or KRA follow-up',null,null,3),
  ('audit','Audit step','audit_step',null,3),
  ('audit','Audit planning',null,null,5),
  ('audit','Audit report',null,null,8),
  ('advisory','Advisory milestone','advisory_milestone',null,5),
  ('advisory','Advisory report or proposal',null,null,8),
  ('advisory','Client meeting',null,null,2),
  ('ict','Ticket: low priority','ict_ticket:Low',5,1),
  ('ict','Ticket: medium priority','ict_ticket:Medium',3,2),
  ('ict','Ticket: high priority','ict_ticket:High',2,3),
  ('ict','Ticket: critical','ict_ticket:Critical',1,5),
  ('ict','ICT project milestone','service_milestone:ict',null,5),
  ('ict','System maintenance',null,null,2),
  ('accounting','Outsourced accounting milestone','service_milestone:outsourced_accounting',null,4),
  ('accounting','Payroll milestone','service_milestone:payroll_management',null,3),
  ('accounting','Financial management milestone','service_milestone:financial_business_management',null,4),
  ('accounting','Bookkeeping or reconciliation',null,null,3),
  ('accounting','Invoicing',null,null,1),
  ('marketing','Social media post',null,null,1),
  ('marketing','Design or flyer',null,null,2),
  ('marketing','Video',null,null,5),
  ('marketing','Article or newsletter',null,null,4),
  ('marketing','Event or campaign',null,null,8),
  ('admin','Filing and records',null,null,1),
  ('admin','Errand or delivery',null,null,1),
  ('admin','Meeting support or minutes',null,null,2),
  ('admin','Procurement',null,null,2),
  ('general','Small piece of work',null,null,1),
  ('general','Medium piece of work',null,null,3),
  ('general','Large piece of work',null,null,8)
), added as (
  insert into public.work_types(area, name, match_key, target_days)
  select area, name, match_key, target_days from seed
  on conflict (area, name) do nothing
  returning id, area, name
)
insert into public.work_type_points(work_type_id, points)
select a.id, s.points from added a join seed s using (area, name);

create table if not exists public.work_items (
  source text not null check (source in ('task','tax_return','audit_step','advisory_milestone','service_milestone','ict_ticket','work_log')),
  source_id uuid not null,
  area text not null,
  title text not null,
  client_id uuid,
  owner_id uuid references public.profiles(id) on delete set null,
  created_by uuid,
  work_type_id uuid references public.work_types(id) on delete set null,
  type_locked boolean not null default false, -- a Director chose the type
  quantity integer not null default 1,
  state text,
  started_at timestamptz,
  original_due date,
  current_due date,
  due_changes integer not null default 0,
  completed_at timestamptz,
  points numeric(10,1),           -- fixed when completed
  sent_back_count integer not null default 0,
  reopened_count integer not null default 0,
  cancelled boolean not null default false,
  backfilled boolean not null default false, -- earlier history is unknown
  removed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (source, source_id)
);
create index if not exists work_items_owner_idx on public.work_items (owner_id, completed_at);
create index if not exists work_items_completed_idx on public.work_items (completed_at);
create index if not exists work_items_open_idx on public.work_items (current_due) where completed_at is null;
create index if not exists work_items_type_idx on public.work_items (work_type_id);

create table if not exists public.work_item_events (
  id bigint generated always as identity primary key,
  source text not null,
  source_id uuid not null,
  kind text not null check (kind in ('due_changed','completed','reopened','sent_back','owner_changed','type_changed')),
  from_value text,
  to_value text,
  reason text,
  actor_id uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default clock_timestamp(),
  foreign key (source, source_id) references public.work_items(source, source_id) on delete cascade
);
create index if not exists work_item_events_item_idx on public.work_item_events (source, source_id, created_at);
create index if not exists work_item_events_actor_idx on public.work_item_events (actor_id);

alter table public.work_types enable row level security;
alter table public.work_type_points enable row level security;
alter table public.work_items enable row level security;
alter table public.work_item_events enable row level security;
revoke all on public.work_types, public.work_type_points, public.work_items, public.work_item_events from anon, authenticated;
grant select on public.work_types, public.work_type_points, public.work_items, public.work_item_events to authenticated;
create policy "work types read" on public.work_types for select to authenticated
  using (private.is_staff((select auth.uid())));
create policy "work type points read" on public.work_type_points for select to authenticated
  using (private.is_admin((select auth.uid())));
create policy "work items read" on public.work_items for select to authenticated
  using (private.is_admin((select auth.uid())));
create policy "work item events read" on public.work_item_events for select to authenticated
  using (private.is_admin((select auth.uid())));

-- One shape for every kind of work.
create or replace function private.work_item_source(_source text, _id uuid)
returns table(area text, title text, client_id uuid, owner_id uuid, created_by uuid, match_key text,
  chosen_type uuid, quantity int, state text, started_at timestamptz, due date, done boolean,
  completed_at timestamptz, fallback_at timestamptz, cancelled boolean, created_at timestamptz)
language sql stable security definer set search_path to 'public' as $function$
  select 'general', t.title, t.client_id, t.assigned_to, t.created_by, null::text,
         t.work_type_id, 1, t.status::text, null::timestamptz, t.due_date, t.status::text = 'done',
         t.completed_at, t.updated_at, t.status::text = 'cancelled', t.created_at
    from public.tasks t where _source = 'task' and t.id = _id
  union all
  select 'tax', upper(replace(r.return_type::text, '_', ' ')) || ' - ' || coalesce(c.company_name, 'client'),
         r.client_id, r.assigned_to, r.created_by, 'tax_return:' || r.return_type::text,
         null, 1, r.status::text, r.docs_received_at, r.due_date, r.status::text = 'filed',
         r.filed_at, r.filed_at, false, r.created_at
    from public.tax_returns r left join public.clients c on c.id = r.client_id
   where _source = 'tax_return' and r.id = _id
  union all
  select 'audit', coalesce(d.title, p.procedure_id) || coalesce(' - ' || c.company_name, ''),
         e.client_id, p.assigned_to, p.created_by, 'audit_step',
         null, 1, p.status, null, p.due_date, p.status = 'completed',
         null, p.updated_at, p.status = 'not_applicable', p.created_at
    from public.audit_engagement_procedures p
    left join public.engagements e on e.id = p.engagement_id
    left join public.clients c on c.id = e.client_id
    left join public.audit_procedure_definitions d
      on d.pack_id = p.pack_id and d.pack_version = p.pack_version and d.procedure_id = p.procedure_id
   where _source = 'audit_step' and p.id = _id
  union all
  select 'advisory', m.title, a.client_id, m.assigned_to, a.created_by, 'advisory_milestone',
         null, 1, case when m.done then 'done' else 'open' end, null, m.due_date, coalesce(m.done, false),
         m.completed_at, m.completed_at, false, now()
    from public.advisory_milestones m left join public.advisory_projects a on a.id = m.project_id
   where _source = 'advisory_milestone' and m.id = _id
  union all
  select case when s.module = 'ict' then 'ict' else 'accounting' end, m.title, s.client_id,
         m.assigned_to, null, 'service_milestone:' || s.module,
         null, 1, case when m.done then 'done' else 'open' end, null, m.due_date, coalesce(m.done, false),
         m.completed_at, m.completed_at, false, m.created_at
    from public.service_milestones m left join public.service_projects s on s.id = m.project_id
   where _source = 'service_milestone' and m.id = _id
  union all
  select 'ict', k.title, null, k.assigned_to, k.reported_by, 'ict_ticket:' || k.priority,
         null, 1, k.status, null, null, k.status in ('Resolved','Closed'),
         null, k.updated_at, false, k.created_at
    from public.ict_tickets k where _source = 'ict_ticket' and k.id = _id
  union all
  select coalesce(y.area, 'general'), l.title, null, l.user_id, l.user_id, null,
         l.work_type_id, l.quantity, l.status, null, null, l.status = 'approved',
         (l.work_date + time '12:00') at time zone 'Africa/Nairobi', null, false, l.created_at
    from public.work_logs l left join public.work_types y on y.id = l.work_type_id
   where _source = 'work_log' and l.id = _id
$function$;

create or replace function private.sync_work_item(_source text, _id uuid, _backfill boolean default false)
returns void language plpgsql security definer set search_path to 'public' as $function$
declare
  s record; o public.work_items; had boolean;
  v_type uuid; v_area text; v_owner uuid; v_due date; v_done_at timestamptz; v_points numeric;
  v_sent boolean; v_reopen boolean; v_due_changed boolean; actor uuid;
begin
  select p.id into actor from public.profiles p where p.id = auth.uid();
  select * into o from public.work_items w where w.source = _source and w.source_id = _id for update;
  had := found;
  select * into s from private.work_item_source(_source, _id);
  if not found then
    update public.work_items set removed_at = now(), updated_at = now()
     where source = _source and source_id = _id;
    return;
  end if;

  if had and o.type_locked then v_type := o.work_type_id;
  else v_type := coalesce(s.chosen_type,
    (select y.id from public.work_types y where y.match_key = s.match_key));
  end if;
  v_area := case when s.area = 'general'
    then coalesce((select y.area from public.work_types y where y.id = v_type), 'general') else s.area end;

  -- A ticket's due date comes from its priority when it is first recorded.
  v_due := s.due;
  if _source = 'ict_ticket' then
    v_due := case when had then o.current_due else
      (select (s.created_at at time zone 'Africa/Nairobi')::date + y.target_days
         from public.work_types y where y.id = v_type) end;
  end if;

  if s.done then
    v_done_at := case
      when had and o.completed_at is not null then
        case when _source = 'work_log' then s.completed_at else coalesce(s.completed_at, o.completed_at) end
      when _backfill then coalesce(s.completed_at, s.fallback_at)
      else coalesce(s.completed_at, now()) end;
  end if;

  -- Credit stays with whoever owned the work when it was completed.
  v_owner := case when had and s.done and o.completed_at is not null and _source <> 'work_log'
    then coalesce(o.owner_id, s.owner_id) else s.owner_id end;

  -- Points are fixed at completion, so later changes to the catalogue do not rewrite history.
  if s.done then
    if had and o.points is not null and o.completed_at is not null
       and o.work_type_id is not distinct from v_type and o.quantity = s.quantity then
      v_points := o.points;
    else
      v_points := (select t.points * s.quantity from public.work_type_points t where t.work_type_id = v_type);
    end if;
  end if;

  v_due_changed := had and o.current_due is not null and o.current_due is distinct from v_due;
  v_reopen := had and o.completed_at is not null and not s.done and not s.cancelled;
  v_sent := had and o.state is distinct from s.state
    and ((_source = 'audit_step' and s.state = 'review_notes') or (_source = 'work_log' and s.state = 'returned'));

  insert into public.work_items as w (source, source_id, area, title, client_id, owner_id, created_by,
    work_type_id, quantity, state, started_at, original_due, current_due, completed_at, points,
    cancelled, backfilled, created_at)
  values (_source, _id, v_area, coalesce(s.title, '(untitled)'), s.client_id, v_owner, s.created_by,
    v_type, s.quantity, s.state, s.started_at, v_due, v_due, v_done_at, v_points,
    s.cancelled, _backfill, coalesce(s.created_at, now()))
  on conflict (source, source_id) do update set
    area = excluded.area, title = excluded.title, client_id = excluded.client_id,
    owner_id = excluded.owner_id, work_type_id = excluded.work_type_id, quantity = excluded.quantity,
    state = excluded.state, started_at = excluded.started_at,
    original_due = coalesce(w.original_due, excluded.current_due), current_due = excluded.current_due,
    due_changes = w.due_changes + v_due_changed::int,
    completed_at = excluded.completed_at, points = excluded.points,
    sent_back_count = w.sent_back_count + v_sent::int,
    reopened_count = w.reopened_count + v_reopen::int,
    cancelled = excluded.cancelled, removed_at = null, updated_at = now();

  if had then
    insert into public.work_item_events(source, source_id, kind, from_value, to_value, reason, actor_id)
    select _source, _id, e.kind, e.a, e.b, e.why, actor from (values
      (v_due_changed, 'due_changed', o.current_due::text, v_due::text, null::text),
      (s.done and o.completed_at is null, 'completed', o.state, s.state, null),
      (v_reopen, 'reopened', o.state, s.state, null),
      (v_sent, 'sent_back', o.state, s.state,
        case when _source = 'work_log' then (select review_note from public.work_logs where id = _id) end),
      (o.owner_id is distinct from v_owner, 'owner_changed', o.owner_id::text, v_owner::text, null)
    ) e(happened, kind, a, b, why) where e.happened;
  end if;
end $function$;

-- A problem in record keeping must never stop someone doing their work.
create or replace function private.tg_work_item()
returns trigger language plpgsql security definer set search_path to 'public' as $function$
begin
  begin
    if tg_op = 'DELETE' then perform private.sync_work_item(tg_argv[0], old.id);
    else perform private.sync_work_item(tg_argv[0], new.id);
    end if;
  exception when others then
    raise warning 'work record skipped for % %: %', tg_argv[0], tg_op, sqlerrm;
  end;
  return null;
end $function$;

do $$
declare x record; r record;
begin
  for x in select * from (values
    ('tasks','task'), ('tax_returns','tax_return'), ('audit_engagement_procedures','audit_step'),
    ('advisory_milestones','advisory_milestone'), ('service_milestones','service_milestone'),
    ('ict_tickets','ict_ticket'), ('work_logs','work_log')) v(tbl, src)
  loop
    execute format('drop trigger if exists zz_work_item on public.%I', x.tbl);
    execute format('create trigger zz_work_item after insert or update or delete on public.%I
      for each row execute function private.tg_work_item(%L)', x.tbl, x.src);
    -- Record what already exists.
    for r in execute format('select id from public.%I', x.tbl) loop
      perform private.sync_work_item(x.src, r.id, true);
    end loop;
  end loop;
end $$;

-- Director actions ---------------------------------------------------------

create or replace function private.send_back_work_item(_source text, _id uuid, _reason text)
returns void language plpgsql security definer set search_path to 'public' as $function$
declare w public.work_items; me uuid := auth.uid();
begin
  if me is null or not private.has_role(me, 'director') then
    raise exception 'Only a Director can send work back' using errcode = '42501';
  end if;
  if nullif(btrim(_reason), '') is null then raise exception 'Say what needs correcting'; end if;
  if _source = 'work_log' then raise exception 'Return logged work from the My Work review list'; end if;
  select * into w from public.work_items where source = _source and source_id = _id and removed_at is null for update;
  if not found then raise exception 'Work record not found'; end if;
  if w.owner_id is null then raise exception 'This work has no owner'; end if;
  if w.owner_id = me then raise exception 'Another Director must send back your own work' using errcode = '42501'; end if;
  update public.work_items set sent_back_count = sent_back_count + 1, updated_at = now()
   where source = _source and source_id = _id;
  insert into public.work_item_events(source, source_id, kind, reason, actor_id)
  values (_source, _id, 'sent_back', btrim(_reason), me);
  insert into public.notifications(user_id, type, title, body, link, actor_id)
  values (w.owner_id, 'work_sent_back', 'Work sent back for correction', w.title || ' - ' || btrim(_reason),
    case _source when 'task' then '/tasks?task=' || _id when 'tax_return' then '/tax?filing=' || _id
      when 'audit_step' then '/audit' when 'advisory_milestone' then '/advisory'
      when 'ict_ticket' then '/ict' else '/dashboard' end, me);
end $function$;

create or replace function private.set_work_item_type(_source text, _id uuid, _type uuid)
returns void language plpgsql security definer set search_path to 'public' as $function$
declare w public.work_items; y public.work_types; me uuid := auth.uid();
begin
  if me is null or not private.has_role(me, 'director') then
    raise exception 'Only a Director can change the work type' using errcode = '42501';
  end if;
  select * into w from public.work_items where source = _source and source_id = _id for update;
  if not found then raise exception 'Work record not found'; end if;
  if w.owner_id = me then raise exception 'Another Director must set the type of your own work' using errcode = '42501'; end if;
  select * into y from public.work_types where id = _type;
  if not found then raise exception 'Choose a work type'; end if;
  update public.work_items set work_type_id = y.id, type_locked = true,
    area = case when source in ('task','work_log') then y.area else area end,
    points = case when completed_at is null then null else
      (select p.points * w.quantity from public.work_type_points p where p.work_type_id = y.id) end,
    updated_at = now()
   where source = _source and source_id = _id;
  insert into public.work_item_events(source, source_id, kind, from_value, to_value, actor_id)
  values (_source, _id, 'type_changed',
    (select name from public.work_types where id = w.work_type_id), y.name, me);
end $function$;

create or replace function private.save_work_type(_id uuid, _area text, _name text, _points numeric, _target_days int, _active boolean)
returns void language plpgsql security definer set search_path to 'public' as $function$
declare v uuid := _id;
begin
  if auth.uid() is null or not private.has_role(auth.uid(), 'director') then
    raise exception 'Only a Director can change work types' using errcode = '42501';
  end if;
  if _points is null then raise exception 'Give the points'; end if;
  if v is null then
    insert into public.work_types(area, name, target_days, active)
    values (_area, btrim(_name), _target_days, coalesce(_active, true)) returning id into v;
  else
    -- Area and name of the built-in types stay as they are.
    update public.work_types set
      area = case when match_key is null then _area else area end,
      name = case when match_key is null then btrim(_name) else name end,
      target_days = _target_days,
      active = case when match_key is null then coalesce(_active, true) else true end
    where id = v;
    if not found then raise exception 'Work type not found'; end if;
  end if;
  insert into public.work_type_points(work_type_id, points) values (v, _points)
  on conflict (work_type_id) do update set points = excluded.points;
end $function$;

create or replace function public.send_back_work_item(_source text, _id uuid, _reason text)
returns void language sql set search_path to 'pg_catalog' as
$$ select private.send_back_work_item(_source, _id, _reason) $$;
create or replace function public.set_work_item_type(_source text, _id uuid, _type uuid)
returns void language sql set search_path to 'pg_catalog' as
$$ select private.set_work_item_type(_source, _id, _type) $$;
create or replace function public.save_work_type(_id uuid, _area text, _name text, _points numeric, _target_days int, _active boolean)
returns void language sql set search_path to 'pg_catalog' as
$$ select private.save_work_type(_id, _area, _name, _points, _target_days, _active) $$;

revoke all on function private.work_item_source(text, uuid), private.sync_work_item(text, uuid, boolean),
  private.tg_work_item() from public, anon, authenticated;
revoke all on function
  private.send_back_work_item(text, uuid, text), public.send_back_work_item(text, uuid, text),
  private.set_work_item_type(text, uuid, uuid), public.set_work_item_type(text, uuid, uuid),
  private.save_work_type(uuid, text, text, numeric, int, boolean), public.save_work_type(uuid, text, text, numeric, int, boolean)
  from public, anon;
grant execute on function
  private.send_back_work_item(text, uuid, text), public.send_back_work_item(text, uuid, text),
  private.set_work_item_type(text, uuid, uuid), public.set_work_item_type(text, uuid, uuid),
  private.save_work_type(uuid, text, text, numeric, int, boolean), public.save_work_type(uuid, text, text, numeric, int, boolean)
  to authenticated;

alter publication supabase_realtime add table public.work_items, public.work_types;
