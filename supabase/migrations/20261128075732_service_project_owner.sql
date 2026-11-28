alter table public.service_projects add column if not exists owner_id uuid references auth.users(id) on delete set null;
create index if not exists service_projects_owner_id_idx on public.service_projects (owner_id);
