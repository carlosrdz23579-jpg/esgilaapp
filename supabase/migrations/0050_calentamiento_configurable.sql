-- =====================================================================
-- 0050  Quién participa en el calentamiento activo se configura por persona.
--   employees.in_warmup  null = según su departamento (Coach sí, Staff no); true/false = forzado
--   indicators.warmup_only  el indicador solo aplica a quien participa en el calentamiento
-- =====================================================================
alter table public.employees  add column if not exists in_warmup boolean;
alter table public.indicators add column if not exists warmup_only boolean not null default false;
update public.indicators set warmup_only = true where lower(name) like '%calentamiento%' and not warmup_only;

create or replace function app.in_warmup(p_employee uuid) returns boolean
language sql stable security definer set search_path = public, app as $$
  select coalesce(e.in_warmup, lower(trim(coalesce(d.name, ''))) = 'coach')
  from public.employees e left join public.departments d on d.id = e.department_id where e.id = p_employee;
$$;
-- is_coach se queda para lo que sí depende del departamento; el calentamiento usa in_warmup.
create or replace function app.guard_warmup() returns trigger
language plpgsql security definer set search_path = public, app as $$
begin
  if tg_op <> 'INSERT' then raise exception 'El registro de calentamiento no se edita: marca de nuevo el día'; end if;
  if not coalesce(app.in_warmup(new.employee_id), false) then raise exception 'Esta persona no participa en el calentamiento activo'; end if;
  if not app.is_backoffice() then
    new.created_by := auth.uid();
    if new.date > app.today_mx() then raise exception 'No se marca el calentamiento de días futuros'; end if;
    if exists (select 1 from public.employees e where e.id = new.employee_id and e.user_id = auth.uid()) then
      raise exception 'No puedes marcar tu propio calentamiento';
    end if;
  end if;
  return new;
end $$;
grant execute on all functions in schema app to authenticated;
notify pgrst, 'reload schema';
