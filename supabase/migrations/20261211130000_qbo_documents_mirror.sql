-- Read-only mirror of the other QuickBooks record types shown on the QuickBooks tab:
-- bills, bill payments, credit memos, expenses (Purchase) and transfers. Server access only.
create table if not exists public.qbo_documents (
  integration_id uuid not null references public.client_integrations(id) on delete cascade,
  kind text not null check (kind in ('bill','bill_payment','credit_memo','expense','transfer')),
  qbo_id text not null check (length(btrim(qbo_id)) between 1 and 100),
  doc_number text,
  party_name text,
  txn_date date,
  due_date date,
  total numeric(18,4) not null default 0,
  balance numeric(18,4) not null default 0,
  currency text,
  memo text,
  linked_ids text[] not null default '{}',
  provider_modified_at timestamptz,
  synced_at timestamptz not null default now(),
  primary key (integration_id, kind, qbo_id)
);
create index if not exists qbo_documents_kind_date_idx on public.qbo_documents (integration_id, kind, txn_date desc);
alter table public.qbo_documents enable row level security;
revoke all privileges on table public.qbo_documents from public, anon, authenticated;
grant select, insert, update, delete on table public.qbo_documents to service_role;
comment on table public.qbo_documents is 'Read-only mirror of QuickBooks bills, bill payments, credit memos, expenses and transfers (allow-listed fields). Server access only.';
