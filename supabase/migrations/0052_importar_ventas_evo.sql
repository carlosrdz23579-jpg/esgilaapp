-- =====================================================================
-- 0052  Importar el historial de caja de EVO.
--  · sales.evo_sale_id: la venta de EVO (no se duplica al volver a importar).
--  · sale_payments.evo_ref: cada cobro de EVO (al reimportar un rango más grande solo se agregan los nuevos).
--  · evo_concepts: a qué plan / producto / evento corresponde cada concepto de EVO (se recuerda por sucursal).
--  · import_evo_sales(company, rows): crea las cuentas que falten (con su código de EVO), las ventas y sus cobros.
--    Los cobros importados no entran a ninguna caja abierta: cuentan en el flujo del día en que se hicieron.
-- =====================================================================
alter table public.sales add column if not exists evo_sale_id text;
create unique index if not exists sales_evo on public.sales (company_id, evo_sale_id) where evo_sale_id is not null;
alter table public.sale_payments add column if not exists evo_ref text;
create unique index if not exists sp_evo on public.sale_payments (sale_id, evo_ref) where evo_ref is not null;
insert into public.payment_methods (name, kind, sort) values ('Tarjeta de débito', 'tarjeta', 4) on conflict (name) do nothing;

create table if not exists public.evo_concepts (
  id          uuid primary key default gen_random_uuid(),
  company_id  uuid not null references public.companies(id),
  description text not null,
  target      text not null check (target in ('plan', 'producto', 'anualidad', 'evento', 'otro')),
  plan_id     uuid references public.plans(id),
  product_id  uuid references public.products(id),
  event_id    uuid references public.events(id),
  updated_at  timestamptz not null default now(),
  unique (company_id, description)
);
alter table public.evo_concepts enable row level security;
drop policy if exists evc_sel on public.evo_concepts; create policy evc_sel on public.evo_concepts for select using (app.can_cash(company_id));
drop policy if exists evc_all on public.evo_concepts; create policy evc_all on public.evo_concepts for all
  using (app.has_perm('cashbox','configure',company_id) or app.has_perm('billing','configure',company_id))
  with check (app.has_perm('cashbox','configure',company_id) or app.has_perm('billing','configure',company_id));
grant select, insert, update on public.evo_concepts to authenticated;
-- 'intramural': cada venta se liga al intramural siguiente a su fecha (el concepto de EVO es general)
alter table public.evo_concepts add column if not exists event_auto text;

-- p_rows: [{ evo_sale_id, client_id, client_name, sold_at (timestamptz), seller, description, kind ('contrato'|'servicio'),
--            month (yyyy-mm-01), total_cents, event_id (opcional, por venta), payments: [{ ref, paid_at, method, amount_cents, installment }] }]
create or replace function public.import_evo_sales(p_company uuid, p_rows jsonb)
returns jsonb language plpgsql security definer set search_path = public, app as $$
declare r jsonb; p jsonb; st uuid; sale uuid; fol int; c public.evo_concepts; sub uuid; pm uuid; lkind text; mon date; nm int; k int; tot bigint; part bigint; early bigint;
        n_sales int := 0; n_new_students int := 0; n_pays int := 0; n_skip int := 0; warns text[] := '{}'; ex public.sales; me text := app.author_name(auth.uid());
