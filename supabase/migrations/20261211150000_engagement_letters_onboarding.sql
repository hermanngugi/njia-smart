-- Engagement letters (templates, e-signature by emailed link) and the new-client onboarding checklist.

create or replace function private.can_manage_letters(_uid uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.user_roles where user_id = _uid
    and role in ('director','admin','audit_manager','tax_consultant','advisory_officer','accountant'))
$$;
revoke all on function private.can_manage_letters(uuid) from public, anon;
grant execute on function private.can_manage_letters(uuid) to authenticated;

-- ---------------------------------------------------------------- templates
create table if not exists public.engagement_letter_templates (
  id uuid primary key default gen_random_uuid(),
  name text not null unique,
  service_line text,
  body text not null,
  active boolean not null default true,
  created_at timestamptz not null default now()
);
alter table public.engagement_letter_templates enable row level security;
drop policy if exists "letter templates read" on public.engagement_letter_templates;
create policy "letter templates read" on public.engagement_letter_templates for select to authenticated
  using (private.can_manage_letters((select auth.uid())));
drop policy if exists "letter templates admin write" on public.engagement_letter_templates;
create policy "letter templates admin write" on public.engagement_letter_templates for all to authenticated
  using (private.is_admin((select auth.uid()))) with check (private.is_admin((select auth.uid())));
revoke all on public.engagement_letter_templates from anon;
grant select, insert, update, delete on public.engagement_letter_templates to authenticated;

-- ------------------------------------------------------------------ letters
create table if not exists public.engagement_letters (
  id uuid primary key default gen_random_uuid(),
  client_id uuid not null references public.clients(id) on delete cascade,
  template_id uuid references public.engagement_letter_templates(id) on delete set null,
  title text not null check (length(trim(title)) > 0),
  body text not null check (length(trim(body)) > 0),
  status text not null default 'draft' check (status in ('draft','sent','signed','cancelled')),
  token_hash text unique,
  token_expires_at timestamptz,
  sent_at timestamptz,
  sent_by uuid,
  signer_name text,
  signer_email text,
  signed_at timestamptz,
  signer_ip text,
  signer_agent text,
  body_sha256 text,
  signed_file_path text,
  document_id uuid references public.documents(id) on delete set null,
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now()
);
create index if not exists engagement_letters_client_idx on public.engagement_letters (client_id);
alter table public.engagement_letters enable row level security;
drop policy if exists "engagement_letters select" on public.engagement_letters;
create policy "engagement_letters select" on public.engagement_letters for select to authenticated
  using (private.can_manage_letters((select auth.uid())) and private.can_access_client(client_id));
drop policy if exists "engagement_letters insert" on public.engagement_letters;
create policy "engagement_letters insert" on public.engagement_letters for insert to authenticated
  with check (private.can_manage_letters((select auth.uid())) and private.can_access_client(client_id)
              and created_by = (select auth.uid()) and status = 'draft');
drop policy if exists "engagement_letters update" on public.engagement_letters;
create policy "engagement_letters update" on public.engagement_letters for update to authenticated
  using (private.can_manage_letters((select auth.uid())) and private.can_access_client(client_id))
  with check (private.can_manage_letters((select auth.uid())) and private.can_access_client(client_id));
drop policy if exists "engagement_letters delete draft" on public.engagement_letters;
create policy "engagement_letters delete draft" on public.engagement_letters for delete to authenticated
  using (status = 'draft' and private.can_manage_letters((select auth.uid())) and private.can_access_client(client_id));
revoke all on public.engagement_letters from anon;
grant select, insert, update, delete on public.engagement_letters to authenticated;

