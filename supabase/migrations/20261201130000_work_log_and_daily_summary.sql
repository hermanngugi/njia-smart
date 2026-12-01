-- Work done outside the other modules: monthly targets, a work log that Directors
-- verify, and an optional daily summary. Directors and Admins see everything;
-- everyone else sees only their own records.

create table if not exists public.work_targets (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  period date not null check (period = date_trunc('month', period)::date),
  title text not null check (btrim(title) <> ''),
  target_qty integer not null check (target_qty between 1 and 10000),
  created_by uuid default auth.uid() references public.profiles(id) on delete set null,
  created_at timestamptz not null default now()
);

create table if not exists public.work_logs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references public.profiles(id) on delete cascade,
  work_date date not null,
  title text not null check (btrim(title) <> ''),
  details text,
  quantity integer not null default 1 check (quantity between 1 and 1000),
  target_id uuid references public.work_targets(id) on delete set null,
  evidence_url text check (evidence_url ~* '^https?://'),
  status text not null default 'submitted' check (status in ('submitted', 'approved', 'returned')),
  review_note text,
  verified_by uuid references public.profiles(id) on delete set null,
  verified_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.daily_summaries (
  user_id uuid not null default auth.uid() references public.profiles(id) on delete cascade,
  summary_date date not null,
  done text,
  stuck text,
  next_up text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (user_id, summary_date),
  check (btrim(coalesce(done, '') || coalesce(stuck, '') || coalesce(next_up, '')) <> '')
);

create index if not exists work_targets_user_period_idx on public.work_targets (user_id, period);
create index if not exists work_targets_created_by_idx on public.work_targets (created_by);
create index if not exists work_logs_user_date_idx on public.work_logs (user_id, work_date desc);
create index if not exists work_logs_pending_idx on public.work_logs (work_date) where status = 'submitted';
create index if not exists work_logs_target_idx on public.work_logs (target_id);
create index if not exists work_logs_verified_by_idx on public.work_logs (verified_by);
create index if not exists daily_summaries_date_idx on public.daily_summaries (summary_date);

-- Whatever the browser sends, an entry written by its owner is always unverified.
create or replace function public.tg_work_log_guard()
returns trigger language plpgsql set search_path to 'public' as $function$
declare today date := (now() at time zone 'Africa/Nairobi')::date;
begin
  new.updated_at := clock_timestamp();
  -- Direct writes by a signed-in person. The review function runs as the owner and skips this.
  if current_user = 'authenticated' then
    if tg_op = 'UPDATE' then
      if old.status = 'approved' then
        raise exception 'Verified work cannot be changed' using errcode = '42501';
      end if;
      new.user_id := old.user_id;
      new.created_at := old.created_at;
    else
      new.created_at := now();
    end if;
    if (tg_op = 'INSERT' or new.work_date is distinct from old.work_date)
       and (new.work_date > today or new.work_date < today - 31) then
      raise exception 'The work date must be within the last 31 days';
    end if;
    if new.target_id is not null and not exists (
      select 1 from public.work_targets t
      where t.id = new.target_id and t.user_id = new.user_id
        and t.period = date_trunc('month', new.work_date)::date) then
      raise exception 'Choose a target of yours for the same month';
    end if;
    new.status := 'submitted';
    new.review_note := null;
    new.verified_by := null;
    new.verified_at := null;
  end if;
  return new;
end $function$;
drop trigger if exists work_log_guard on public.work_logs;
create trigger work_log_guard before insert or update on public.work_logs
  for each row execute function public.tg_work_log_guard();

create or replace function public.tg_daily_summary_touch()
returns trigger language plpgsql set search_path to 'public' as $function$
begin new.updated_at := now(); return new; end $function$;
drop trigger if exists daily_summary_touch on public.daily_summaries;
create trigger daily_summary_touch before update on public.daily_summaries
  for each row execute function public.tg_daily_summary_touch();

revoke all on function public.tg_work_log_guard(), public.tg_daily_summary_touch() from public, anon, authenticated;

alter table public.work_targets enable row level security;
alter table public.work_logs enable row level security;
alter table public.daily_summaries enable row level security;
revoke all on public.work_targets, public.work_logs, public.daily_summaries from anon, authenticated;
grant select, insert, update, delete on public.work_targets, public.work_logs, public.daily_summaries to authenticated;

