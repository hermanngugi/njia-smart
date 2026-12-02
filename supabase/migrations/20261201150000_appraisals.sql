-- Quarterly appraisals. The system measures timeliness, quality and output from
-- work records; a Director rates discipline and judgement, confirms a score out
-- of 10 and releases it. Directors and Admins see the detail of other people;
-- everyone else sees only their own released score.

begin;

create table if not exists public.appraisal_settings (
  id boolean primary key default true check (id),
  timeliness int not null default 35 check (timeliness between 0 and 100),
  quality int not null default 25 check (quality between 0 and 100),
  output int not null default 20 check (output between 0 and 100),
  discipline int not null default 10 check (discipline between 0 and 100),
  judgement int not null default 10 check (judgement between 0 and 100),
  min_items int not null default 10 check (min_items between 1 and 1000),
  check (timeliness + quality + output + discipline + judgement = 100)
);
insert into public.appraisal_settings default values on conflict do nothing;

create table if not exists public.appraisals (
  user_id uuid not null references public.profiles(id) on delete cascade,
  quarter date not null check (extract(day from quarter) = 1 and extract(month from quarter) in (1,4,7,10)),
  expected_points numeric(10,1) check (expected_points > 0),
  discipline int not null check (discipline between 0 and 10),
  judgement int not null check (judgement between 0 and 10),
  note text not null check (btrim(note) <> ''),
  measures jsonb not null,             -- what the Director saw, kept as it was
  weights jsonb not null,
  proposed numeric,                    -- null when nothing could be measured
  computed_at timestamptz not null,
  status text not null default 'draft' check (status in ('draft','confirmed','released')),
  score int check (score between 1 and 10),
  reason text,
  confirmed_by uuid references public.profiles(id) on delete set null,
  confirmed_at timestamptz,
  released_by uuid references public.profiles(id) on delete set null,
  released_at timestamptz,
  updated_at timestamptz not null default clock_timestamp(),
  primary key (user_id, quarter),
  check (status = 'draft' or score is not null)
);

create table if not exists public.appraisal_events (
  id bigint generated always as identity primary key,
  user_id uuid not null references public.profiles(id) on delete cascade,
  quarter date not null,
  action text not null check (action in ('saved','confirmed','released','withdrawn')),
  score int,
  reason text,
  actor_id uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default clock_timestamp()
);
create index if not exists appraisal_events_item_idx on public.appraisal_events (user_id, quarter);
create index if not exists appraisal_events_actor_idx on public.appraisal_events (actor_id);
create index if not exists appraisals_quarter_idx on public.appraisals (quarter);
create index if not exists appraisals_confirmed_by_idx on public.appraisals (confirmed_by);
create index if not exists appraisals_released_by_idx on public.appraisals (released_by);

alter table public.appraisal_settings enable row level security;
alter table public.appraisals enable row level security;
alter table public.appraisal_events enable row level security;
revoke all on public.appraisal_settings, public.appraisals, public.appraisal_events from anon, authenticated;
grant select on public.appraisal_settings, public.appraisals, public.appraisal_events to authenticated;
drop policy if exists "appraisal settings read" on public.appraisal_settings;
create policy "appraisal settings read" on public.appraisal_settings for select to authenticated
  using (private.is_admin((select auth.uid())));
-- Nobody reads the detail of their own appraisal here.
drop policy if exists "appraisals read" on public.appraisals;
create policy "appraisals read" on public.appraisals for select to authenticated
  using (private.is_admin((select auth.uid())) and user_id <> (select auth.uid()));
drop policy if exists "appraisal events read" on public.appraisal_events;
create policy "appraisal events read" on public.appraisal_events for select to authenticated
  using (private.is_admin((select auth.uid())) and user_id <> (select auth.uid()));

-- Who owned a piece of work at a moment, from the recorded changes of owner.
create or replace function private.work_owner_at(_source text, _id uuid, _at timestamptz, _now uuid)
returns uuid language sql stable security definer set search_path to 'public' as $function$
  select case when e.id is null then _now else e.from_value::uuid end
    from (select 1) one
    left join lateral (select v.id, v.from_value from public.work_item_events v
                        where v.source = _source and v.source_id = _id
                          and v.kind = 'owner_changed' and v.created_at >= _at
                        order by v.created_at, v.id limit 1) e on true
$function$;

