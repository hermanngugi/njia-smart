-- Daily data backups: a compressed JSON export of the firm's tables, kept in a private bucket for 30 days.
insert into storage.buckets (id, name, public) values ('backups', 'backups', false) on conflict (id) do nothing;

create table if not exists public.backup_runs (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  kind text not null default 'scheduled',           -- scheduled | manual
  status text not null default 'running',           -- running | ok | failed
  tables integer, row_count integer, bytes integer,
  path text, error text, created_by uuid references auth.users(id)
);
alter table public.backup_runs enable row level security;
create policy "backup runs admin read" on public.backup_runs for select to authenticated using (private.is_admin(auth.uid()));

-- Tables left out of the export: credentials, vault entries and one-time auth state.
create or replace function public.backup_table_list() returns setof text
language sql security definer set search_path = public as $$
  select table_name::text from information_schema.tables
   where table_schema = 'public' and table_type = 'BASE TABLE'
     and table_name not in ('ict_password_vault','ict_password_vault_config','ict_password_vault_audit',
                            'client_integrations','integration_auth_states','client_portal_links','backup_runs')
   order by table_name;
$$;
revoke all on function public.backup_table_list() from public, anon, authenticated;
grant execute on function public.backup_table_list() to service_role;
