-- =====================================================================
-- 0053  Adelantos: día en que se dio y nómina en la que se descuenta.
--   loans.given_on  día en que se entregó el dinero (start_date = inicio de la nómina donde se descuenta).
-- =====================================================================
alter table public.loans add column if not exists given_on date;
update public.loans set given_on = start_date where kind = 'adelanto' and given_on is null;
do $$ begin
  alter table public.loans add constraint loans_given_ck check (given_on is null or given_on <= start_date + 31);
exception when duplicate_object then null; end $$;

create or replace function app.guard_loan() returns trigger
language plpgsql security definer set search_path = public, app as $$
begin
  if tg_op = 'DELETE' then raise exception 'Un préstamo no se borra: se cancela'; end if;
  if tg_op = 'INSERT' then
    if not app.is_backoffice() then
      new.status := 'pendiente'; new.created_by := auth.uid(); new.decided_by := null; new.decided_at := null; new.decision_note := null;
    end if;
    return new;
  end if;
  if app.is_backoffice() or coalesce(current_setting('app.loan_fn', true), '') = 'on' then return new; end if;
  if (new.company_id, new.employee_id, new.lender, new.principal_cents, new.interest_cents, new.installment_cents, new.start_date, new.reason, new.created_by, new.created_at, new.kind, new.given_on)
     is distinct from
     (old.company_id, old.employee_id, old.lender, old.principal_cents, old.interest_cents, old.installment_cents, old.start_date, old.reason, old.created_by, old.created_at, old.kind, old.given_on) then
    raise exception 'Un préstamo no se edita: cancélalo y registra otro';
  end if;
  if not ((old.status = 'pendiente' and new.status in ('activo', 'rechazado')) or (old.status = 'activo' and new.status = 'cancelado')) then
    raise exception 'Cambio de estado no permitido (% -> %)', old.status, new.status;
  end if;
  if new.status in ('activo', 'rechazado') then
    if not app.emp_perm('payroll', 'authorize', old.employee_id) then raise exception 'Necesitas permiso de autorizar nómina'; end if;
    if old.created_by = auth.uid() and not app.is_director() then raise exception 'No puedes autorizar lo que tú capturaste'; end if;
    if old.lender = 'director' and not app.is_director() then raise exception 'Un préstamo personal del director solo lo autoriza el director'; end if;
  end if;
  new.decided_by := auth.uid(); new.decided_at := now();
  return new;
end $$;

grant execute on all functions in schema app to authenticated;
notify pgrst, 'reload schema';
