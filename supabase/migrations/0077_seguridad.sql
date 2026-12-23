-- =====================================================================
-- 0077  Endurecimiento de seguridad (revisión del 23/12/2026). Repetible.
--   1. Contadores de folio y de recibo: con RLS y sin acceso directo (solo las funciones los mueven).
--   2. Políticas UPDATE con "with check (true)": ahora la fila nueva debe cumplir lo mismo que la vieja
--      (antes alguien con permiso en una sucursal podía mover un registro a otra cambiando company_id).
--   3. Funciones que no revisaban permiso: saldo a favor, cupo de grupos y precio de plan.
--   4. Las funciones de la API solo las ejecuta quien inició sesión (no "anon").
--   5. Planeaciones: una planeación personal siempre trae a su empleado.
--   6. Usuarios: el correo y el id no se cambian, y solo un director activa o desactiva a otro director.
--   7. Bitácora (audit_log): nadie la escribe ni la cambia directo.
--   8. Archivos: tamaño máximo y tipos permitidos por bucket.
-- =====================================================================

-- 1 ---------------------------------------------------------------
alter table public.folio_counters enable row level security;
alter table public.receipt_counters enable row level security;
revoke all on public.folio_counters, public.receipt_counters from anon, authenticated;

-- 2 ---------------------------------------------------------------
do $$
declare p record;
begin
  for p in select schemaname, tablename, policyname, qual from pg_policies
           where schemaname = 'public' and cmd = 'UPDATE' and with_check = 'true' and qual is not null loop
    execute format('alter policy %I on %I.%I with check (%s)', p.policyname, p.schemaname, p.tablename, p.qual);
  end loop;
end $$;

-- 3 ---------------------------------------------------------------
create or replace function public.student_credit(p_student uuid) returns bigint
language plpgsql stable security definer set search_path = public, app as $$
declare co uuid;
begin
  select company_id into co from public.students where id = p_student;
  if co is null then return 0; end if;
  if not (app.can_cash(co) or app.can_billing(co) or app.can_see_students(co)) then raise exception 'Sin permiso'; end if;
  return app.student_credit(p_student);
end $$;

create or replace function public.group_taken(p_class uuid, p_month date) returns integer
language plpgsql stable security definer set search_path = public, app as $$
begin
  if not app.is_active_user() then raise exception 'Sin sesión'; end if;
  return app.group_taken(p_class, p_month);
end $$;

create or replace function public.group_load(p_class uuid, p_month date) returns table (weekday smallint, taken integer)
language plpgsql stable security definer set search_path = public, app as $$
begin
  if not app.is_active_user() then raise exception 'Sin sesión'; end if;
  return query select * from app.group_load(p_class, p_month);
end $$;

create or replace function public.plan_price_at(p_plan uuid, p_month date) returns bigint
language plpgsql stable security definer set search_path = public, app as $$
begin
  if not app.is_active_user() then raise exception 'Sin sesión'; end if;
  return app.plan_price(p_plan, p_month);
end $$;

-- 4 ---------------------------------------------------------------
do $$
declare f record;
begin
  for f in select p.oid::regprocedure as sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace
           where n.nspname = 'public' and p.prokind = 'f'
             and not exists (select 1 from pg_depend d where d.objid = p.oid and d.deptype = 'e') loop   -- no las de extensiones
    execute format('revoke execute on function %s from public', f.sig);
    if exists (select 1 from pg_roles where rolname = 'anon') then execute format('revoke execute on function %s from anon', f.sig); end if;
    execute format('grant execute on function %s to authenticated', f.sig);
  end loop;
end $$;
-- lo que se cree después tampoco queda abierto a anon
alter default privileges in schema public revoke execute on functions from public;
do $$ begin if exists (select 1 from pg_roles where rolname = 'anon') then execute 'alter default privileges in schema public revoke execute on functions from anon'; end if; end $$;
alter default privileges in schema public grant execute on functions to authenticated;

-- 5 ---------------------------------------------------------------
create or replace function app.planning_needs_employee() returns trigger language plpgsql as $$
begin
  if new.kind <> 'general' and new.employee_id is null then raise exception 'La planeación debe ser de un empleado'; end if;
  return new;
end $$;
drop trigger if exists trg_planning_needs_employee on public.planning_files;
create trigger trg_planning_needs_employee before insert on public.planning_files for each row execute function app.planning_needs_employee();

-- 6 ---------------------------------------------------------------
create or replace function app.guard_user_identity() returns trigger language plpgsql security definer set search_path = public, app as $$
begin
  if app.is_backoffice() then return new; end if;
  if new.id is distinct from old.id or new.email is distinct from old.email then
    raise exception 'El correo y el identificador de un usuario no se cambian aquí';
  end if;
  if old.role = 'director' and new.status is distinct from old.status and not app.is_director() then
    raise exception 'Solo un director puede activar o desactivar a otro director';
  end if;
  return new;
end $$;
drop trigger if exists trg_guard_user_identity on public.app_users;
create trigger trg_guard_user_identity before update on public.app_users for each row execute function app.guard_user_identity();

-- 7 ---------------------------------------------------------------
revoke insert, update, delete, truncate on public.audit_log from authenticated;
do $$ begin if exists (select 1 from pg_roles where rolname = 'anon') then execute 'revoke all on public.audit_log from anon'; end if; end $$;

-- 8 ---------------------------------------------------------------
do $$ begin
  if exists (select 1 from information_schema.columns where table_schema = 'storage' and table_name = 'buckets' and column_name = 'file_size_limit') then
    update storage.buckets set file_size_limit = 5 * 1024 * 1024, allowed_mime_types = array['image/jpeg', 'image/png', 'image/webp'] where id in ('avatars', 'fotos-alumnas');
    update storage.buckets set file_size_limit = 15 * 1024 * 1024, allowed_mime_types = array['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'application/pdf'] where id = 'comprobantes';
    update storage.buckets set file_size_limit = 25 * 1024 * 1024 where id = 'planeaciones';
  end if;
end $$;

notify pgrst, 'reload schema';
