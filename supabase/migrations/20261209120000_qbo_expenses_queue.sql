-- Send approved petty cash top-ups and expenses to QuickBooks through the same queue.
alter table public.qbo_sync_queue drop constraint if exists qbo_sync_queue_local_type_check;
alter table public.qbo_sync_queue
  add constraint qbo_sync_queue_local_type_check
  check (local_type in ('invoice', 'payment', 'expense', 'topup'));

create or replace function private.qbo_approved_changed()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.status = 'approved' and (tg_op = 'INSERT' or old.status is distinct from 'approved') then
    perform private.qbo_mark(tg_argv[0], new.id, 'upsert');
  end if;
  return new;
end $$;
revoke all on function private.qbo_approved_changed() from public, anon, authenticated;

drop trigger if exists office_expenses_qbo on public.office_expenses;
create trigger office_expenses_qbo after insert or update on public.office_expenses
  for each row execute function private.qbo_approved_changed('expense');
drop trigger if exists petty_cash_topups_qbo on public.petty_cash_topups;
create trigger petty_cash_topups_qbo after insert or update on public.petty_cash_topups
  for each row execute function private.qbo_approved_changed('topup');