-- Measured parts of one person's quarter. Each rating is 0 to 10, or null when
-- there is not enough to go on.
create or replace function private.appraisal_measures(_user uuid, _quarter date, _expected numeric)
returns jsonb language plpgsql stable security definer set search_path to 'public' as $function$
declare
  q_end date := (_quarter + interval '3 months')::date;  -- first day after the quarter
  today date := (now() at time zone 'Africa/Nairobi')::date;
  from_ts timestamptz := _quarter::timestamp at time zone 'Africa/Nairobi';
  to_ts timestamptz := ((_quarter + interval '3 months')::date)::timestamp at time zone 'Africa/Nairobi';
  need int; due_n int; on_time int; checked int; clean int;
  pts numeric; met numeric; goal numeric; ratios numeric[] := '{}';
begin
  select s.min_items into need from public.appraisal_settings s;

  -- Timeliness: work first due in this quarter, judged against that first date.
  -- Work done on time counts for whoever finished it; late work counts for
  -- whoever held it when the date passed.
  select count(*), count(*) filter (where x.met_date) into due_n, on_time
    from (
      select coalesce((w.completed_at at time zone 'Africa/Nairobi')::date <= w.original_due, false) as met_date,
             w.source, w.source_id, w.owner_id, w.original_due
        from public.work_items w
       where w.removed_at is null and not w.cancelled
         and w.original_due >= _quarter and w.original_due < q_end
         and (w.original_due < today or w.completed_at is not null)
         -- Older audit steps, tickets and tasks have no trustworthy completion date.
         and not (w.backfilled and w.completed_at is not null
                  and w.source in ('task','audit_step','ict_ticket')
                  and not exists (select 1 from public.work_item_events e where e.source = w.source
                                   and e.source_id = w.source_id and e.kind = 'completed'))
    ) x
   where case when x.met_date then x.owner_id
         else private.work_owner_at(x.source, x.source_id,
                (x.original_due + 1)::timestamp at time zone 'Africa/Nairobi', x.owner_id) end = _user;

  -- Quality: work finished or corrected in this quarter that did not have to be
  -- redone. Each correction counts once, in its quarter, for whoever held the work.
  select count(*), count(*) filter (where x.redone_at is null) into checked, clean
    from (
      select w.source, w.source_id, w.owner_id,
             (select min(e.created_at) from public.work_item_events e
               where e.source = w.source and e.source_id = w.source_id
                 and e.kind in ('sent_back','reopened')
                 and e.created_at >= from_ts and e.created_at < to_ts) as redone_at,
             w.completed_at,
             -- Finished before records began: corrections would not have been noted.
             w.backfilled and not exists (select 1 from public.work_item_events e where e.source = w.source
               and e.source_id = w.source_id and e.kind = 'completed') as no_history
        from public.work_items w
       where w.removed_at is null and not w.cancelled
    ) x
   where (x.redone_at is not null
          or (x.completed_at >= from_ts and x.completed_at < to_ts and not x.no_history))
     and case when x.redone_at is null then x.owner_id
         else private.work_owner_at(x.source, x.source_id, x.redone_at, x.owner_id) end = _user;

  -- Output: points against the points expected, and verified work against targets.
  select coalesce(sum(w.points), 0) into pts
    from public.work_items w
   where w.owner_id = _user and w.removed_at is null and not w.cancelled
     and w.completed_at >= from_ts and w.completed_at < to_ts;
  select coalesce(sum(least(t.target_qty, coalesce(v.qty, 0))), 0), coalesce(sum(t.target_qty), 0)
    into met, goal
    from public.work_targets t
    left join lateral (select sum(l.quantity) as qty from public.work_logs l
                        where l.target_id = t.id and l.status = 'approved') v on true
   where t.user_id = _user and t.period >= _quarter and t.period < q_end;
  if _expected is not null then ratios := ratios || least(1, pts / _expected); end if;
  if goal > 0 then ratios := ratios || (met / goal); end if;

  return jsonb_build_object(
    'timeliness', jsonb_build_object('on_time', on_time, 'due', due_n,
      'rating', case when due_n >= need then round(10.0 * on_time / due_n, 2) end),
    'quality', jsonb_build_object('clean', clean, 'checked', checked,
      'rating', case when checked >= need then round(10.0 * clean / checked, 2) end),
    'output', jsonb_build_object('points', pts, 'expected', _expected, 'met', met, 'target', goal,
      'rating', (select round(10 * avg(r), 2) from unnest(ratios) r)));
end $function$;

