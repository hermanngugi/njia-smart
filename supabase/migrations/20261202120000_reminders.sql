-- Personal reminders. Each person sees and changes only their own.

create table if not exists public.reminders (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references public.profiles(id) on delete cascade,
  title text not null check (btrim(title) <> '' and length(title) <= 200),
  note text check (length(note) <= 1000),
  remind_at timestamptz not null,
  repeat text not null default 'none' check (repeat in ('none','daily','weekly','monthly')),
  snoozed_until timestamptz,
  done boolean not null default false,
  created_at timestamptz not null default now()
);
create index if not exists reminders_user_idx on public.reminders (user_id, done, remind_at);

alter table public.reminders enable row level security;
revoke all on public.reminders from anon, authenticated;
grant select, insert, update, delete on public.reminders to authenticated;

drop policy if exists "reminders own select" on public.reminders;
create policy "reminders own select" on public.reminders for select to authenticated
  using (user_id = (select auth.uid()));
drop policy if exists "reminders own insert" on public.reminders;
create policy "reminders own insert" on public.reminders for insert to authenticated
  with check (user_id = (select auth.uid()));
drop policy if exists "reminders own update" on public.reminders;
create policy "reminders own update" on public.reminders for update to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
drop policy if exists "reminders own delete" on public.reminders;
create policy "reminders own delete" on public.reminders for delete to authenticated
  using (user_id = (select auth.uid()));
