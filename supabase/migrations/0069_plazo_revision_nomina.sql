-- =====================================================================
-- 0069 · Fecha y hora límite para que cada quien revise su nómina (antes fija: 18:00 del día de pago)
--  · companies.payroll_review_days / payroll_review_time: valor por defecto de la sucursal
--    (ej. 2 días después del último día trabajado, hasta las 18:00: si se pagó hasta el 19, el límite es el 21).
--  · payroll_runs.review_deadline: la fecha límite de ESA nómina. Se pone sola al publicarla y se puede cambiar.
-- =====================================================================
alter table public.companies add column if not exists payroll_review_days int not null default 2 check (payroll_review_days between 0 and 31);
alter table public.companies add column if not exists payroll_review_time time not null default '18:00';
alter table public.payroll_runs add column if not exists review_deadline timestamptz;

create or replace function app.default_review_deadline(p_run uuid) returns timestamptz
language sql stable security definer set search_path = public, app as $$
  select ((r.period_end + c.payroll_review_days) + c.payroll_review_time) at time zone 'America/Mexico_City'
  from public.payroll_runs r join public.companies c on c.id = r.company_id where r.id = p_run;
$$;
create or replace function app.run_deadline_on_publish() returns trigger language plpgsql security definer set search_path = public, app as $$
begin
  if new.status = 'en_revision' and old.status is distinct from 'en_revision' and new.review_deadline is null then
    new.review_deadline := app.default_review_deadline(new.id);
  end if;
  return new;
end $$;
drop trigger if exists trg_run_deadline_on_publish on public.payroll_runs;
create trigger trg_run_deadline_on_publish before update on public.payroll_runs for each row execute function app.run_deadline_on_publish();

-- Cambiar la fecha límite de una nómina (quien edita nómina)
create or replace function public.set_review_deadline(p_run uuid, p_deadline timestamptz) returns void
language plpgsql security definer set search_path = public, app as $$
declare r public.payroll_runs;
begin
  select * into r from public.payroll_runs where id = p_run;
  if r.id is null then raise exception 'No existe la nómina'; end if;
  if not app.has_perm('payroll','edit',r.company_id) then raise exception 'Sin permiso'; end if;
  if r.status = 'autorizada' then raise exception 'La nómina ya está autorizada'; end if;
  perform set_config('app.payroll_fn', 'on', true);
  update public.payroll_runs set review_deadline = p_deadline where id = p_run;
  perform set_config('app.payroll_fn', 'off', true);
end $$;
grant execute on function public.set_review_deadline(uuid, timestamptz) to authenticated;

-- Valor por defecto de la sucursal (quien configura nómina)
create or replace function public.set_review_defaults(p_company uuid, p_days int, p_time time) returns void
language plpgsql security definer set search_path = public, app as $$
begin
  if not (app.has_perm('payroll','authorize',p_company) or app.has_perm('companies','edit',p_company)) then raise exception 'Sin permiso'; end if;
  update public.companies set payroll_review_days = p_days, payroll_review_time = p_time where id = p_company;
end $$;
grant execute on function public.set_review_defaults(uuid, int, time) to authenticated;

-- Confirmación del empleado: hasta la fecha límite de esa nómina
create or replace function app.guard_confirmation() returns trigger
language plpgsql security definer set search_path = public, app as $$
declare r public.payroll_runs; pd date; lim timestamptz;
begin
  if app.is_backoffice() then return new; end if;
  select * into r from public.payroll_runs where id = new.run_id;
  if r.status <> 'en_revision' then raise exception 'Esta nómina no está abierta a revisión'; end if;
  if new.version <> r.current_version then raise exception 'Hay una versión más reciente de tu nómina; revisa esa'; end if;
  if new.employee_id is distinct from app.my_employee_id(r.company_id) then raise exception 'Solo puedes confirmar tu propia nómina'; end if;
  select pay_date into pd from public.payroll_lines where run_id = new.run_id and version = new.version and employee_id = new.employee_id;
  if not found then raise exception 'No apareces en esta nómina'; end if;
  lim := coalesce(r.review_deadline, (pd + time '18:00') at time zone 'America/Mexico_City');
  if now() > lim then
    raise exception 'El plazo para revisar tu nómina terminó el %', to_char(lim at time zone 'America/Mexico_City', 'DD/MM/YYYY HH24:MI');
  end if;
  new.created_by := auth.uid();
  return new;
end $$;
notify pgrst, 'reload schema';
