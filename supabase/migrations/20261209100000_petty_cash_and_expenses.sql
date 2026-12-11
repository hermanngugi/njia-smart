-- Petty cash top-ups and office expenses. Accounts staff record them; a director/admin approves.

create table if not exists public.petty_cash_topups (
  id uuid primary key default gen_random_uuid(),
  topup_date date not null default current_date,
  amount numeric(14,2) not null check (amount > 0),
  source text,
  notes text,
  status text not null default 'pending' check (status in ('pending','approved','rejected')),
  recorded_by uuid not null references auth.users(id),
  approved_by uuid references auth.users(id),
  approved_at timestamptz,
  reject_reason text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.office_expenses (
  id uuid primary key default gen_random_uuid(),
  expense_date date not null default current_date,
  amount numeric(14,2) not null check (amount > 0),
  category text not null,
  supplier text,
  description text not null,
  paid_from text not null default 'petty_cash' check (paid_from in ('petty_cash','bank','mpesa','cash')),
  reference text,
  receipt_path text,
  status text not null default 'pending' check (status in ('pending','approved','rejected')),
  recorded_by uuid not null references auth.users(id),
  approved_by uuid references auth.users(id),
  approved_at timestamptz,
  reject_reason text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists office_expenses_date_idx on public.office_expenses (expense_date desc);
create index if not exists petty_cash_topups_date_idx on public.petty_cash_topups (topup_date desc);

-- Approval rules, enforced for people (not for server/service-role writes):
--  * new rows always start as pending and belong to the person recording them
--  * only a director/admin can approve or reject, and only while pending
--  * deciding never changes the amounts; once decided, a row is locked
--  * a pending row can be edited by whoever recorded it (or a director/admin)
create or replace function private.approval_guard() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  uid uuid := auth.uid();
  data_cols text[] := array['status','approved_by','approved_at','reject_reason','updated_at'];
begin
  if uid is null then
    return new;
  end if;
  if tg_op = 'INSERT' then
    new.status := 'pending';
    new.recorded_by := uid;
    new.approved_by := null;
    new.approved_at := null;
    new.reject_reason := null;
    return new;
  end if;
  if old.status <> 'pending' then
    raise exception 'This record has already been % and can no longer be changed.', old.status;
  end if;
  if new.status <> old.status then
    if not private.is_admin(uid) then
      raise exception 'Only a director or admin can approve or reject.';
    end if;
    if (to_jsonb(new) - data_cols) is distinct from (to_jsonb(old) - data_cols) then
      raise exception 'Amounts and details cannot change while approving.';
    end if;
    if new.status = 'rejected' and coalesce(btrim(new.reject_reason), '') = '' then
      raise exception 'Give a reason when rejecting.';
    end if;
    new.approved_by := uid;
    new.approved_at := now();
  else
    if old.recorded_by <> uid and not private.is_admin(uid) then
      raise exception 'Only the person who recorded this can edit it.';
    end if;
    new.recorded_by := old.recorded_by;
    new.approved_by := null;
    new.approved_at := null;
  end if;
  new.updated_at := now();
  return new;
end $$;
revoke all on function private.approval_guard() from public, anon;

drop trigger if exists petty_cash_topups_guard on public.petty_cash_topups;
create trigger petty_cash_topups_guard before insert or update on public.petty_cash_topups
  for each row execute function private.approval_guard();
drop trigger if exists office_expenses_guard on public.office_expenses;
create trigger office_expenses_guard before insert or update on public.office_expenses
  for each row execute function private.approval_guard();

alter table public.petty_cash_topups enable row level security;
alter table public.office_expenses enable row level security;

do $$
declare t text;
begin
  foreach t in array array['petty_cash_topups','office_expenses'] loop
    execute format('drop policy if exists "%1$s read" on public.%1$s', t);
    execute format('drop policy if exists "%1$s insert" on public.%1$s', t);
    execute format('drop policy if exists "%1$s update" on public.%1$s', t);
    execute format('drop policy if exists "%1$s delete" on public.%1$s', t);
    execute format('create policy "%1$s read" on public.%1$s for select to authenticated using (private.is_accounts_role((select auth.uid())))', t);
    execute format('create policy "%1$s insert" on public.%1$s for insert to authenticated with check (private.is_accounts_role((select auth.uid())) and recorded_by = (select auth.uid()))', t);
    execute format('create policy "%1$s update" on public.%1$s for update to authenticated using (private.is_accounts_role((select auth.uid()))) with check (private.is_accounts_role((select auth.uid())))', t);
    execute format('create policy "%1$s delete" on public.%1$s for delete to authenticated using (private.is_accounts_role((select auth.uid())) and status = ''pending'' and (recorded_by = (select auth.uid()) or private.is_admin((select auth.uid()))))', t);
  end loop;
end $$;

-- Private bucket for expense receipts: accounts roles only.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('expense-receipts', 'expense-receipts', false, 10485760,
  array['application/pdf','image/jpeg','image/png','image/webp','image/heic'])
on conflict (id) do update set public = false;

drop policy if exists "expense receipts read" on storage.objects;
drop policy if exists "expense receipts upload" on storage.objects;
drop policy if exists "expense receipts delete" on storage.objects;
create policy "expense receipts read" on storage.objects for select to authenticated
  using (bucket_id = 'expense-receipts' and private.is_accounts_role((select auth.uid())));
create policy "expense receipts upload" on storage.objects for insert to authenticated
  with check (bucket_id = 'expense-receipts' and private.is_accounts_role((select auth.uid())));
create policy "expense receipts delete" on storage.objects for delete to authenticated
  using (bucket_id = 'expense-receipts' and private.is_accounts_role((select auth.uid()))
         and (private.is_admin((select auth.uid())) or owner_id = (select auth.uid())::text));

-- Live updates for the two screens.
do $$ begin
  begin alter publication supabase_realtime add table public.office_expenses; exception when others then null; end;
  begin alter publication supabase_realtime add table public.petty_cash_topups; exception when others then null; end;
end $$;
