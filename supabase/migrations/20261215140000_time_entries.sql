-- Manual time recording: hours against a client (and optionally a task).
-- Everyone records and edits their own; directors and admins can read everyone's.
create table if not exists public.time_entries (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  work_date date not null default current_date,
  client_id uuid references public.clients(id) on delete set null,
  task_id uuid references public.tasks(id) on delete set null,
  minutes integer not null check (minutes > 0 and minutes <= 1440),
  note text not null default '',
  billable boolean not null default true,
  created_at timestamptz not null default now()
);
create index if not exists time_entries_user_date_idx on public.time_entries (user_id, work_date desc);
create index if not exists time_entries_client_idx on public.time_entries (client_id, work_date desc);
alter table public.time_entries enable row level security;
create policy "time read" on public.time_entries for select to authenticated
  using (user_id = (select auth.uid()) or private.is_admin((select auth.uid())));
create policy "time insert" on public.time_entries for insert to authenticated
  with check (user_id = (select auth.uid()) and public.is_staff((select auth.uid())));
create policy "time update" on public.time_entries for update to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy "time delete" on public.time_entries for delete to authenticated
  using (user_id = (select auth.uid()) or private.is_admin((select auth.uid())));
grant select, insert, update, delete on public.time_entries to authenticated;