begin
  if not (app.has_perm('cashbox','configure',p_company) or app.has_perm('billing','configure',p_company)) then
    raise exception 'Necesitas permiso de configurar caja o cobranza';
  end if;
  for r in select * from jsonb_array_elements(p_rows) loop
    -- 1) la cuenta: por código de EVO en esta sucursal; si no existe se crea (aunque no tenga plan)
    st := null;
    if coalesce(r->>'client_id', '') <> '' then
      select id into st from public.students where company_id = p_company and evo_id = r->>'client_id';
      if st is null then
        insert into public.students (company_id, evo_id, full_name, enrolled_on, source, kind)
        values (p_company, r->>'client_id', initcap(lower(trim(r->>'client_name'))), (r->>'sold_at')::timestamptz::date, 'EVO', 'alumna')
        returning id into st;
        n_new_students := n_new_students + 1;
      end if;
    end if;
    -- 2) la venta (una sola vez por venta de EVO)
    select * into ex from public.sales where company_id = p_company and evo_sale_id = r->>'evo_sale_id';
    if ex.id is null then
      select * into c from public.evo_concepts where company_id = p_company and description = r->>'description';
      mon := nullif(r->>'month', '')::date;
      lkind := case when r->>'kind' = 'contrato' or c.target = 'plan' then 'mensualidad'
                   when c.target = 'producto' then 'producto' when c.target = 'anualidad' then 'anualidad' else 'otro' end;
      insert into public.folio_counters (company_id, last) values (p_company, 1)
        on conflict (company_id) do update set last = folio_counters.last + 1 returning last into fol;
      insert into public.sales (company_id, folio, student_id, customer_name, sold_at, sold_on, total_cents, note, seller_name, evo_sale_id)
      values (p_company, fol, st, case when st is null then r->>'client_name' end, (r->>'sold_at')::timestamptz,
              ((r->>'sold_at')::timestamptz at time zone 'America/Mexico_City')::date, (r->>'total_cents')::bigint,
              'Importada de EVO · venta ' || (r->>'evo_sale_id'), coalesce(nullif(trim(r->>'seller'), ''), me), r->>'evo_sale_id')
      returning id into sale;
      -- Mensualidades: un renglón por mes (pago adelantado de varios meses), el total repartido parejo.
      if lkind = 'mensualidad' and jsonb_array_length(coalesce(r->'months', '[]'::jsonb)) > 0 then
        nm := jsonb_array_length(r->'months'); tot := (r->>'total_cents')::bigint;
        for k in 0 .. nm - 1 loop
          mon := (r->'months'->>k)::date;
          part := tot / nm + case when k = 0 then tot % nm else 0 end;
          sub := null;
          if st is not null then
            select s.id into sub from public.subscriptions s
             where s.student_id = st and s.cancelled_at is null and s.start_month <= mon and (s.end_month is null or s.end_month >= mon)
             order by (s.plan_id = c.plan_id) desc nulls last limit 1;
          end if;
          -- el pronto pago que EVO dejó como "crédito de venta" se registra como descuento (en el primer mes)
          early := case when k = 0 then coalesce((r->>'early_discount_cents')::bigint, 0) else 0 end;
          insert into public.sale_lines (sale_id, kind, student_id, subscription_id, month, description, base_cents, discount_cents, amount_cents, detail)
          values (sale, 'mensualidad', st, sub, mon, r->>'description' || case when nm > 1 then format(' (%s de %s)', k + 1, nm) else '' end, part + early, early, part,
                  jsonb_strip_nulls(jsonb_build_object('evo', true, 'plan_id', c.plan_id, 'con_descuento', case when (r->>'discount')::boolean then true end,
                                                       'pronto_pago_evo', case when early > 0 then true end)));
        end loop;
      else
        insert into public.sale_lines (sale_id, kind, student_id, month, product_id, year, qty, description, base_cents, amount_cents, detail, event_id)
        values (sale, lkind, st, case when lkind = 'mensualidad' then mon end, case when lkind = 'producto' then c.product_id end,
                case when lkind = 'anualidad' then extract(year from coalesce(mon, (r->>'sold_at')::timestamptz::date))::int end,
                greatest(coalesce((r->>'qty')::numeric, 1), 1), r->>'description', (r->>'total_cents')::bigint, (r->>'total_cents')::bigint,
                jsonb_strip_nulls(jsonb_build_object('evo', true, 'plan_id', c.plan_id, 'con_descuento', case when (r->>'discount')::boolean then true end)),
                coalesce(nullif(r->>'event_id', '')::uuid, c.event_id));   -- evento, o producto que es parte de un evento (boletos, vestuario); por venta si el concepto es general
      end if;
      n_sales := n_sales + 1;
    else
      sale := ex.id;
      if ex.total_cents <> (r->>'total_cents')::bigint then
        warns := warns || format('Venta EVO %s: el total cambió (%s → %s); se dejó el original.', r->>'evo_sale_id', ex.total_cents, r->>'total_cents');
      end if;
    end if;
    -- 3) los cobros que falten
    for p in select * from jsonb_array_elements(coalesce(r->'payments', '[]'::jsonb)) loop
      if exists (select 1 from public.sale_payments where sale_id = sale and evo_ref = p->>'ref') then n_skip := n_skip + 1; continue; end if;
      if (select coalesce(sum(amount_cents), 0) from public.sale_payments where sale_id = sale) + (p->>'amount_cents')::bigint
         > (select total_cents from public.sales where id = sale) then
        warns := warns || format('Venta EVO %s: un cobro de %s excede el total; no se registró.', r->>'evo_sale_id', p->>'amount_cents'); continue;
      end if;
      select id into pm from public.payment_methods where lower(name) = lower(p->>'method');
      if pm is null then
        select id into pm from public.payment_methods pmx where pmx.kind = case when p->>'method' ilike '%tarjeta%' then 'tarjeta'
          when p->>'method' ilike '%transfer%' then 'transferencia' when p->>'method' ilike '%efectivo%' then 'efectivo' else 'otro' end order by sort limit 1;
      end if;
      insert into public.sale_payments (sale_id, payment_method_id, amount_cents, paid_at, paid_on, author_name, is_installment, evo_ref, reference)
      values (sale, pm, (p->>'amount_cents')::bigint, (p->>'paid_at')::timestamptz,
              ((p->>'paid_at')::timestamptz at time zone 'America/Mexico_City')::date, coalesce(nullif(trim(r->>'seller'), ''), me),
              coalesce((p->>'installment')::boolean, false), p->>'ref', 'EVO');
      n_pays := n_pays + 1;
    end loop;
  end loop;
  return jsonb_build_object('sales', n_sales, 'new_students', n_new_students, 'payments', n_pays, 'skipped', n_skip, 'warnings', to_jsonb(warns));
end $$;
grant execute on function public.import_evo_sales(uuid, jsonb) to authenticated;
notify pgrst, 'reload schema';
