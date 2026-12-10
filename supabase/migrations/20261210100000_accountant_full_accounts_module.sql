-- Accountant gets full rights on the Accounts module (invoices, payments,
-- suppliers, bills, credit notes, petty cash). Already applied to the database.
do $$
declare d text;
begin
  d := pg_get_functiondef('private.get_module_rank(uuid,text)'::regprocedure);
  if position('ur.role = ''accountant'' then 3' in d) = 0 then
    d := replace(d, E'      when _module = ''accounts'' and ur.role = ''internal_admin'' then 0\n',
      E'      when _module = ''accounts'' and ur.role = ''accountant'' then 3\n      when _module = ''accounts'' and ur.role = ''internal_admin'' then 0\n');
    execute d;
  end if;
end $$;