create or replace function private.require_director(_subject uuid)
returns uuid language plpgsql stable security definer set search_path to 'public' as $function$
declare me uuid := auth.uid();
begin
  if me is null or not private.has_role(me, 'director') then
    raise exception 'Only a Director can do this' using errcode = '42501';
  end if;
  if _subject = me then
    raise exception 'Another Director must handle your own appraisal' using errcode = '42501';
  end if;
  return me;
end $function$;

-- Measures for everyone else, before anything is saved.
create or replace function private.appraisal_preview(_quarter date)
returns table(user_id uuid, full_name text, measures jsonb)
language plpgsql stable security definer set search_path to 'public' as $function$
begin
  if auth.uid() is null or not private.is_admin(auth.uid()) then
    raise exception 'Only Directors and Admins can see appraisals' using errcode = '42501';
  end if;
  return query
    select p.id, p.full_name::text, private.appraisal_measures(p.id, _quarter, a.expected_points)
      from public.profiles p
      left join public.appraisals a on a.user_id = p.id and a.quarter = _quarter
     where p.id <> auth.uid() and private.is_staff(p.id)
     order by p.full_name, p.id;
end $function$;

create or replace function private.save_appraisal(_user uuid, _quarter date, _expected numeric,
  _discipline int, _judgement int, _note text, _seen timestamptz)
returns void language plpgsql security definer set search_path to 'public' as $function$
declare
  me uuid := private.require_director(_user);
  s public.appraisal_settings; m jsonb; total numeric := 0; weight numeric := 0; measured int := 0;
  part record; was record;
