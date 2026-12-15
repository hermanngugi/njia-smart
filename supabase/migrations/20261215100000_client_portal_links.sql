-- Client portal: each client can be given a private link (no password). Only a hash of the token is stored.
create table if not exists public.client_portal_links (
  id uuid primary key default gen_random_uuid(),
  client_id uuid not null references public.clients(id) on delete cascade,
  token_hash text not null unique,
  created_by uuid references auth.users(id),
  created_at timestamptz not null default now(),
  expires_at timestamptz,
  revoked_at timestamptz,
  last_seen_at timestamptz
);
create index if not exists client_portal_links_client_idx on public.client_portal_links (client_id);
alter table public.client_portal_links enable row level security;
-- Staff can see who has a link; links are created, revoked and read only by the server.
create policy "portal links staff read" on public.client_portal_links
  for select to authenticated using (public.has_full_module(auth.uid(), 'accounts') or private.is_admin(auth.uid()));
