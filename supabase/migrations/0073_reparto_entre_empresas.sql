-- =====================================================================
-- 0073 · Reparto entre empresas
--  1) Gastos compartidos: un gasto se registra en la empresa que lo pagó (con su fecha) y se puede repartir:
--       split_mode = 'alumnas'    → entre las empresas elegidas, según cuántas alumnas activas tuvo cada una ese mes
--       split_mode = 'porcentaje' → con porcentajes fijos ({"<empresa>": 60, "<empresa>": 40})
--     expense_shares() devuelve lo que le toca a cada empresa (lo usan el resumen del mes y la junta).
--  2) Reparto de utilidad por producto: product_splits (porcentaje por empresa) y profit_applications
--     (el ✓ de "ya se aplicó en el reparto" por producto y mes, con quién y cuándo).
-- =====================================================================
alter table public.expenses add column if not exists split_mode text not null default 'ninguno' check (split_mode in ('ninguno', 'alumnas', 'porcentaje'));
alter table public.expenses add column if not exists split jsonb not null default '{}';

-- Alumnas activas al cierre de un mes, por empresa
create or replace function app.active_students_at(p_company uuid, p_day date) returns int
language sql stable security definer set search_path = public, app as $$
  select count(*)::int from public.students s
  where s.company_id = p_company and s.kind = 'alumna'
    and coalesce(s.became_student_on, s.enrolled_on, s.created_at::date) <= p_day
    and (s.withdrawn_on is null or s.withdrawn_on > p_day);
$$;

-- Lo que le toca a cada empresa pedida de los gastos del rango (incluye la parte de gastos compartidos pagados por otra empresa)
create or replace function public.expense_shares(p_companies uuid[], p_from date, p_to date)
returns table (expense_id uuid, company_id uuid, origin_company uuid, month date, category_name text, kind text, event_id uuid, product_id uuid, amount_cents bigint, shared boolean)
language plpgsql stable security definer set search_path = public, app as $$
declare c uuid;
begin
  foreach c in array p_companies loop
    if not (app.can_expenses(c) or app.has_perm('reports_financial','view',c) or app.is_director()) then raise exception 'Sin permiso para ver los gastos de una de las empresas'; end if;
  end loop;
  return query
  with ex as (
    select e.*, ec.name as cat_name, ec.kind as cat_kind from public.expenses e join public.expense_categories ec on ec.id = e.category_id
    where e.cancelled_at is null and e.status = 'aprobado' and e.month between date_trunc('month', p_from)::date and date_trunc('month', p_to)::date
  ),
  parts as (
    -- sin reparto: todo a su empresa
    select ex.id, ex.company_id as cid, 1::numeric as frac, ex.company_id as origin, ex.month, ex.cat_name, ex.cat_kind, ex.event_id, ex.product_id, ex.amount_cents, ex.split_mode from ex where ex.split_mode = 'ninguno'
    union all
    -- porcentaje fijo
    select ex.id, (kv.key)::uuid, (kv.value::text)::numeric / 100, ex.company_id, ex.month, ex.cat_name, ex.cat_kind, ex.event_id, ex.product_id, ex.amount_cents, ex.split_mode from ex, jsonb_each(ex.split) kv where ex.split_mode = 'porcentaje'
    union all
    -- por alumnas activas al cierre del mes del gasto
    select ex.id, (cc)::uuid,
      case when tot.n > 0 then app.active_students_at((cc)::uuid, (ex.month + interval '1 month - 1 day')::date)::numeric / tot.n else 1::numeric / jsonb_array_length(ex.split -> 'companies') end,
      ex.company_id, ex.month, ex.cat_name, ex.cat_kind, ex.event_id, ex.product_id, ex.amount_cents, ex.split_mode
    from ex, jsonb_array_elements_text(ex.split -> 'companies') cc,
      lateral (select sum(app.active_students_at((x)::uuid, (ex.month + interval '1 month - 1 day')::date))::numeric as n from jsonb_array_elements_text(ex.split -> 'companies') x) tot
    where ex.split_mode = 'alumnas'
  )
  select p.id, p.cid, p.origin, p.month, p.cat_name, p.cat_kind, p.event_id, p.product_id, round(p.amount_cents * p.frac)::bigint, p.split_mode <> 'ninguno'
  from parts p where p.cid = any(p_companies);
