-- The New Invoice form (and tax-filing billing) asked the database for the next invoice number
-- directly, but next_invoice_number() is deliberately restricted to the server. Give signed-in
-- staff a checked wrapper instead of re-opening the original function.
create or replace function public.allocate_invoice_number()
returns text language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null or not public.is_staff(auth.uid()) then
    raise exception 'Not allowed';
  end if;
  return public.next_invoice_number();
end $$;
revoke all on function public.allocate_invoice_number() from public, anon;
grant execute on function public.allocate_invoice_number() to authenticated;
