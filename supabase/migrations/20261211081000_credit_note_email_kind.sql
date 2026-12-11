-- Allow client emails of kind 'credit_note' that point at a credit note.
alter table public.client_messages drop constraint if exists client_messages_kind_check;
alter table public.client_messages add constraint client_messages_kind_check
  check (kind = any (array['document_request','receipt','progress_report','general','onboarding','invoice','reminder','statement','credit_note']));
alter table public.client_messages drop constraint if exists client_messages_related_type_check;
alter table public.client_messages add constraint client_messages_related_type_check
  check (related_type = any (array['payment','invoice','tax_return','engagement','advisory_project','credit_note']));