-- Staff may edit a draft and cancel a letter. Signing, tokens and signature facts are written only by the server.
create or replace function private.tg_letter_guard()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then return coalesce(new, old); end if;
  if tg_op = 'DELETE' then return old; end if;
  if old.status = 'signed' then raise exception 'A signed engagement letter cannot be changed.'; end if;
  if (new.token_hash, new.token_expires_at, new.sent_at, new.sent_by, new.signer_name, new.signer_email, new.signed_at,
      new.signer_ip, new.signer_agent, new.body_sha256, new.signed_file_path, new.document_id, new.client_id)
     is distinct from
     (old.token_hash, old.token_expires_at, old.sent_at, old.sent_by, old.signer_name, old.signer_email, old.signed_at,
      old.signer_ip, old.signer_agent, old.body_sha256, old.signed_file_path, old.document_id, old.client_id) then
    raise exception 'Those fields are set by the system.';
  end if;
  if new.status is distinct from old.status and new.status <> 'cancelled' then
    raise exception 'Use Send for signature to send a letter.';
  end if;
  if (new.body, new.title) is distinct from (old.body, old.title) and old.status <> 'draft' then
    raise exception 'A letter that has been sent cannot be edited. Cancel it and create a new one.';
  end if;
  return new;
end $$;
revoke all on function private.tg_letter_guard() from public, anon, authenticated;
drop trigger if exists trg_letter_guard on public.engagement_letters;
create trigger trg_letter_guard before update or delete on public.engagement_letters
  for each row execute function private.tg_letter_guard();

-- Email kind and related type for sending a letter for signature.
alter table public.client_messages drop constraint if exists client_messages_kind_check;
alter table public.client_messages add constraint client_messages_kind_check
  check (kind in ('document_request','receipt','progress_report','general','onboarding','invoice','reminder','statement','credit_note','engagement_letter'));
alter table public.client_messages drop constraint if exists client_messages_related_type_check;
alter table public.client_messages add constraint client_messages_related_type_check
  check (related_type in ('payment','invoice','tax_return','engagement','advisory_project','credit_note','engagement_letter'));

-- ----------------------------------------------------------------- onboarding
create table if not exists public.client_onboarding (
  client_id uuid primary key references public.clients(id) on delete cascade,
  created_at timestamptz not null default now(),
  completed_at timestamptz
);
create table if not exists public.client_onboarding_items (
  id uuid primary key default gen_random_uuid(),
  client_id uuid not null references public.clients(id) on delete cascade,
  key text not null,
  label text not null,
  sort integer not null default 0,
  done boolean not null default false,
  not_applicable boolean not null default false,
  done_at timestamptz,
  done_by uuid,
  document_id uuid references public.documents(id) on delete set null,
  unique (client_id, key)
);
alter table public.client_onboarding enable row level security;
alter table public.client_onboarding_items enable row level security;
do $$
declare t text;
begin
  foreach t in array array['client_onboarding','client_onboarding_items'] loop
    execute format('drop policy if exists "%1$s staff" on public.%1$s', t);
    execute format('create policy "%1$s staff" on public.%1$s for all to authenticated using (public.is_staff((select auth.uid())) and private.can_access_client(client_id)) with check (public.is_staff((select auth.uid())) and private.can_access_client(client_id))', t);
    execute format('revoke all on public.%I from anon', t);
    execute format('grant select, insert, update, delete on public.%I to authenticated', t);
  end loop;
end $$;

create or replace function private.tg_onboarding_item_stamp()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.done and (tg_op = 'INSERT' or not old.done) then new.done_at := now(); new.done_by := coalesce(auth.uid(), new.done_by);
  elsif not new.done then new.done_at := null; new.done_by := null; end if;
  return new;
end $$;
revoke all on function private.tg_onboarding_item_stamp() from public, anon, authenticated;
drop trigger if exists trg_onboarding_item_stamp on public.client_onboarding_items;
create trigger trg_onboarding_item_stamp before insert or update on public.client_onboarding_items
  for each row execute function private.tg_onboarding_item_stamp();

