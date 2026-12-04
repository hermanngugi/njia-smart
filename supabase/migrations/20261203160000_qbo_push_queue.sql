-- Push invoices and payments raised in Njia Smart into the firm's QuickBooks company.
-- Database triggers mark records as pending; the app's push job sends them and records
-- the QuickBooks id. One row per local record; realm_id says which QuickBooks company it
-- was pushed to, so switching companies (trial -> live) pushes everything again.

create table if not exists public.qbo_sync_queue (
  local_type text not null check (local_type in ('invoice', 'payment')),
  local_id uuid not null,
  action text not null default 'upsert' check (action in ('upsert', 'delete')),
  status text not null default 'pending' check (status in ('pending', 'processing', 'synced', 'failed', 'waiting')),
  realm_id text,
  qbo_id text,
  attempts integer not null default 0,
  last_error text,
  dirty_at timestamptz not null default now(),
  synced_at timestamptz,
  updated_at timestamptz not null default now(),
  primary key (local_type, local_id)
);
create index if not exists qbo_sync_queue_pending_idx on public.qbo_sync_queue (status, dirty_at)
  where status in ('pending', 'waiting', 'failed');

create table if not exists public.qbo_customer_links (
  client_id uuid not null references public.clients(id) on delete cascade,
  realm_id text not null,
  qbo_customer_id text not null,
  created_at timestamptz not null default now(),
  primary key (client_id, realm_id)
);

alter table public.qbo_sync_queue enable row level security;
alter table public.qbo_customer_links enable row level security;
revoke all on public.qbo_sync_queue, public.qbo_customer_links from anon, authenticated;
grant select on public.qbo_sync_queue to authenticated;
grant all on public.qbo_sync_queue, public.qbo_customer_links to service_role;
drop policy if exists "qbo sync status for accounts" on public.qbo_sync_queue;
create policy "qbo sync status for accounts" on public.qbo_sync_queue for select to authenticated
  using (private.can_view_module((select auth.uid()), 'accounts'));

-- Mark a record pending (or queue a delete if it already reached QuickBooks).
create or replace function private.qbo_mark(_type text, _id uuid, _action text)
returns void language plpgsql security definer set search_path = public as $$
begin
  if _action = 'delete' then
    update public.qbo_sync_queue
       set action = 'delete', status = 'pending', attempts = 0, last_error = null,
           dirty_at = now(), updated_at = now()
     where local_type = _type and local_id = _id and qbo_id is not null;
    delete from public.qbo_sync_queue where local_type = _type and local_id = _id and qbo_id is null;
    return;
  end if;
  insert into public.qbo_sync_queue (local_type, local_id)
  values (_type, _id)
  on conflict (local_type, local_id) do update
    set action = 'upsert', status = 'pending', attempts = 0, last_error = null,
        dirty_at = now(), updated_at = now();
end $$;

create or replace function private.qbo_invoice_changed()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'DELETE' then
    perform private.qbo_mark('invoice', old.id, 'delete');
    return old;
  end if;
  if new.status = 'draft' then
    -- Never pushed while draft; an already-pushed invoice moved back to draft stays as it is.
    return new;
  end if;
  if tg_op = 'INSERT'
     or old.status = 'draft'
     or (old.invoice_number, old.client_id, old.issue_date, old.due_date, old.total, old.subtotal,
         old.vat_amount, old.currency, old.notes, old.memo)
        is distinct from
        (new.invoice_number, new.client_id, new.issue_date, new.due_date, new.total, new.subtotal,
         new.vat_amount, new.currency, new.notes, new.memo)
  then
    perform private.qbo_mark('invoice', new.id, 'upsert');
  end if;
  return new;
end $$;

create or replace function private.qbo_invoice_items_changed()
returns trigger language plpgsql security definer set search_path = public as $$
declare _inv uuid := coalesce(new.invoice_id, old.invoice_id);
begin
  if exists (select 1 from public.invoices i where i.id = _inv and i.status <> 'draft') then
    perform private.qbo_mark('invoice', _inv, 'upsert');
  end if;
  return coalesce(new, old);
end $$;

create or replace function private.qbo_payment_changed()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'DELETE' then
    perform private.qbo_mark('payment', old.id, 'delete');
    return old;
  end if;
  if tg_op = 'INSERT'
     or (old.amount, old.payment_date, old.invoice_id, old.reference, old.method)
        is distinct from (new.amount, new.payment_date, new.invoice_id, new.reference, new.method)
  then
    perform private.qbo_mark('payment', new.id, 'upsert');
  end if;
  return new;
end $$;

revoke all on function private.qbo_mark(text, uuid, text), private.qbo_invoice_changed(),
  private.qbo_invoice_items_changed(), private.qbo_payment_changed() from public, anon, authenticated;

drop trigger if exists qbo_push_invoice on public.invoices;
create trigger qbo_push_invoice after insert or update or delete on public.invoices
  for each row execute function private.qbo_invoice_changed();
drop trigger if exists qbo_push_invoice_items on public.invoice_items;
create trigger qbo_push_invoice_items after insert or update or delete on public.invoice_items
  for each row execute function private.qbo_invoice_items_changed();
drop trigger if exists qbo_push_payment on public.payments;
create trigger qbo_push_payment after insert or update or delete on public.payments
  for each row execute function private.qbo_payment_changed();

-- Live status badges on the invoice pages.
do $$ begin
  alter publication supabase_realtime add table public.qbo_sync_queue;
exception when duplicate_object then null; end $$;
