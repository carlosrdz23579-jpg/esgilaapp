-- =====================================================================
-- 0070 · Días inhábiles, vacaciones, permisos e incapacidades para la nómina
--  · day_offs: un rango de fechas para todo el personal o para ciertos empleados, departamentos o grupos.
--    paid = true  → el día se paga según su horario (aunque no cheque) y no cuenta como falta.
--    paid = false → el día no se paga y tampoco cuenta como falta (si trabajó, se paga lo trabajado).
--  · Nada se borra: se cancela con motivo.
-- =====================================================================
create table if not exists public.day_offs (
  id             uuid primary key default gen_random_uuid(),
  company_id     uuid not null references public.companies(id),
  kind           text not null check (kind in ('inhabil', 'vacaciones', 'permiso', 'incapacidad')),
  title          text not null check (length(trim(title)) > 0),
  date_from      date not null,
  date_to        date not null,
  paid           boolean not null default true,
  all_employees  boolean not null default false,
  employee_ids   uuid[] not null default '{}',
  department_ids uuid[] not null default '{}',
  group_ids      uuid[] not null default '{}',
  note           text,
  author_name    text,
  created_by     uuid references public.app_users(id) default auth.uid(),
  created_at     timestamptz not null default now(),
  cancelled_at   timestamptz,
  cancel_reason  text,
  cancelled_name text,
  check (date_to >= date_from),
  check (all_employees or cardinality(employee_ids) + cardinality(department_ids) + cardinality(group_ids) > 0)
);
create index if not exists do_company_dates on public.day_offs (company_id, date_from, date_to);
alter table public.day_offs enable row level security;
drop policy if exists do_sel on public.day_offs; create policy do_sel on public.day_offs for select using (
  app.has_perm('payroll_hours','view',company_id) or app.has_perm('payroll','view',company_id) or app.has_perm('employees','view',company_id)
  or (all_employees and app.my_employee_id(company_id) is not null) or app.my_employee_id(company_id) = any(employee_ids));
drop policy if exists do_ins on public.day_offs; create policy do_ins on public.day_offs for insert
  with check (app.has_perm('payroll_hours','edit',company_id) or app.has_perm('payroll','edit',company_id));
drop policy if exists do_upd on public.day_offs; create policy do_upd on public.day_offs for update
  using (app.has_perm('payroll_hours','edit',company_id) or app.has_perm('payroll','edit',company_id))
  with check (app.has_perm('payroll_hours','edit',company_id) or app.has_perm('payroll','edit',company_id));
grant select, insert on public.day_offs to authenticated;
grant update (cancelled_at, cancel_reason) on public.day_offs to authenticated;

create or replace function app.guard_day_off() returns trigger language plpgsql security definer set search_path = public, app as $$
begin
  if tg_op = 'INSERT' then new.author_name := app.my_name(); new.cancelled_at := null; new.cancelled_name := null; return new; end if;
  if old.cancelled_at is not null then raise exception 'Ya está cancelado'; end if;
  if new.cancelled_at is not null then
    if coalesce(trim(new.cancel_reason), '') = '' then raise exception 'Escribe por qué se cancela'; end if;
    new.cancelled_at := now(); new.cancelled_name := app.my_name();
  end if;
  return new;
end $$;
drop trigger if exists trg_guard_day_off on public.day_offs;
create trigger trg_guard_day_off before insert or update on public.day_offs for each row execute function app.guard_day_off();
drop trigger if exists aud_day_offs on public.day_offs;
create trigger aud_day_offs after insert or update on public.day_offs for each row execute function app.audit();
notify pgrst, 'reload schema';