-- Every NEW client starts onboarding with the documents we normally need. Existing clients are not touched.
create or replace function private.tg_client_start_onboarding()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into public.client_onboarding (client_id) values (new.id) on conflict do nothing;
  if coalesce(new.client_type, 'company') = 'individual' then
    insert into public.client_onboarding_items (client_id, key, label, sort) values
      (new.id, 'national_id', 'National ID (both sides)', 10),
      (new.id, 'kra_cert', 'KRA PIN certificate', 20),
      (new.id, 'prior_returns', 'Previous tax returns / income records (if any)', 30)
    on conflict do nothing;
  else
    insert into public.client_onboarding_items (client_id, key, label, sort) values
      (new.id, 'cert_incorp', 'Certificate of incorporation / registration', 10),
      (new.id, 'kra_cert', 'KRA PIN certificate', 20),
      (new.id, 'directors', 'Directors'' IDs and PINs (CR12 or equivalent)', 30),
      (new.id, 'prior_fs', 'Previous financial statements and tax returns (if any)', 40)
    on conflict do nothing;
  end if;
  return new;
end $$;
revoke all on function private.tg_client_start_onboarding() from public, anon, authenticated;
drop trigger if exists trg_client_start_onboarding on public.clients;
create trigger trg_client_start_onboarding after insert on public.clients
  for each row execute function private.tg_client_start_onboarding();

-- ----------------------------------------------------------- starter templates
-- Merge fields: {{client_name}} {{kra_pin}} {{date}} {{services}} {{fee}}. Lines starting "## " are headings.
insert into public.engagement_letter_templates (name, service_line, body)
select 'Accounting and tax compliance', 'Accounting',
$tpl$G.K. Nahashon & Company, Certified Public Accountants of Kenya
Wema House, 2nd Floor, Suite 8, Limuru Road, Ruaka

{{date}}

The Directors / Proprietor
{{client_name}}
KRA PIN: {{kra_pin}}

Dear Sir/Madam,

## ENGAGEMENT LETTER

This letter confirms the terms on which G.K. Nahashon & Company ("we", "us", "the Firm") will provide services to {{client_name}} ("you", "the Client").

## 1. Scope of services
We will provide the following services: {{services}}

Any work outside this scope will be agreed with you in writing before we start.

## 2. Our responsibilities
We will carry out the services with reasonable skill and care, in line with the Code of Ethics of the Institute of Certified Public Accountants of Kenya (ICPAK) and applicable Kenyan law. Our work does not include an audit or review, and we give no assurance on the information we process unless we agree this separately.

## 3. Your responsibilities
You will give us complete, accurate and timely records and information, keep your books and supporting documents, and tell us promptly about any matter that may affect our work. You remain responsible for the accuracy of the returns and records submitted in your name and for paying taxes and levies by their due dates. Where a deadline depends on documents you provide, you accept that late documents may lead to late filing, penalties and interest that we cannot be responsible for.

## 4. Fees and payment
Our fees are: {{fee}}

Invoices are payable within the period shown on the invoice. We may suspend work on overdue invoices after notice to you. Fees exclude VAT where applicable and out-of-pocket expenses agreed with you.

## 5. Confidentiality and data protection
We will keep your information confidential and process personal data only for this engagement, in line with the Data Protection Act, 2019. We may disclose information where the law or a regulator requires it, or with your consent.

## 6. Limitation of liability
Our liability to you for any claim arising from this engagement is limited to the fees paid for the services in question, except where the law does not allow such a limit.

## 7. Duration and termination
This engagement continues until completed or until either of us ends it by giving 30 days' written notice. You will pay for work done up to the date it ends.

## 8. Governing law
This letter is governed by the laws of Kenya, and the courts of Kenya have jurisdiction.

Please confirm your agreement by signing electronically through the secure link we have emailed to you. Your electronic signature has the same effect as a handwritten one.

Yours faithfully,

For G.K. Nahashon & Company$tpl$
where not exists (select 1 from public.engagement_letter_templates where name = 'Accounting and tax compliance');

