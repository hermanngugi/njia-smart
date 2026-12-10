-- Payment reminders (about one invoice) and statements of account (whole client) as email kinds.
alter table public.client_messages drop constraint if exists client_messages_kind_check;
alter table public.client_messages add constraint client_messages_kind_check
  check (kind in ('document_request', 'receipt', 'progress_report', 'general', 'onboarding', 'invoice', 'reminder', 'statement'));

drop policy if exists "client messages select" on public.client_messages;
create policy "client messages select" on public.client_messages for select to authenticated
  using (
    exists (select 1 from public.clients c where c.id = client_messages.client_id)
    and (status <> 'draft' or sent_by = (select auth.uid()))
    and (
      kind not in ('receipt', 'invoice', 'reminder', 'statement')
      or sent_by = (select auth.uid())
      or private.has_full_module((select auth.uid()), 'accounts')
      or (kind = 'receipt' and exists (select 1 from public.payments p where p.id = client_messages.related_id))
      or (kind in ('invoice', 'reminder') and exists (select 1 from public.invoices i where i.id = client_messages.related_id))
    )
  );
