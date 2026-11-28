-- =====================================================================
-- 0049  Gastos. Repetible.  (Permiso 'expenses': view = ver, edit = capturar, configure = categorías y fijos)
--   expense_categories   categorías por sucursal, cada una de tipo: administrativo | costo | inversion
--   expenses             gasto con fecha, mes al que corresponde, categoría, monto, forma de pago,
--                        proveedor, y opcionalmente ligado a un EVENTO o a un PRODUCTO (para sacar su utilidad)
--   recurring_expenses   gastos fijos mensuales (renta, luz, EVO…) que se generan solos cada mes
--   events               eventos de ESGILA (para sumar sus ingresos y gastos)
--   departments.expense_kind  la nómina de cada departamento cuenta como costo (maestros) o gasto administrativo (staff)
--   sale_lines.event_id  una venta se puede ligar a un evento (inscripciones, boletos…)
-- Los gastos no se borran: se cancelan con motivo.
-- =====================================================================
alter table public.departments add column if not exists expense_kind text not null default 'administrativo' check (expense_kind in ('administrativo', 'costo'));
update public.departments set expense_kind = 'costo'
  where expense_kind = 'administrativo' and (name ilike '%coach%' or name ilike '%maestr%' or name ilike '%entrenad%' or name ilike '%instructor%' or name ilike '%profes%')
    and not exists (select 1 from public.departments d2 where d2.expense_kind = 'costo');

create table if not exists public.expense_categories (
  id          uuid primary key default gen_random_uuid(),
  company_id  uuid not null references public.companies(id),
  name        text not null check (length(trim(name)) > 0),
  kind        text not null check (kind in ('administrativo', 'costo', 'inversion')),
  is_active   boolean not null default true,
  sort        int not null default 0,
  created_at  timestamptz not null default now()
);
create unique index if not exists ec_name on public.expense_categories (company_id, lower(name));

create table if not exists public.events (
  id          uuid primary key default gen_random_uuid(),
  company_id  uuid not null references public.companies(id),
  name        text not null check (length(trim(name)) > 0),
  date        date,
  end_date    date,
  notes       text,
  is_closed   boolean not null default false,
  created_at  timestamptz not null default now()
);

create table if not exists public.recurring_expenses (
  id           uuid primary key default gen_random_uuid(),
  company_id   uuid not null references public.companies(id),
  category_id  uuid not null references public.expense_categories(id),
  description  text not null,
  amount_cents bigint not null check (amount_cents > 0),
  day          int not null default 1 check (day between 1 and 28),
  from_month   date not null default date_trunc('month', now())::date,
  to_month     date,
  is_active    boolean not null default true,
  created_at   timestamptz not null default now()
);

create table if not exists public.expenses (
  id             uuid primary key default gen_random_uuid(),
  company_id     uuid not null references public.companies(id),
  date           date not null default app.today_mx(),
  month          date not null check (extract(day from month) = 1),     -- mes al que corresponde
  category_id    uuid not null references public.expense_categories(id),
  description    text not null check (length(trim(description)) > 0),
  amount_cents   bigint not null check (amount_cents > 0),
  payment_method text,
  supplier       text,
  event_id       uuid references public.events(id),
  product_id     uuid references public.products(id),
  product_qty    numeric(10,2),
  recurring_id   uuid references public.recurring_expenses(id),
  author_name    text,
  created_by     uuid references public.app_users(id) default auth.uid(),
  created_at     timestamptz not null default now(),
  cancelled_at   timestamptz,
  cancel_reason  text,
  cancelled_name text,
  unique (recurring_id, month)
);
create index if not exists exp_month on public.expenses (company_id, month);

alter table public.sale_lines add column if not exists event_id uuid references public.events(id);

create or replace function app.guard_expense() returns trigger
language plpgsql security definer set search_path = public, app as $$
begin
  if tg_op = 'DELETE' then raise exception 'Los gastos no se borran: se cancelan'; end if;
  if tg_op = 'INSERT' then
    if not app.is_backoffice() then new.created_by := auth.uid(); end if;
    new.author_name := app.author_name(new.created_by); return new;
  end if;
  if old.cancelled_at is not null then raise exception 'Ese gasto ya está cancelado'; end if;
  if new.cancelled_at is not null then
    if length(trim(coalesce(new.cancel_reason, ''))) < 3 then raise exception 'Escribe el motivo de la cancelación'; end if;
    new.cancelled_name := app.author_name(auth.uid());
  end if;
  return new;
end $$;
drop trigger if exists trg_guard_exp on public.expenses;
create trigger trg_guard_exp before insert or update or delete on public.expenses for each row execute function app.guard_expense();
do $$ declare t text; begin
  foreach t in array array['expenses','expense_categories','recurring_expenses','events'] loop
    execute format('drop trigger if exists aud_%1$s on public.%1$s', t);
    execute format('create trigger aud_%1$s after insert or update on public.%1$s for each row execute function app.audit()', t);
    execute format('alter table public.%I enable row level security', t);
  end loop;