create policy "work targets read" on public.work_targets for select to authenticated
  using (user_id = (select auth.uid()) or private.is_admin((select auth.uid())));
create policy "work targets add" on public.work_targets for insert to authenticated
  with check (private.has_role((select auth.uid()), 'director') and created_by = (select auth.uid()));
create policy "work targets change" on public.work_targets for update to authenticated
  using (private.has_role((select auth.uid()), 'director'))
  with check (private.has_role((select auth.uid()), 'director'));
create policy "work targets remove" on public.work_targets for delete to authenticated
  using (private.has_role((select auth.uid()), 'director'));

create policy "work logs read" on public.work_logs for select to authenticated
  using (user_id = (select auth.uid()) or private.is_admin((select auth.uid())));
create policy "work logs add" on public.work_logs for insert to authenticated
  with check (user_id = (select auth.uid()) and private.is_staff((select auth.uid())));
create policy "work logs change own" on public.work_logs for update to authenticated
  using (user_id = (select auth.uid()) and status <> 'approved' and private.is_staff((select auth.uid())))
  with check (user_id = (select auth.uid()));
create policy "work logs remove own" on public.work_logs for delete to authenticated
  using (user_id = (select auth.uid()) and status <> 'approved' and private.is_staff((select auth.uid())));

create policy "daily summaries read" on public.daily_summaries for select to authenticated
  using (user_id = (select auth.uid()) or private.is_admin((select auth.uid())));
create policy "daily summaries add own" on public.daily_summaries for insert to authenticated
  with check (user_id = (select auth.uid()) and private.is_staff((select auth.uid()))
    and summary_date between (now() at time zone 'Africa/Nairobi')::date - 7 and (now() at time zone 'Africa/Nairobi')::date);
create policy "daily summaries change own" on public.daily_summaries for update to authenticated
  using (user_id = (select auth.uid()) and private.is_staff((select auth.uid()))
    and summary_date >= (now() at time zone 'Africa/Nairobi')::date - 7)
  with check (user_id = (select auth.uid())
    and summary_date between (now() at time zone 'Africa/Nairobi')::date - 7 and (now() at time zone 'Africa/Nairobi')::date);

-- Directors verify. Nobody verifies their own work.
create or replace function private.review_work_log(_id uuid, _approve boolean, _note text, _seen timestamptz)
returns void language plpgsql security definer set search_path to 'public' as $function$
declare w public.work_logs; me uuid := auth.uid();
begin
  if me is null or not private.has_role(me, 'director') then
    raise exception 'Only a Director can verify work' using errcode = '42501';
  end if;
  select * into w from public.work_logs where id = _id for update;
  if not found then raise exception 'Entry not found'; end if;
  if w.user_id = me then raise exception 'Another Director must verify your own work' using errcode = '42501'; end if;
  if w.updated_at is distinct from _seen then
    raise exception 'This entry changed after you opened it. Check it again';
  end if;
  if _approve is null then raise exception 'Choose approve or return'; end if;
  if _approve and w.status <> 'submitted' then raise exception 'Only work awaiting review can be approved'; end if;
  if not _approve and w.status = 'returned' then raise exception 'Already returned'; end if;
  if not _approve and nullif(btrim(_note), '') is null then raise exception 'Say why you are returning it'; end if;
  update public.work_logs set
    status = case when _approve then 'approved' else 'returned' end,
    review_note = nullif(btrim(_note), ''), verified_by = me, verified_at = now()
  where id = _id;
  if not _approve then
    insert into public.notifications(user_id, type, title, body, link, actor_id)
    values (w.user_id, 'work_returned', 'Work entry returned', w.title || ' - ' || btrim(_note), '/work', me);
  end if;
end $function$;

create or replace function public.review_work_log(_id uuid, _approve boolean, _note text, _seen timestamptz)
returns void language sql set search_path to 'pg_catalog' as
$$ select private.review_work_log(_id, _approve, _note, _seen) $$;

revoke all on function private.review_work_log(uuid, boolean, text, timestamptz),
  public.review_work_log(uuid, boolean, text, timestamptz) from public, anon;
grant execute on function private.review_work_log(uuid, boolean, text, timestamptz),
  public.review_work_log(uuid, boolean, text, timestamptz) to authenticated;

alter publication supabase_realtime add table public.work_targets, public.work_logs, public.daily_summaries;
