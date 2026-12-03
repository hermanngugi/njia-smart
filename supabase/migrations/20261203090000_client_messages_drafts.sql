-- Client communications: drafts (private to author) before sending via Resend.
alter table public.client_messages drop constraint if exists client_messages_status_check;
alter table public.client_messages add constraint client_messages_status_check
  check (status in ('draft', 'sending', 'sent', 'failed'));
alter table public.client_messages add column if not exists updated_at timestamptz not null default now();
alter table public.client_messages alter column to_addresses set default '{}';
alter table public.client_messages drop constraint if exists client_messages_to_addresses_check;
alter table public.client_messages add constraint client_messages_to_addresses_check
  check (cardinality(to_addresses) <= 10 and (status = 'draft' or cardinality(to_addresses) >= 1));
alter table public.client_messages drop constraint if exists client_messages_subject_check;
alter table public.client_messages add constraint client_messages_subject_check
  check (length(subject) <= 200 and (status = 'draft' or length(btrim(subject)) >= 1));
alter table public.client_messages drop constraint if exists client_messages_body_check;
alter table public.client_messages add constraint client_messages_body_check
  check (length(body) <= 20000 and (status = 'draft' or length(btrim(body)) >= 1));

drop policy if exists "client messages select" on public.client_messages;
create policy "client messages select" on public.client_messages for select to authenticated
  using (
    exists (select 1 from public.clients c where c.id = client_messages.client_id)
    and (status <> 'draft' or sent_by = (select auth.uid()))
    and (
      kind <> 'receipt'
      or sent_by = (select auth.uid())
      or private.has_full_module((select auth.uid()), 'accounts')
      or exists (select 1 from public.payments p where p.id = client_messages.related_id)
    )
  );
create index if not exists client_messages_drafts_idx
  on public.client_messages (sent_by, updated_at desc) where status = 'draft';
grant delete on public.client_messages to service_role;
