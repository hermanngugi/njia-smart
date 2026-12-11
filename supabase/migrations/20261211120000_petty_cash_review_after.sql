-- Petty cash / office expenses: the accounts team records an entry with a reason and it counts straight away.
-- A director or admin reviews afterwards (individually or in bulk) and flags anything suspicious.

alter table public.office_expenses
  add column if not exists flag_reason text, add column if not exists flagged_by uuid references auth.users(id),
  add column if not exists flagged_at timestamptz, add column if not exists reviewed_by uuid references auth.users(id),
  add column if not exists reviewed_at timestamptz;
alter table public.petty_cash_topups
  add column if not exists flag_reason text, add column if not exists flagged_by uuid references auth.users(id),
  add column if not exists flagged_at timestamptz, add column if not exists reviewed_by uuid references auth.users(id),
  add column if not exists reviewed_at timestamptz;

alter table public.office_expenses drop constraint if exists office_expenses_status_check;
alter table public.office_expenses add constraint office_expenses_status_check
  check (status in ('pending','approved','rejected','flagged'));
alter table public.petty_cash_topups drop constraint if exists petty_cash_topups_status_check;
alter table public.petty_cash_topups add constraint petty_cash_topups_status_check
  check (status in ('pending','approved','rejected','flagged'));
alter table public.office_expenses alter column status set default 'approved';
alter table public.petty_cash_topups alter column status set default 'approved';

create or replace function private.entry_review_guard()
returns trigger language plpgsql security definer set search_path to 'public' as $$
declare
  uid uuid := auth.uid();
  review_cols text[] := array['status','approved_by','approved_at','reject_reason','flag_reason','flagged_by',
                              'flagged_at','reviewed_by','reviewed_at','updated_at'];
  reason text;
begin
  if uid is null then return new; end if;
  if tg_op = 'INSERT' then
    reason := case tg_table_name when 'office_expenses' then to_jsonb(new)->>'description' else to_jsonb(new)->>'notes' end;
    if coalesce(btrim(reason), '') = '' then
      raise exception 'Give a reason / description for this entry.';
    end if;
    new.status := 'approved'; new.recorded_by := uid;
    new.approved_by := null; new.approved_at := null; new.reject_reason := null;
    new.flag_reason := null; new.flagged_by := null; new.flagged_at := null;
    new.reviewed_by := null; new.reviewed_at := null;
    return new;
  end if;
  if (to_jsonb(new) - review_cols) is distinct from (to_jsonb(old) - review_cols) then
    raise exception 'Recorded entries cannot be edited. Ask a director to flag it and record the correction.';
  end if;
  if not private.is_admin(uid) then
    raise exception 'Only a director or admin can review entries.';
  end if;
  if new.status = 'flagged' then
    if old.status <> 'flagged' and coalesce(btrim(new.flag_reason), '') = '' then
      raise exception 'Say what looks suspicious when flagging an entry.';
    end if;
    if old.status <> 'flagged' then new.flagged_by := uid; new.flagged_at := now(); end if;
  elsif new.status = 'approved' then
    new.flag_reason := null; new.flagged_by := null; new.flagged_at := null;
    if old.status <> 'approved' or old.reviewed_at is null then
      new.reviewed_by := uid; new.reviewed_at := now();
    else
      new.reviewed_by := old.reviewed_by; new.reviewed_at := old.reviewed_at;
    end if;
  end if;
  new.approved_by := old.approved_by; new.approved_at := old.approved_at;
  new.updated_at := now();
  return new;
end $$;
revoke all on function private.entry_review_guard() from public, anon, authenticated;

drop trigger if exists office_expenses_guard on public.office_expenses;
create trigger office_expenses_guard before insert or update on public.office_expenses
  for each row execute function private.entry_review_guard();
drop trigger if exists petty_cash_topups_guard on public.petty_cash_topups;
create trigger petty_cash_topups_guard before insert or update on public.petty_cash_topups
  for each row execute function private.entry_review_guard();

-- QuickBooks: send on insert (now approved straight away); flagging/unflagging must not re-send.
create or replace function private.qbo_approved_changed()
returns trigger language plpgsql security definer set search_path to 'public' as $$
begin
  if new.status = 'approved' and (tg_op = 'INSERT' or old.status in ('pending','rejected')) then
    perform private.qbo_mark(tg_argv[0], new.id, 'upsert');
  end if;
  return new;
end $$;
