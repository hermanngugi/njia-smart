-- Done / snoozed state for calendar and task-deadline alarms, per user, across devices.
create table if not exists public.reminder_acks (
  user_id uuid not null references auth.users(id) on delete cascade default auth.uid(),
  key text not null check (length(key) <= 200),
  state text not null check (length(state) <= 40), -- 'done' or an ISO snooze-until time
  updated_at timestamptz not null default now(),
  primary key (user_id, key)
);
alter table public.reminder_acks enable row level security;
revoke all on public.reminder_acks from anon;
grant select, insert, update, delete on public.reminder_acks to authenticated;
drop policy if exists "reminder acks own" on public.reminder_acks;
create policy "reminder acks own" on public.reminder_acks for all to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));
