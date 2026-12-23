-- =====================================================================
-- 0072 · (correr DESPUÉS de 0071)
--  1) Registro manual de llegadas/salidas (ej. Ángel en recepción) para compararlo con el reloj checador.
--  2) Tareas: propias o asignadas a otras personas, con fecha límite y notas.
--  3) Gastos y entradas de inventario con autorización: quien no tiene "Gastos → Autorizar"
--     los registra como PENDIENTES; no cuentan (ni suman inventario) hasta que alguien los autoriza.
-- =====================================================================

-- ---------------- 1) Registro manual ----------------
create table if not exists public.manual_punches (
  id            uuid primary key default gen_random_uuid(),
  company_id    uuid not null references public.companies(id),
  employee_id   uuid not null references public.employees(id),
  date          date not null default app.today_mx(),
  time          text not null check (time ~ '^([01]\d|2[0-3]):[0-5]\d$'),
  kind          text not null default 'entrada' check (kind in ('entrada', 'salida')),
  note          text,
  author_name   text,
  created_by    uuid references public.app_users(id) default auth.uid(),
  created_at    timestamptz not null default now(),
  cancelled_at  timestamptz,
  cancel_reason text
);
create index if not exists mp_emp_date on public.manual_punches (employee_id, date);
alter table public.manual_punches enable row level security;
drop policy if exists mp_sel on public.manual_punches; create policy mp_sel on public.manual_punches for select using (
  app.has_perm('manual_punches','view',company_id) or app.has_perm('manual_punches','create',company_id) or app.has_perm('payroll_hours','view',company_id));
drop policy if exists mp_ins on public.manual_punches; create policy mp_ins on public.manual_punches for insert with check (app.has_perm('manual_punches','create',company_id));
drop policy if exists mp_upd on public.manual_punches; create policy mp_upd on public.manual_punches for update
  using (app.has_perm('manual_punches','create',company_id) or app.has_perm('payroll_hours','edit',company_id)) with check (true);
grant select, insert on public.manual_punches to authenticated;
grant update (cancelled_at, cancel_reason) on public.manual_punches to authenticated;
create or replace function app.guard_manual_punch() returns trigger language plpgsql security definer set search_path = public, app as $$
begin
  if tg_op = 'INSERT' then new.author_name := app.my_name(); new.cancelled_at := null;
    if not exists (select 1 from public.employees e where e.id = new.employee_id and e.company_id = new.company_id) then raise exception 'El empleado es de otra sucursal'; end if;
    return new; end if;
  if old.cancelled_at is not null then raise exception 'Ya está anulado'; end if;
  if new.cancelled_at is not null and coalesce(trim(new.cancel_reason), '') = '' then raise exception 'Escribe por qué se anula'; end if;
  return new;
end $$;
drop trigger if exists trg_guard_manual_punch on public.manual_punches;
create trigger trg_guard_manual_punch before insert or update on public.manual_punches for each row execute function app.guard_manual_punch();
drop trigger if exists aud_manual_punches on public.manual_punches;
create trigger aud_manual_punches after insert or update on public.manual_punches for each row execute function app.audit();

-- ---------------- 2) Tareas ----------------
create table if not exists public.tasks (
  id           uuid primary key default gen_random_uuid(),
  company_id   uuid references public.companies(id),
  title        text not null check (length(trim(title)) > 0),
  notes        text,
  due_on       date,
  assigned_to  uuid not null references public.app_users(id),
  created_by   uuid not null references public.app_users(id) default auth.uid(),
  author_name  text,
  assignee_name text,
  created_at   timestamptz not null default now(),
  done_at      timestamptz,
  done_note    text,
  cancelled_at timestamptz,
  cancel_reason text
);
create index if not exists tk_assigned on public.tasks (assigned_to) where done_at is null and cancelled_at is null;
create table if not exists public.task_notes (
  id          uuid primary key default gen_random_uuid(),
  task_id     uuid not null references public.tasks(id),
  body        text not null check (length(trim(body)) > 0),
  author_name text,
  created_by  uuid references public.app_users(id) default auth.uid(),
  created_at  timestamptz not null default now()
);
alter table public.tasks enable row level security;
alter table public.task_notes enable row level security;
create or replace function app.task_visible(t uuid) returns boolean language sql stable security definer set search_path = public, app as $$
  select exists (select 1 from public.tasks x where x.id = t and (x.assigned_to = auth.uid() or x.created_by = auth.uid()
    or app.has_perm('tasks','view',x.company_id) or app.is_director()));