insert into public.engagement_letter_templates (name, service_line, body)
select 'Statutory audit', 'Audit',
$tpl$G.K. Nahashon & Company, Certified Public Accountants of Kenya
Wema House, 2nd Floor, Suite 8, Limuru Road, Ruaka

{{date}}

The Directors
{{client_name}}
KRA PIN: {{kra_pin}}

Dear Sirs,

## AUDIT ENGAGEMENT LETTER

This letter sets out the terms of our engagement to audit the financial statements of {{client_name}} (the "Company").

## 1. Objective and scope
We will audit the Company's financial statements for: {{services}}

We will conduct the audit in accordance with International Standards on Auditing (ISAs). The objective is to express an opinion on whether the financial statements give a true and fair view in accordance with the applicable financial reporting framework and the Companies Act, 2015.

## 2. Our responsibilities
We will plan and perform the audit to obtain reasonable, but not absolute, assurance that the financial statements are free from material misstatement. Because of the inherent limits of an audit and of internal control, there is an unavoidable risk that some material misstatements may not be detected. We will communicate significant matters to those charged with governance.

## 3. Management's responsibilities
Management is responsible for preparing financial statements that give a true and fair view, for the internal control needed to prepare them free from material misstatement, and for giving us access to all records and information, additional information we request, and unrestricted access to people we need to speak to. We will ask management for written representations at the end of the audit.

## 4. Fees
Our fees are: {{fee}}

Fees are based on the time needed and the standard of records provided. If records are incomplete or the work is more than we expected, we will agree additional fees with you before we continue. Fees exclude VAT and agreed expenses.

## 5. Confidentiality and data protection
We will keep your information confidential and process personal data only for the audit, in line with the Data Protection Act, 2019 and the ICPAK Code of Ethics, except where disclosure is required by law or a regulator.

## 6. Reporting and use of our report
Our report is for the Company's members and is not to be shown to or relied on by anyone else without our written consent.

## 7. Duration and termination
This letter applies to the audit named above and to later years unless it is changed or replaced. Either of us may end the engagement by written notice, and you will pay for work done to that date.

## 8. Governing law
This letter is governed by the laws of Kenya, and the courts of Kenya have jurisdiction.

Please confirm your agreement by signing electronically through the secure link we have emailed to you.

Yours faithfully,

For G.K. Nahashon & Company$tpl$
where not exists (select 1 from public.engagement_letter_templates where name = 'Statutory audit');

insert into public.engagement_letter_templates (name, service_line, body)
select 'Advisory and consulting', 'Advisory',
$tpl$G.K. Nahashon & Company, Certified Public Accountants of Kenya
Wema House, 2nd Floor, Suite 8, Limuru Road, Ruaka

{{date}}

{{client_name}}
KRA PIN: {{kra_pin}}

Dear Sir/Madam,

## ENGAGEMENT LETTER – ADVISORY SERVICES

This letter sets out the terms on which G.K. Nahashon & Company will provide advisory services to {{client_name}}.

## 1. Scope of services
{{services}}

## 2. Our responsibilities
We will provide the services with reasonable skill and care and give our professional advice based on the information you give us. Our advice is for your use only. Decisions based on it remain yours.

## 3. Your responsibilities
You will give us accurate and complete information and tell us about changes that may affect our advice.

## 4. Fees and payment
Our fees are: {{fee}}

## 5. Confidentiality and data protection
We will keep your information confidential and process personal data only for this engagement, in line with the Data Protection Act, 2019.

## 6. Limitation of liability
Our liability to you arising from this engagement is limited to the fees paid for the services in question, except where the law does not allow such a limit.

## 7. Duration and termination
Either of us may end this engagement by giving 30 days' written notice. You will pay for work done up to that date.

## 8. Governing law
This letter is governed by the laws of Kenya, and the courts of Kenya have jurisdiction.

Please confirm your agreement by signing electronically through the secure link we have emailed to you.

Yours faithfully,

For G.K. Nahashon & Company$tpl$
where not exists (select 1 from public.engagement_letter_templates where name = 'Advisory and consulting');
