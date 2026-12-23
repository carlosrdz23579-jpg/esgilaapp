-- =====================================================================
-- 0068 · Un producto o servicio puede ser de VARIOS eventos
--  (ej. el leotardo de intramurales y chequeos sirve para las 3 competencias del año: un solo producto, 3 eventos).
--  · product_events: qué eventos tiene cada producto (se edita en el catálogo cuando quieras).
--  · Al venderlo, si en Caja no se eligió evento a mano, se liga solo al evento más próximo:
--    el siguiente que viene (fecha de hoy en adelante); si ya pasaron todos, el más reciente.
--  · Reemplaza el evento único de 0067 (lo que se haya puesto ahí se pasa a la lista).
-- =====================================================================
create table if not exists public.product_events (
  product_id uuid not null references public.products(id),
  event_id   uuid not null references public.events(id),
  created_at timestamptz not null default now(),
  primary key (product_id, event_id)
);
alter table public.products add column if not exists event_id uuid references public.events(id);
insert into public.product_events (product_id, event_id) select id, event_id from public.products where event_id is not null on conflict do nothing;

alter table public.product_events enable row level security;
drop policy if exists pe_sel on public.product_events; create policy pe_sel on public.product_events for select
  using (exists (select 1 from public.products p where p.id = product_events.product_id and (app.can_billing(p.company_id) or app.has_perm('cashbox','edit',p.company_id))));
drop policy if exists pe_ins on public.product_events; create policy pe_ins on public.product_events for insert
  with check (exists (select 1 from public.products p join public.events e on e.id = product_events.event_id and e.company_id = p.company_id
                      where p.id = product_id and app.has_perm('billing','configure',p.company_id)));
drop policy if exists pe_del on public.product_events; create policy pe_del on public.product_events for delete
  using (exists (select 1 from public.products p where p.id = product_events.product_id and app.has_perm('billing','configure',p.company_id)));
grant select, insert, delete on public.product_events to authenticated;
drop trigger if exists aud_product_events on public.product_events;
create trigger aud_product_events after insert or delete on public.product_events for each row execute function app.audit();

-- Evento más próximo de un producto para una fecha
create or replace function app.nearest_product_event(p_product uuid, p_on date) returns uuid
language sql stable security definer set search_path = public, app as $$
  select e.id from public.product_events pe join public.events e on e.id = pe.event_id
  where pe.product_id = p_product and not e.is_closed
  order by (coalesce(e.end_date, e.date, p_on) < p_on), -- primero los que vienen
           case when coalesce(e.end_date, e.date, p_on) >= p_on then e.date end asc nulls last,
           e.date desc nulls last
  limit 1;
$$;

create or replace function app.line_event_from_product() returns trigger language plpgsql security definer set search_path = public, app as $$
begin
  if new.event_id is null and new.product_id is not null then
    new.event_id := app.nearest_product_event(new.product_id, coalesce((select sold_on from public.sales where id = new.sale_id), app.today_mx()));
  end if;
  return new;
end $$;
drop trigger if exists trg_line_event_from_product on public.sale_lines;
create trigger trg_line_event_from_product before insert on public.sale_lines for each row execute function app.line_event_from_product();

-- Ligar ventas anteriores del producto (sin evento) al evento más próximo a la fecha de cada venta
create or replace function public.link_product_sales(p_product uuid) returns int
language plpgsql security definer set search_path = public, app as $$
declare p public.products; n int;
begin
  select * into p from public.products where id = p_product;
  if p.id is null then return 0; end if;
  if not (app.has_perm('billing','configure',p.company_id) or app.has_perm('expenses','edit',p.company_id)) then raise exception 'Sin permiso'; end if;
  perform set_config('app.line_event', 'on', true);
  update public.sale_lines l set event_id = app.nearest_product_event(p.id, s.sold_on) from public.sales s
    where s.id = l.sale_id and s.company_id = p.company_id and s.cancelled_at is null and l.product_id = p.id and l.event_id is null
      and app.nearest_product_event(p.id, s.sold_on) is not null;
  get diagnostics n = row_count;
  perform set_config('app.line_event', '', true);
  return n;
end $$;
grant execute on function public.link_product_sales(uuid) to authenticated;
notify pgrst, 'reload schema';