$$;
drop policy if exists tk_sel on public.tasks; create policy tk_sel on public.tasks for select using (assigned_to = auth.uid() or created_by = auth.uid() or app.has_perm('tasks','view',company_id) or app.is_director());
drop policy if exists tk_ins on public.tasks; create policy tk_ins on public.tasks for insert with check (
  created_by = auth.uid() and app.is_active_user() and (assigned_to = auth.uid() or app.has_perm('tasks','create',company_id) or app.is_director()));
drop policy if exists tk_upd on public.tasks; create policy tk_upd on public.tasks for update using (assigned_to = auth.uid() or created_by = auth.uid() or app.has_perm('tasks','edit',company_id)) with check (true);
grant select, insert on public.tasks to authenticated;
grant update (title, notes, due_on, done_at, done_note, cancelled_at, cancel_reason) on public.tasks to authenticated;
drop policy if exists tn_sel on public.task_notes; create policy tn_sel on public.task_notes for select using (app.task_visible(task_id));
drop policy if exists tn_ins on public.task_notes; create policy tn_ins on public.task_notes for insert with check (created_by = auth.uid() and app.task_visible(task_id));
grant select, insert on public.task_notes to authenticated;
create or replace function app.guard_task() returns trigger language plpgsql security definer set search_path = public, app as $$
begin
  if tg_op = 'INSERT' then
    new.author_name := app.my_name();
    new.assignee_name := (select coalesce(nullif(full_name, ''), email) from public.app_users where id = new.assigned_to);
    new.done_at := null; new.cancelled_at := null; return new;
  end if;
  -- solo quien la creó (o con permiso de editar tareas) cambia título, fecha o notas; quien la tiene asignada la marca hecha
  if (new.title, new.notes, new.due_on) is distinct from (old.title, old.notes, old.due_on)
     and old.created_by <> auth.uid() and not app.has_perm('tasks','edit',old.company_id) and not app.is_director() then
    raise exception 'Solo quien creó la tarea puede cambiarla';
  end if;
  if new.cancelled_at is not null and old.cancelled_at is null then
    if old.created_by <> auth.uid() and not app.has_perm('tasks','edit',old.company_id) and not app.is_director() then raise exception 'Solo quien creó la tarea puede cancelarla'; end if;
    if coalesce(trim(new.cancel_reason), '') = '' then raise exception 'Escribe por qué se cancela'; end if;
  end if;
  return new;
end $$;
drop trigger if exists trg_guard_task on public.tasks;
create trigger trg_guard_task before insert or update on public.tasks for each row execute function app.guard_task();
create or replace function app.guard_task_note() returns trigger language plpgsql security definer set search_path = public, app as $$
begin new.author_name := app.my_name(); return new; end $$;
drop trigger if exists trg_guard_task_note on public.task_notes;
create trigger trg_guard_task_note before insert on public.task_notes for each row execute function app.guard_task_note();
drop trigger if exists aud_tasks on public.tasks;
create trigger aud_tasks after insert or update on public.tasks for each row execute function app.audit();

-- Personas a las que se les puede asignar una tarea (usuarios activos)
create or replace function public.task_people() returns table (id uuid, name text)
language sql stable security definer set search_path = public, app as $$
  select u.id, coalesce(nullif(u.full_name, ''), u.email) from public.app_users u where u.status = 'active' and app.is_active_user() order by 2;
$$;
grant execute on function public.task_people() to authenticated;

-- ---------------- 3) Gastos y entradas con autorización ----------------
alter table public.expenses add column if not exists status text not null default 'aprobado' check (status in ('aprobado', 'pendiente', 'rechazado'));
alter table public.expenses add column if not exists reviewed_name text;
alter table public.expenses add column if not exists reviewed_at timestamptz;
alter table public.expenses add column if not exists review_note text;
alter table public.stock_moves add column if not exists status text not null default 'aprobado' check (status in ('aprobado', 'pendiente', 'rechazado'));
alter table public.stock_moves add column if not exists reviewed_name text;
alter table public.stock_moves add column if not exists reviewed_at timestamptz;
alter table public.stock_moves add column if not exists review_note text;