end $$;

create or replace function app.can_expenses(c uuid) returns boolean language sql stable security definer set search_path = public, app as $$
  select app.has_perm('expenses','view',c) or app.has_perm('expenses','edit',c) or app.has_perm('expenses','configure',c) $$;
drop policy if exists ec_sel on public.expense_categories; create policy ec_sel on public.expense_categories for select using (app.can_expenses(company_id));
drop policy if exists ec_ins on public.expense_categories; create policy ec_ins on public.expense_categories for insert with check (app.has_perm('expenses','configure',company_id));
drop policy if exists ec_upd on public.expense_categories; create policy ec_upd on public.expense_categories for update using (app.has_perm('expenses','configure',company_id)) with check (true);
drop policy if exists re_sel on public.recurring_expenses; create policy re_sel on public.recurring_expenses for select using (app.can_expenses(company_id));
drop policy if exists re_ins on public.recurring_expenses; create policy re_ins on public.recurring_expenses for insert with check (app.has_perm('expenses','configure',company_id));
drop policy if exists re_upd on public.recurring_expenses; create policy re_upd on public.recurring_expenses for update using (app.has_perm('expenses','configure',company_id)) with check (true);
drop policy if exists ex_sel on public.expenses; create policy ex_sel on public.expenses for select using (app.can_expenses(company_id));
drop policy if exists ex_ins on public.expenses; create policy ex_ins on public.expenses for insert with check (app.has_perm('expenses','edit',company_id));
drop policy if exists ex_upd on public.expenses; create policy ex_upd on public.expenses for update using (app.has_perm('expenses','edit',company_id)) with check (true);
drop policy if exists ev_sel on public.events; create policy ev_sel on public.events for select using (app.can_expenses(company_id) or app.has_perm('cashbox','edit',company_id) or app.can_billing(company_id));
drop policy if exists ev_ins on public.events; create policy ev_ins on public.events for insert with check (app.has_perm('expenses','edit',company_id) or app.has_perm('billing','configure',company_id));
drop policy if exists ev_upd on public.events; create policy ev_upd on public.events for update using (app.has_perm('expenses','edit',company_id) or app.has_perm('billing','configure',company_id)) with check (true);
grant select, insert, update on public.expenses, public.expense_categories, public.recurring_expenses, public.events to authenticated;

-- Genera los gastos fijos del mes (una vez por gasto y mes; si ya existe, no lo repite)
create or replace function public.generate_recurring(p_company uuid, p_month date) returns int
language plpgsql security definer set search_path = public, app as $$
declare m date := date_trunc('month', p_month)::date; n int;
begin
  if not app.has_perm('expenses','edit',p_company) then raise exception 'Sin permiso'; end if;
  insert into public.expenses (company_id, date, month, category_id, description, amount_cents, recurring_id, author_name)
  select r.company_id, (m + (r.day - 1))::date, m, r.category_id, r.description, r.amount_cents, r.id, 'Gasto fijo (automático)'
  from public.recurring_expenses r
  where r.company_id = p_company and r.is_active and r.from_month <= m and (r.to_month is null or r.to_month >= m)
  on conflict (recurring_id, month) do nothing;
  get diagnostics n = row_count; return n;
end $$;
grant execute on function public.generate_recurring(uuid, date) to authenticated;

-- Nómina del mes (lo autorizado, por fecha de pago), separada en costo (maestros) y administrativo (staff)
create or replace function public.payroll_expense(p_company uuid, p_month date)
returns table (department text, kind text, people int, gross_cents bigint)
language sql stable security definer set search_path = public, app as $$
  select coalesce(d.name, 'Sin departamento'), coalesce(d.expense_kind, 'administrativo'), count(distinct l.employee_id)::int, sum(l.gross_cents)::bigint
  from public.payroll_runs r
  join public.payroll_lines l on l.run_id = r.id and l.version = r.authorized_version
  join public.employees e on e.id = l.employee_id
  left join public.departments d on d.id = e.department_id
  where r.company_id = p_company and r.status = 'autorizada' and date_trunc('month', l.pay_date) = date_trunc('month', p_month)
    and app.can_expenses(p_company)
  group by 1, 2 order by 2, 1;
$$;
grant execute on function public.payroll_expense(uuid, date) to authenticated;

-- Categorías iniciales (si la sucursal no tiene)
insert into public.expense_categories (company_id, name, kind, sort)
select c.id, x.n, x.k, x.s from public.companies c
cross join (values ('Renta','administrativo',1),('Luz','administrativo',2),('Agua','administrativo',3),('Internet y teléfono','administrativo',4),
  ('EVO / software','administrativo',5),('Contabilidad','administrativo',6),('Limpieza','administrativo',7),('Mantenimiento','administrativo',8),
  ('Publicidad','administrativo',9),('Papelería','administrativo',10),('Comisiones bancarias','administrativo',11),('Otros gastos','administrativo',12),
  ('Maestros externos / jueces','costo',20),('Material para clases','costo',21),('Compra de mercancía','costo',22),('Gastos de eventos','costo',23),
  ('Equipo y aparatos','inversion',30),('Remodelación','inversion',31),('Mobiliario','inversion',32)) as x(n, k, s)
