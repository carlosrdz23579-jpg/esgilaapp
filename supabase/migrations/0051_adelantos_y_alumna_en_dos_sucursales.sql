-- =====================================================================
-- 0051  Adelantos de nómina y alumnas en las dos sucursales.
--  · loans.kind 'adelanto': monto completo, de la empresa, sin interés; se descuenta en la nómina que cubre
--    la fecha en que se dio (start_date). Si el pago no alcanza, lo que falta pasa a la siguiente (lo hace el cálculo).
--  · loan_skips.amount_cents: diferir solo una parte (null = no descontar nada ese periodo).
--  · students.person_id: la misma niña en CAR y en Viñedos; sus datos personales se copian entre ambas.
-- =====================================================================
alter table public.loans add column if not exists kind text not null default 'prestamo';
do $$ begin
  alter table public.loans add constraint loans_kind_ck check (kind in ('prestamo', 'adelanto'));
exception when duplicate_object then null; end $$;
do $$ begin
  alter table public.loans add constraint loans_adelanto_ck check (kind = 'prestamo' or (lender = 'empresa' and interest_cents = 0 and installment_cents = principal_cents));
exception when duplicate_object then null; end $$;

alter table public.loan_skips add column if not exists amount_cents bigint check (amount_cents is null or amount_cents > 0);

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
  if (new.company_id, new.employee_id, new.lender, new.principal_cents, new.interest_cents, new.installment_cents, new.start_date, new.reason, new.created_by, new.created_at, new.kind)
     is distinct from
     (old.company_id, old.employee_id, old.lender, old.principal_cents, old.interest_cents, old.installment_cents, old.start_date, old.reason, old.created_by, old.created_at, old.kind) then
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

create or replace function app.guard_loan_skip() returns trigger
language plpgsql security definer set search_path = public, app as $$
begin
  if tg_op = 'DELETE' then raise exception 'No se borra: se rechaza'; end if;
  if tg_op = 'INSERT' then
    if not app.is_backoffice() then new.status := 'pendiente'; new.created_by := auth.uid(); new.decided_by := null; new.decided_at := null; end if;
    return new;
  end if;
  if app.is_backoffice() then return new; end if;
  if (new.loan_id, new.skip_date, new.reason, new.created_by, new.created_at, new.amount_cents) is distinct from (old.loan_id, old.skip_date, old.reason, old.created_by, old.created_at, old.amount_cents)
     or old.status <> 'pendiente' or new.status not in ('autorizado', 'rechazado') then
    raise exception 'Solo se autoriza o rechaza una solicitud pendiente';
  end if;
  if not app.is_director() then raise exception 'Diferir un pago solo lo autoriza el director'; end if;
  new.decided_by := auth.uid(); new.decided_at := now();
  return new;
end $$;

-- ---------- La misma alumna en las dos sucursales ----------
alter table public.students add column if not exists person_id uuid;
create index if not exists students_person on public.students (person_id) where person_id is not null;

create or replace function public.link_students(p_a uuid, p_b uuid) returns uuid
language plpgsql security definer set search_path = public, app as $$
declare a public.students; b public.students; pid uuid;
begin
  select * into a from public.students where id = p_a; select * into b from public.students where id = p_b;
  if a.id is null or b.id is null then raise exception 'No encontré a la alumna'; end if;
  if a.company_id = b.company_id then raise exception 'Solo se ligan cuentas de sucursales distintas'; end if;
  if not ((app.has_perm('students','configure',a.company_id) or app.has_perm('billing','edit',a.company_id))
      and (app.has_perm('students','configure',b.company_id) or app.has_perm('billing','edit',b.company_id))) then
    raise exception 'Necesitas permiso en las dos sucursales';
  end if;
  if exists (select 1 from public.students s where s.person_id is not null and s.person_id in (a.person_id, b.person_id)
             and s.company_id in (a.company_id, b.company_id) and s.id not in (a.id, b.id)) then
    raise exception 'Una de las dos ya está ligada con otra cuenta de esa sucursal';
  end if;
  pid := coalesce(a.person_id, b.person_id, gen_random_uuid());
  update public.students set person_id = pid where id in (a.id, b.id) or (person_id is not null and person_id in (a.person_id, b.person_id));
  -- Los datos personales se completan con los de la otra cuenta (lo que tenga una y le falte a la otra)
  update public.students s set
    email = coalesce(s.email, o.email), curp = coalesce(s.curp, o.curp), birth_date = coalesce(s.birth_date, o.birth_date),
    guardian_name = coalesce(s.guardian_name, o.guardian_name), guardian_phone = coalesce(s.guardian_phone, o.guardian_phone),
    phone = coalesce(s.phone, o.phone), photo_path = coalesce(s.photo_path, o.photo_path), gender = coalesce(s.gender, o.gender)
  from public.students o where s.person_id = pid and o.person_id = pid and o.id <> s.id;
  return pid;
end $$;

create or replace function public.unlink_student(p_student uuid) returns void
language plpgsql security definer set search_path = public, app as $$
declare s public.students;
begin
  select * into s from public.students where id = p_student;
  if not (app.has_perm('students','configure',s.company_id) or app.has_perm('billing','edit',s.company_id)) then raise exception 'Sin permiso'; end if;
  update public.students set person_id = null where id = p_student;
  -- si solo queda una cuenta con ese person_id, también se suelta
  update public.students set person_id = null where person_id = s.person_id and (select count(*) from public.students where person_id = s.person_id) = 1;
end $$;
grant execute on function public.link_students(uuid, uuid), public.unlink_student(uuid) to authenticated;

-- Al cambiar datos personales en una cuenta ligada, se copian a la otra.
create or replace function app.sync_person() returns trigger
language plpgsql security definer set search_path = public, app as $$
begin
  if new.person_id is null or pg_trigger_depth() > 1 then return new; end if;
  if (new.email, new.curp, new.birth_date, new.guardian_name, new.guardian_phone, new.phone, new.photo_path, new.gender)
     is not distinct from (old.email, old.curp, old.birth_date, old.guardian_name, old.guardian_phone, old.phone, old.photo_path, old.gender) then return new; end if;
  update public.students set email = new.email, curp = new.curp, birth_date = new.birth_date, guardian_name = new.guardian_name,
    guardian_phone = new.guardian_phone, phone = new.phone, photo_path = new.photo_path, gender = new.gender
  where person_id = new.person_id and id <> new.id;
  return new;
end $$;
drop trigger if exists trg_sync_person on public.students;
create trigger trg_sync_person after update on public.students for each row execute function app.sync_person();

grant execute on all functions in schema app to authenticated;
notify pgrst, 'reload schema';
