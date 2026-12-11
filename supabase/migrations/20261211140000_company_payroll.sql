-- Company (staff) payroll: monthly runs with Kenyan statutory deductions. Directors/admins only.
alter table public.hr_employment
  add column if not exists fixed_allowances numeric(14,2) not null default 0 check (fixed_allowances >= 0),
  add column if not exists on_payroll boolean not null default true;

create table if not exists public.payroll_runs (
  id uuid primary key default gen_random_uuid(),
  period date not null unique check (period = date_trunc('month', period)::date),
  status text not null default 'draft' check (status in ('draft','approved')),
  notes text,
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now(),
  approved_by uuid references auth.users(id),
  approved_at timestamptz
);
create table if not exists public.payroll_lines (
  id uuid primary key default gen_random_uuid(),
  run_id uuid not null references public.payroll_runs(id) on delete cascade,
  employee_id uuid not null references public.profiles(id),
  basic numeric(14,2) not null default 0,
  allowances numeric(14,2) not null default 0,
  bonus numeric(14,2) not null default 0,
  gross numeric(14,2) not null default 0,
  nssf_ee numeric(14,2) not null default 0,
  nssf_er numeric(14,2) not null default 0,
  shif numeric(14,2) not null default 0,
  ahl_ee numeric(14,2) not null default 0,
  ahl_er numeric(14,2) not null default 0,
  taxable_pay numeric(14,2) not null default 0,
  paye numeric(14,2) not null default 0,
  other_deductions numeric(14,2) not null default 0,
  other_note text,
  net numeric(14,2) not null default 0,
  unique (run_id, employee_id)
);

alter table public.payroll_runs enable row level security;
alter table public.payroll_lines enable row level security;
revoke all on public.payroll_runs, public.payroll_lines from anon;
grant select, insert, update, delete on public.payroll_runs, public.payroll_lines to authenticated;
create policy "payroll_runs admin" on public.payroll_runs for all to authenticated
  using (private.is_admin((select auth.uid()))) with check (private.is_admin((select auth.uid())));
create policy "payroll_lines admin" on public.payroll_lines for all to authenticated
  using (private.is_admin((select auth.uid()))) with check (private.is_admin((select auth.uid())));

-- An approved run is a record: no edits, no deletes.
create or replace function private.tg_payroll_lock()
returns trigger language plpgsql security definer set search_path to 'public' as $$
declare v_status text; v_run uuid;
begin
  if tg_table_name = 'payroll_runs' then
    if tg_op = 'DELETE' then
      if old.status = 'approved' then raise exception 'An approved payroll run cannot be deleted.'; end if;
      return old;
    end if;
    if old.status = 'approved' then raise exception 'An approved payroll run cannot be changed.'; end if;
    if new.status = 'approved' and auth.uid() is not null
       and coalesce(current_setting('app.payroll_approve', true), '') <> 'on' then
      raise exception 'Use the approve action to approve a payroll run.';
    end if;
    return new;
  end if;
  v_run := coalesce(new.run_id, old.run_id);
  select status into v_status from public.payroll_runs where id = v_run;
  if v_status = 'approved' then raise exception 'This payroll run is approved and can no longer be changed.'; end if;
  return coalesce(new, old);
end $$;
revoke all on function private.tg_payroll_lock() from public, anon, authenticated;
drop trigger if exists payroll_runs_lock on public.payroll_runs;
create trigger payroll_runs_lock before update or delete on public.payroll_runs for each row execute function private.tg_payroll_lock();
drop trigger if exists payroll_lines_lock on public.payroll_lines;
create trigger payroll_lines_lock before insert or update or delete on public.payroll_lines for each row execute function private.tg_payroll_lock();

-- Approve: lock the run and publish each person's payslip figures to HR > My payslips.
create or replace function public.approve_payroll_run(_run uuid)
returns void language plpgsql security definer set search_path to 'public' as $$
declare r public.payroll_runs%rowtype;
begin
  if not private.is_admin(auth.uid()) then raise exception 'Only a director or admin can approve payroll.'; end if;
  select * into r from public.payroll_runs where id = _run for update;
  if not found then raise exception 'Payroll run not found.'; end if;
  if r.status = 'approved' then raise exception 'This run is already approved.'; end if;
  if not exists (select 1 from public.payroll_lines where run_id = _run) then
    raise exception 'There is nobody on this run.';
  end if;
  insert into public.payslips (employee_id, period, gross_pay, net_pay, deductions, uploaded_by)
  select l.employee_id, r.period, l.gross, l.net,
         jsonb_build_object('PAYE', l.paye, 'NSSF', l.nssf_ee, 'SHIF', l.shif, 'Housing levy', l.ahl_ee,
                            'Other', l.other_deductions),
         auth.uid()
    from public.payroll_lines l where l.run_id = _run
  on conflict (employee_id, period) do update
    set gross_pay = excluded.gross_pay, net_pay = excluded.net_pay, deductions = excluded.deductions,
        uploaded_by = excluded.uploaded_by;
  perform set_config('app.payroll_approve', 'on', true);
  update public.payroll_runs set status = 'approved', approved_by = auth.uid(), approved_at = now() where id = _run;
end $$;
revoke all on function public.approve_payroll_run(uuid) from public, anon;
grant execute on function public.approve_payroll_run(uuid) to authenticated;