begin
  if _quarter > (now() at time zone 'Africa/Nairobi')::date then
    raise exception 'That quarter has not started';
  end if;
  if not private.is_staff(_user) then raise exception 'Choose a staff member'; end if;
  if _discipline is null or _judgement is null then raise exception 'Give both ratings'; end if;
  if nullif(btrim(_note), '') is null then raise exception 'Explain your ratings'; end if;
  if _expected is not null and _expected < 1 then raise exception 'Expected points must be at least 1'; end if;
  -- One save at a time for each person, including the very first.
  perform pg_advisory_xact_lock(hashtextextended(_user::text || _quarter::text, 0));
  select a.status, a.updated_at into was from public.appraisals a
   where a.user_id = _user and a.quarter = _quarter for update;
  if was.status = 'released' then raise exception 'Withdraw the released score before changing it'; end if;
  if was.updated_at is distinct from _seen then raise exception 'This appraisal changed. Open it again.'; end if;
  select * into s from public.appraisal_settings;
  m := private.appraisal_measures(_user, _quarter, _expected);
  for part in select * from (values
      ((m #>> '{timeliness,rating}')::numeric, s.timeliness, true),
      ((m #>> '{quality,rating}')::numeric, s.quality, true),
      ((m #>> '{output,rating}')::numeric, s.output, true),
      (_discipline::numeric, s.discipline, false),
      (_judgement::numeric, s.judgement, false)) v(rating, w, is_measure)
  loop
    if part.rating is not null then
      total := total + part.rating * part.w;
      weight := weight + part.w;
      if part.is_measure and part.w > 0 then measured := measured + 1; end if;
    end if;
  end loop;

  insert into public.appraisals as a (user_id, quarter, expected_points, discipline, judgement, note,
    measures, weights, proposed, computed_at)
  values (_user, _quarter, _expected, _discipline, _judgement, btrim(_note), m,
    to_jsonb(s) - 'id' || jsonb_build_object('covered', weight),
    case when measured > 0 then total / weight end, clock_timestamp())
  on conflict (user_id, quarter) do update set
    expected_points = excluded.expected_points, discipline = excluded.discipline,
    judgement = excluded.judgement, note = excluded.note, measures = excluded.measures,
    weights = excluded.weights, proposed = excluded.proposed, computed_at = excluded.computed_at,
    status = 'draft', score = null, reason = null, confirmed_by = null, confirmed_at = null,
    updated_at = clock_timestamp();
  insert into public.appraisal_events(user_id, quarter, action, actor_id)
  values (_user, _quarter, 'saved', me);
end $function$;

create or replace function private.confirm_appraisal(_user uuid, _quarter date, _score int,
  _reason text, _seen timestamptz)
returns void language plpgsql security definer set search_path to 'public' as $function$
declare
  me uuid := private.require_director(_user);
  a public.appraisals;
  ends timestamptz := ((_quarter + interval '3 months')::date)::timestamp at time zone 'Africa/Nairobi';
begin
  select * into a from public.appraisals where user_id = _user and quarter = _quarter for update;
  if not found then raise exception 'Save the ratings first'; end if;
  if not private.is_staff(_user) then raise exception 'This person is no longer staff'; end if;
  if a.status <> 'draft' then raise exception 'This score is already confirmed'; end if;
  if a.updated_at is distinct from _seen then raise exception 'This appraisal changed. Open it again.'; end if;
  if now() < ends then raise exception 'Scores can be confirmed after the quarter ends'; end if;
  if a.computed_at < ends then raise exception 'Save again to include the whole quarter'; end if;
  if exists (select 1 from public.work_logs l where l.user_id = _user and l.status = 'submitted'
              and l.work_date >= _quarter and l.work_date < (_quarter + interval '3 months')::date) then
    raise exception 'Verify or return this person''s logged work for the quarter first';
  end if;
  if private.appraisal_measures(_user, _quarter, a.expected_points) is distinct from a.measures then
    raise exception 'The figures have changed since the ratings were saved. Save again.';
  end if;
  if _score is null or _score not between 1 and 10 then raise exception 'Give a score from 1 to 10'; end if;
  if (a.proposed is null or _score <> greatest(1, round(a.proposed))) and nullif(btrim(_reason), '') is null then
    raise exception 'Give a reason for a score that differs from the proposed one';
  end if;
  update public.appraisals set status = 'confirmed', score = _score, reason = nullif(btrim(_reason), ''),
    confirmed_by = me, confirmed_at = now(), updated_at = clock_timestamp()
   where user_id = _user and quarter = _quarter;
  insert into public.appraisal_events(user_id, quarter, action, score, reason, actor_id)
  values (_user, _quarter, 'confirmed', _score, nullif(btrim(_reason), ''), me);
end $function$;

create or replace function private.release_appraisal(_user uuid, _quarter date, _seen timestamptz)
returns void language plpgsql security definer set search_path to 'public' as $function$
declare me uuid := private.require_director(_user); v int;
begin
  if not private.is_staff(_user) then raise exception 'This person is no longer staff'; end if;
  update public.appraisals set status = 'released', released_by = me, released_at = now(),
    updated_at = clock_timestamp()
   where user_id = _user and quarter = _quarter and status = 'confirmed' and updated_at = _seen
  returning score into v;
  if not found then raise exception 'Only the confirmed score you are looking at can be released. Open it again.'; end if;
  insert into public.appraisal_events(user_id, quarter, action, score, actor_id)
  values (_user, _quarter, 'released', v, me);
  insert into public.notifications(user_id, type, title, body, link, actor_id)
  values (_user, 'appraisal_released', 'Your appraisal score is ready',
    'Q' || extract(quarter from _quarter) || ' ' || extract(year from _quarter), '/work', me);
end $function$;

create or replace function private.withdraw_appraisal(_user uuid, _quarter date, _reason text)
returns void language plpgsql security definer set search_path to 'public' as $function$
declare me uuid := private.require_director(_user); v int;
begin
  if nullif(btrim(_reason), '') is null then raise exception 'Say why you are withdrawing it'; end if;
  update public.appraisals set status = 'confirmed', released_by = null, released_at = null,
    updated_at = clock_timestamp()
   where user_id = _user and quarter = _quarter and status = 'released'
  returning score into v;
  if not found then raise exception 'This score has not been released'; end if;
  insert into public.appraisal_events(user_id, quarter, action, score, reason, actor_id)
  values (_user, _quarter, 'withdrawn', v, btrim(_reason), me);
end $function$;

create or replace function private.save_appraisal_settings(_timeliness int, _quality int, _output int,
  _discipline int, _judgement int, _min_items int)
returns void language plpgsql security definer set search_path to 'public' as $function$
begin
  if auth.uid() is null or not private.has_role(auth.uid(), 'director') then
    raise exception 'Only a Director can change the weights' using errcode = '42501';
  end if;
  if _timeliness + _quality + _output + _discipline + _judgement is distinct from 100 then
    raise exception 'The weights must add up to 100';
  end if;
  update public.appraisal_settings set timeliness = _timeliness, quality = _quality, output = _output,
    discipline = _discipline, judgement = _judgement, min_items = _min_items where id;
end $function$;

-- The only appraisal information a person gets about themselves.
create or replace function private.my_appraisal_scores()
returns table(quarter date, score int)
language sql stable security definer set search_path to 'public' as $function$
  select a.quarter, a.score from public.appraisals a
   where a.user_id = auth.uid() and a.status = 'released' and private.is_staff(auth.uid())
   order by a.quarter desc
$function$;

create or replace function public.appraisal_preview(_quarter date)
returns table(user_id uuid, full_name text, measures jsonb) language sql stable set search_path to 'pg_catalog' as
$$ select * from private.appraisal_preview(_quarter) $$;
create or replace function public.save_appraisal(_user uuid, _quarter date, _expected numeric,
  _discipline int, _judgement int, _note text, _seen timestamptz)
returns void language sql set search_path to 'pg_catalog' as
$$ select private.save_appraisal(_user, _quarter, _expected, _discipline, _judgement, _note, _seen) $$;
create or replace function public.confirm_appraisal(_user uuid, _quarter date, _score int,
  _reason text, _seen timestamptz)
returns void language sql set search_path to 'pg_catalog' as
$$ select private.confirm_appraisal(_user, _quarter, _score, _reason, _seen) $$;
create or replace function public.release_appraisal(_user uuid, _quarter date, _seen timestamptz)
returns void language sql set search_path to 'pg_catalog' as
$$ select private.release_appraisal(_user, _quarter, _seen) $$;
create or replace function public.withdraw_appraisal(_user uuid, _quarter date, _reason text)
returns void language sql set search_path to 'pg_catalog' as
$$ select private.withdraw_appraisal(_user, _quarter, _reason) $$;
create or replace function public.save_appraisal_settings(_timeliness int, _quality int, _output int,
  _discipline int, _judgement int, _min_items int)
returns void language sql set search_path to 'pg_catalog' as
$$ select private.save_appraisal_settings(_timeliness, _quality, _output, _discipline, _judgement, _min_items) $$;
create or replace function public.my_appraisal_scores()
returns table(quarter date, score int) language sql stable set search_path to 'pg_catalog' as
$$ select * from private.my_appraisal_scores() $$;

revoke all on function private.appraisal_measures(uuid, date, numeric), private.require_director(uuid),
  private.work_owner_at(text, uuid, timestamptz, uuid)
  from public, anon, authenticated;
revoke all on function
  private.appraisal_preview(date), public.appraisal_preview(date),
  private.save_appraisal(uuid, date, numeric, int, int, text, timestamptz), public.save_appraisal(uuid, date, numeric, int, int, text, timestamptz),
  private.confirm_appraisal(uuid, date, int, text, timestamptz), public.confirm_appraisal(uuid, date, int, text, timestamptz),
  private.release_appraisal(uuid, date, timestamptz), public.release_appraisal(uuid, date, timestamptz),
  private.withdraw_appraisal(uuid, date, text), public.withdraw_appraisal(uuid, date, text),
  private.save_appraisal_settings(int, int, int, int, int, int), public.save_appraisal_settings(int, int, int, int, int, int),
  private.my_appraisal_scores(), public.my_appraisal_scores()
  from public, anon;
grant execute on function
  private.appraisal_preview(date), public.appraisal_preview(date),
  private.save_appraisal(uuid, date, numeric, int, int, text, timestamptz), public.save_appraisal(uuid, date, numeric, int, int, text, timestamptz),
  private.confirm_appraisal(uuid, date, int, text, timestamptz), public.confirm_appraisal(uuid, date, int, text, timestamptz),
  private.release_appraisal(uuid, date, timestamptz), public.release_appraisal(uuid, date, timestamptz),
  private.withdraw_appraisal(uuid, date, text), public.withdraw_appraisal(uuid, date, text),
  private.save_appraisal_settings(int, int, int, int, int, int), public.save_appraisal_settings(int, int, int, int, int, int),
  private.my_appraisal_scores(), public.my_appraisal_scores()
  to authenticated;

-- Nobody sets, changes or removes their own targets: targets feed appraisals.
drop policy if exists "targets not own insert" on public.work_targets;
create policy "targets not own insert" on public.work_targets as restrictive for insert to authenticated
  with check (user_id <> (select auth.uid()));
drop policy if exists "targets not own update" on public.work_targets;
create policy "targets not own update" on public.work_targets as restrictive for update to authenticated
  using (user_id <> (select auth.uid())) with check (user_id <> (select auth.uid()));
drop policy if exists "targets not own delete" on public.work_targets;
create policy "targets not own delete" on public.work_targets as restrictive for delete to authenticated
  using (user_id <> (select auth.uid()));

commit;