end $$;
grant execute on function public.expense_shares(uuid[], date, date) to authenticated;

-- ---------------- Reparto de utilidad por producto ----------------
create table if not exists public.product_splits (
  product_id uuid not null references public.products(id),
  company_id uuid not null references public.companies(id),
  pct        numeric(5,2) not null check (pct > 0 and pct <= 100),
  primary key (product_id, company_id)
);
create table if not exists public.profit_applications (
  id           uuid primary key default gen_random_uuid(),
  product_id   uuid not null references public.products(id),
  month        date not null check (extract(day from month) = 1),
  profit_cents bigint not null,
  detail       jsonb not null default '{}',     -- cuánto le tocó a cada empresa
  note         text,
  applied_name text,
  created_by   uuid references public.app_users(id) default auth.uid(),
  created_at   timestamptz not null default now(),
  cancelled_at timestamptz,
  cancel_reason text
);
create unique index if not exists pa_live on public.profit_applications (product_id, month) where cancelled_at is null;
alter table public.product_splits enable row level security;
alter table public.profit_applications enable row level security;
drop policy if exists ps_sel on public.product_splits; create policy ps_sel on public.product_splits for select
  using (exists (select 1 from public.products p where p.id = product_splits.product_id and (app.can_expenses(p.company_id) or app.can_billing(p.company_id))));
drop policy if exists ps_ins on public.product_splits; create policy ps_ins on public.product_splits for insert
  with check (exists (select 1 from public.products p where p.id = product_splits.product_id and app.has_perm('expenses','configure',p.company_id)));
drop policy if exists ps_del on public.product_splits; create policy ps_del on public.product_splits for delete
  using (exists (select 1 from public.products p where p.id = product_splits.product_id and app.has_perm('expenses','configure',p.company_id)));
grant select, insert, delete on public.product_splits to authenticated;
drop trigger if exists aud_product_splits on public.product_splits;
create trigger aud_product_splits after insert or delete on public.product_splits for each row execute function app.audit();
drop policy if exists pa_sel on public.profit_applications; create policy pa_sel on public.profit_applications for select
  using (exists (select 1 from public.products p where p.id = profit_applications.product_id and app.can_expenses(p.company_id)));
drop policy if exists pa_ins on public.profit_applications; create policy pa_ins on public.profit_applications for insert
  with check (exists (select 1 from public.products p where p.id = profit_applications.product_id and (app.has_perm('expenses','authorize',p.company_id) or app.has_perm('expenses','configure',p.company_id))));
drop policy if exists pa_upd on public.profit_applications; create policy pa_upd on public.profit_applications for update
  using (exists (select 1 from public.products p where p.id = profit_applications.product_id and (app.has_perm('expenses','authorize',p.company_id) or app.has_perm('expenses','configure',p.company_id)))) with check (true);
grant select, insert on public.profit_applications to authenticated;
grant update (cancelled_at, cancel_reason) on public.profit_applications to authenticated;
create or replace function app.guard_profit_application() returns trigger language plpgsql security definer set search_path = public, app as $$
begin
  if tg_op = 'INSERT' then new.applied_name := app.my_name(); new.cancelled_at := null; return new; end if;
  if old.cancelled_at is not null then raise exception 'Ya está desmarcado'; end if;
  if new.cancelled_at is not null and coalesce(trim(new.cancel_reason), '') = '' then raise exception 'Escribe por qué se desmarca'; end if;
  return new;
end $$;
drop trigger if exists trg_guard_pa on public.profit_applications;
create trigger trg_guard_pa before insert or update on public.profit_applications for each row execute function app.guard_profit_application();
drop trigger if exists aud_profit_applications on public.profit_applications;
create trigger aud_profit_applications after insert or update on public.profit_applications for each row execute function app.audit();
notify pgrst, 'reload schema';
