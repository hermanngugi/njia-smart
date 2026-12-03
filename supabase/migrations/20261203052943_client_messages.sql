-- Already applied to the live project on 2026-12-03; recorded here so the repo matches the database.
create table if not exists public.client_messages (
  id uuid primary key default gen_random_uuid(),
  client_id uuid not null references public.clients(id) on delete cascade,
  channel text not null default 'email' check (channel in ('email', 'whatsapp', 'sms')),
  kind text not null check (kind in ('document_request', 'receipt', 'progress_report', 'general')),
  status text not null default 'sending' check (status in ('sending', 'sent', 'failed')),
  from_address text not null,
  from_name text,
  reply_to text,
  to_addresses text[] not null check (cardinality(to_addresses) between 1 and 10),
  cc_addresses text[] not null default '{}',
  subject text not null check (length(btrim(subject)) between 1 and 200),
  body text not null check (length(btrim(body)) between 1 and 20000),
  related_type text check (related_type in ('payment', 'tax_return', 'engagement', 'advisory_project')),
  related_id uuid,
  provider text not null default 'resend',
  provider_message_id text,
  error text,
  sent_by uuid references public.profiles(id) on delete set null,
  sent_by_name text,
  created_at timestamptz not null default now(),
  sent_at timestamptz
);
create index if not exists client_messages_client_idx on public.client_messages (client_id, created_at desc);
create index if not exists client_messages_sender_idx on public.client_messages (sent_by, created_at desc);
alter table public.client_messages enable row level security;
revoke all on public.client_messages from anon, authenticated;
grant select on public.client_messages to authenticated;
grant select, insert, update on public.client_messages to service_role;