where not exists (select 1 from public.expense_categories ec where ec.company_id = c.id);

-- Registrar venta: ahora guarda el evento de cada renglón (si se eligió)
create or replace function public.register_sale(p_company uuid, p_student uuid, p_customer text, p_lines jsonb, p_payments jsonb, p_note text default null)
returns uuid language plpgsql security definer set search_path = public, app as $$
declare sess uuid; sale uuid; fol int; l jsonb; total bigint := 0; paid bigint := 0; credit bigint; used bigint := 0; me text := app.author_name(auth.uid());
begin
  if not app.has_perm('cashbox','edit',p_company) then raise exception 'Sin permiso para cobrar'; end if;
  perform app.close_stale_sessions(p_company);
  select id into sess from public.cash_sessions where company_id = p_company and opened_by = auth.uid() and closed_at is null;
  if sess is null then raise exception 'Abre tu caja antes de cobrar'; end if;
  if jsonb_array_length(coalesce(p_lines, '[]')) = 0 then raise exception 'La venta no tiene nada'; end if;
  select coalesce(sum((x->>'amount_cents')::bigint), 0) into total from jsonb_array_elements(p_lines) x;
  select coalesce(sum((x->>'amount_cents')::bigint), 0) into paid from jsonb_array_elements(coalesce(p_payments, '[]')) x;
  if paid > total then raise exception 'Lo pagado (%) es más que el total (%)', paid / 100.0, total / 100.0; end if;
  if paid < total and p_student is null then raise exception 'Una venta de mostrador se paga completa; para dejar adeudo elige a la alumna'; end if;
  for l in select * from jsonb_array_elements(p_lines) loop
    if l->>'kind' = 'mensualidad' then
      if exists (select 1 from public.sale_lines x join public.sales s on s.id = x.sale_id
                 where x.kind = 'mensualidad' and x.subscription_id = (l->>'subscription_id')::uuid and x.month = (l->>'month')::date and s.cancelled_at is null)
         or exists (select 1 from public.plan_prepaid_months m where m.subscription_id = (l->>'subscription_id')::uuid and m.month = (l->>'month')::date) then
        raise exception 'La mensualidad de % ya está cobrada', to_char((l->>'month')::date, 'MM/YYYY');
      end if;
    end if;
    if l->>'kind' = 'saldo_favor' and p_student is null then raise exception 'El saldo a favor necesita una alumna'; end if;
  end loop;
  select coalesce(sum((x->>'amount_cents')::bigint), 0) into used from jsonb_array_elements(coalesce(p_payments, '[]')) x
    join public.payment_methods m on m.id = (x->>'payment_method_id')::uuid where m.name = 'Saldo a favor';
  if used > 0 then
    credit := app.student_credit(p_student);
    if p_student is null or used > credit then raise exception 'No tiene suficiente saldo a favor (tiene %)', coalesce(credit, 0) / 100.0; end if;
  end if;
  insert into public.folio_counters (company_id, last) values (p_company, 1)
    on conflict (company_id) do update set last = folio_counters.last + 1 returning last into fol;
  insert into public.sales (company_id, folio, session_id, student_id, customer_name, total_cents, note, seller_name)
    values (p_company, fol, sess, p_student, nullif(trim(p_customer), ''), total, nullif(trim(p_note), ''), me) returning id into sale;
  insert into public.sale_lines (sale_id, kind, student_id, subscription_id, month, product_id, year, qty, description, base_cents, discount_cents, surcharge_cents, amount_cents, detail, event_id)
    select sale, x->>'kind', nullif(x->>'student_id','')::uuid, nullif(x->>'subscription_id','')::uuid, nullif(x->>'month','')::date, nullif(x->>'product_id','')::uuid,
           nullif(x->>'year','')::int, coalesce(nullif(x->>'qty','')::numeric, 1), x->>'description',
           coalesce((x->>'base_cents')::bigint, (x->>'amount_cents')::bigint - coalesce((x->>'surcharge_cents')::bigint, 0) + coalesce((x->>'discount_cents')::bigint, 0)),
           coalesce((x->>'discount_cents')::bigint, 0), coalesce((x->>'surcharge_cents')::bigint, 0), (x->>'amount_cents')::bigint, coalesce(x->'detail', '{}'::jsonb),
           nullif(x->>'event_id','')::uuid
    from jsonb_array_elements(p_lines) x;
  insert into public.sale_payments (sale_id, payment_method_id, amount_cents, reference, session_id, author_name)
    select sale, (x->>'payment_method_id')::uuid, (x->>'amount_cents')::bigint, nullif(x->>'reference', ''), sess, me
    from jsonb_array_elements(coalesce(p_payments, '[]')) x where (x->>'amount_cents')::bigint > 0;
  return sale;
end $$;

