-- SMS and WhatsApp messages to and from clients (sent through Twilio).
create table if not exists public.client_text_messages (
  id uuid primary key default gen_random_uuid(),
  client_id uuid references public.clients(id) on delete cascade,
  direction text not null default 'out' check (direction in ('out','in')),
  channel text not null check (channel in ('sms','whatsapp')),
  phone text not null,
  body text not null,
  status text not null default 'queued',
  twilio_sid text unique,
  error text,
  sent_by uuid references auth.users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists client_text_messages_client_idx on public.client_text_messages (client_id, created_at desc);
alter table public.client_text_messages enable row level security;
create policy "client texts staff read" on public.client_text_messages
  for select to authenticated using (private.is_staff(auth.uid()));
-- Writes come only from the server (service role) after it has checked the sender's role.
