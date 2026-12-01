alter table public.tax_policies
  add column if not exists statutory_day integer check (statutory_day between 1 and 31),
  add column if not exists statutory_month integer check (statutory_month between 1 and 12);
comment on column public.tax_policies.statutory_day is 'True (KRA/agency) deadline day; due_day is the internal target.';
comment on column public.tax_policies.statutory_month is 'Month of the true deadline for annual types; null = same month as the internal due date.';
update public.tax_policies set statutory_day = case
  when tax_type in ('vat','wht','rental','mri','tot','etims','excise_duty') then 20
  when tax_type in ('paye','nssf','sha','nita') then 9
  when tax_type = 'income_tax' then 30
  else statutory_day end
where statutory_day is null;
