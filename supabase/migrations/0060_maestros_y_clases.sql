-- =====================================================================
-- 0060  Quién da cada clase y su llegada contra el checador.
--   class_teachers: maestro de cada clase y qué días (titular o apoyo), desde/hasta.
--   class_changes:  suplencias ("la dio otra persona") y días sin clase (festivo, evento).
--   La llegada se compara con las checadas ya revisadas (las mismas que usa la nómina).
-- =====================================================================
create or replace function app.class_company(p uuid) returns uuid language sql stable security definer set search_path = public as $$
  select company_id from public.class_groups where id = p $$;
create or replace function app.can_teachers(p_company uuid, p_write boolean) returns boolean language sql stable security definer set search_path = public, app as $$
  select case when p_write then app.has_perm('students','configure',p_company) or app.has_perm('payroll_hours','edit',p_company)
              else app.can_see_students(p_company) or app.has_perm('payroll_hours','view',p_company) or app.has_perm('payroll_hours','edit',p_company) end $$;

create table if not exists public.class_teachers (
  id          uuid primary key default gen_random_uuid(),
  class_id    uuid not null references public.class_groups(id),
  employee_id uuid not null references public.employees(id),
  weekdays    smallint[] not null check (cardinality(weekdays) > 0),
  role        text not null default 'titular' check (role in ('titular', 'apoyo')),
  from_date   date not null default (now() at time zone 'America/Mexico_City')::date,
  to_date     date check (to_date is null or to_date >= from_date),
  created_by  uuid references public.app_users(id) default auth.uid(),
  created_at  timestamptz not null default now()
);
create index if not exists ct_class on public.class_teachers (class_id);
create index if not exists ct_emp on public.class_teachers (employee_id);
alter table public.class_teachers enable row level security;
drop policy if exists clt_sel on public.class_teachers; create policy clt_sel on public.class_teachers for select using (app.can_teachers(app.class_company(class_id), false));
drop policy if exists clt_ins on public.class_teachers; create policy clt_ins on public.class_teachers for insert with check (app.can_teachers(app.class_company(class_id), true));
drop policy if exists clt_upd on public.class_teachers; create policy clt_upd on public.class_teachers for update using (app.can_teachers(app.class_company(class_id), true));
grant select, insert, update on public.class_teachers to authenticated;
-- Solo se cierra (to_date) o se corrige el rol/días; nunca se borra, para no perder el historial.
create or replace function app.guard_class_teacher() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then raise exception 'No se borra: pon la fecha en que dejó la clase'; end if;
  if tg_op = 'UPDATE' and (new.class_id, new.employee_id, new.created_by, new.created_at) is distinct from (old.class_id, old.employee_id, old.created_by, old.created_at) then
    raise exception 'Para cambiar de maestro, cierra esta asignación y crea otra';
  end if;
  return new;
end $$;
drop trigger if exists trg_guard_ct on public.class_teachers;
create trigger trg_guard_ct before update or delete on public.class_teachers for each row execute function app.guard_class_teacher();
drop trigger if exists aud_class_teachers on public.class_teachers;
create trigger aud_class_teachers after insert or update on public.class_teachers for each row execute function app.audit();

create table if not exists public.class_changes (
  id            uuid primary key default gen_random_uuid(),
  class_id      uuid not null references public.class_groups(id),
  date          date not null,
  kind          text not null check (kind in ('suplencia', 'no_hubo')),
  employee_id   uuid references public.employees(id),      -- a quién le tocaba
  substitute_id uuid references public.employees(id),      -- quién la dio (suplencia)
  reason        text not null check (length(trim(reason)) >= 3),
  author_name   text,
  created_by    uuid references public.app_users(id) default auth.uid(),
  created_at    timestamptz not null default now(),
  cancelled_at  timestamptz,
  check (kind <> 'suplencia' or substitute_id is not null)
);
create index if not exists cc_class on public.class_changes (class_id, date);
alter table public.class_changes enable row level security;
drop policy if exists clc_sel on public.class_changes; create policy clc_sel on public.class_changes for select using (app.can_teachers(app.class_company(class_id), false));
drop policy if exists clc_ins on public.class_changes; create policy clc_ins on public.class_changes for insert with check (app.can_teachers(app.class_company(class_id), true));
drop policy if exists clc_upd on public.class_changes; create policy clc_upd on public.class_changes for update using (app.can_teachers(app.class_company(class_id), true));
grant select, insert, update on public.class_changes to authenticated;
create or replace function app.guard_class_change() returns trigger language plpgsql security definer set search_path = public, app as $$
begin
  if tg_op = 'DELETE' then raise exception 'No se borra: se cancela'; end if;
  if tg_op = 'INSERT' then new.created_by := auth.uid(); new.author_name := app.author_name(auth.uid()); new.cancelled_at := null; return new; end if;
  if (to_jsonb(new) - 'cancelled_at') <> (to_jsonb(old) - 'cancelled_at') or old.cancelled_at is not null then raise exception 'Solo se puede cancelar'; end if;
  return new;
end $$;
drop trigger if exists trg_guard_cc on public.class_changes;
create trigger trg_guard_cc before insert or update or delete on public.class_changes for each row execute function app.guard_class_change();
drop trigger if exists aud_class_changes on public.class_changes;
create trigger aud_class_changes after insert or update on public.class_changes for each row execute function app.audit();

grant execute on all functions in schema app to authenticated;
notify pgrst, 'reload schema';
