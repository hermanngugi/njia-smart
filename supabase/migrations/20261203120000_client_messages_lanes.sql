-- Client emails: onboarding (sent from admin@) and invoice (sent from accounts@) kinds,
-- invoices as a related record, and visibility of money-related messages.
alter table public.client_messages drop constraint if exists client_messages_kind_check;
alter table public.client_messages add constraint client_messages_kind_check
  check (kind in ('document_request', 'receipt', 'progress_report', 'general', 'onboarding', 'invoice'));
alter table public.client_messages drop constraint if exists client_messages_related_type_check;
alter table public.client_messages add constraint client_messages_related_type_check
  check (related_type in ('payment', 'invoice', 'tax_return', 'engagement', 'advisory_project'));

drop policy if exists "client messages select" on public.client_messages;
create policy "client messages select" on public.client_messages for select to authenticated
  using (
    exists (select 1 from public.clients c where c.id = client_messages.client_id)
    and (status <> 'draft' or sent_by = (select auth.uid()))
    and (
      kind not in ('receipt', 'invoice')
      or sent_by = (select auth.uid())
      or private.has_full_module((select auth.uid()), 'accounts')
      or (kind = 'receipt' and exists (select 1 from public.payments p where p.id = client_messages.related_id))
      or (kind = 'invoice' and exists (select 1 from public.invoices i where i.id = client_messages.related_id))
    )
  );