create or replace function app.purchase_status() returns trigger language plpgsql security definer set search_path = public, app as $$
begin
  if app.is_backoffice() or app.is_director() or app.has_perm('expenses','authorize',new.company_id) then new.status := 'aprobado';
  elsif tg_table_name = 'stock_moves' and to_jsonb(new)->>'kind' <> 'entrada' then new.status := 'aprobado';      -- ventas, conteos, mermas: como antes
  elsif tg_table_name = 'expenses' and to_jsonb(new)->>'recurring_id' is not null then new.status := 'aprobado';  -- gastos fijos que se crean solos
  else new.status := 'pendiente'; end if;
  new.reviewed_name := null; new.reviewed_at := null;
  return new;
end $$;
drop trigger if exists trg_expense_status on public.expenses;
create trigger trg_expense_status before insert on public.expenses for each row execute function app.purchase_status();
drop trigger if exists trg_stock_status on public.stock_moves;
create trigger trg_stock_status before insert on public.stock_moves for each row execute function app.purchase_status();

-- Los movimientos siguen sin editarse; lo único que cambia es su autorización (desde review_purchase)
create or replace function app.guard_stock_move() returns trigger language plpgsql security definer set search_path = public, app as $$
begin
  if tg_op = 'UPDATE' and coalesce(current_setting('app.purchase_review', true), '') = 'on'
     and (to_jsonb(new) - array['status','reviewed_name','reviewed_at','review_note']) = (to_jsonb(old) - array['status','reviewed_name','reviewed_at','review_note']) then
    return new;
  end if;
  if tg_op <> 'INSERT' then raise exception 'Los movimientos de inventario no se editan ni se borran: registra un ajuste'; end if;
  new.author_name := coalesce(new.author_name, app.author_name(auth.uid()));
  if new.kind in ('ajuste', 'merma') and length(trim(coalesce(new.note, ''))) < 3 then raise exception 'Escribe el motivo del ajuste'; end if;
  return new;
end $$;

-- El inventario solo cuenta lo autorizado
create or replace view public.stock_levels with (security_invoker = true) as
  select company_id, product_id, size, sum(qty)::int as qty, max(created_at) as last_move
  from public.stock_moves where status = 'aprobado' group by company_id, product_id, size;
grant select on public.stock_levels to authenticated;

-- Autorizar o rechazar (gasto o entrada de inventario)
create or replace function public.review_purchase(p_kind text, p_id uuid, p_ok boolean, p_note text default null) returns void
language plpgsql security definer set search_path = public, app as $$
declare co uuid; st text;
begin
  if p_kind = 'gasto' then select company_id, status into co, st from public.expenses where id = p_id;
  elsif p_kind = 'entrada' then select company_id, status into co, st from public.stock_moves where id = p_id;
  else raise exception 'Tipo no válido'; end if;
  if co is null then raise exception 'No existe'; end if;
  if not (app.is_director() or app.has_perm('expenses','authorize',co)) then raise exception 'Sin permiso para autorizar'; end if;
  if st <> 'pendiente' then raise exception 'Ya se revisó'; end if;
  if not p_ok and coalesce(trim(p_note), '') = '' then raise exception 'Escribe por qué se rechaza'; end if;
  if p_kind = 'gasto' then
    update public.expenses set status = case when p_ok then 'aprobado' else 'rechazado' end, reviewed_name = app.my_name(), reviewed_at = now(), review_note = p_note where id = p_id;
  else
    perform set_config('app.purchase_review', 'on', true);
    update public.stock_moves set status = case when p_ok then 'aprobado' else 'rechazado' end, reviewed_name = app.my_name(), reviewed_at = now(), review_note = p_note where id = p_id;
    perform set_config('app.purchase_review', '', true);
  end if;
end $$;
grant execute on function public.review_purchase(text, uuid, boolean, text) to authenticated;
notify pgrst, 'reload schema';
