-- =====================================================================
-- 0067 · Productos y servicios ligados a un evento
--  · products.event_id: un producto o servicio puede pertenecer a un evento (ej. "Flores chicas" → Intramural 28).
--  · Al venderlo, el renglón de la venta toma ese evento solo (si en Caja no se eligió otro).
--  · link_product_sales(p_product): liga al evento del producto las ventas ya hechas de ese producto que no tenían evento.
-- =====================================================================
alter table public.products add column if not exists event_id uuid references public.events(id);

create or replace function app.line_event_from_product() returns trigger language plpgsql security definer set search_path = public, app as $$
begin
  if new.event_id is null and new.product_id is not null then
    select p.event_id into new.event_id from public.products p join public.events e on e.id = p.event_id where p.id = new.product_id;
  end if;
  return new;
end $$;
drop trigger if exists trg_line_event_from_product on public.sale_lines;
create trigger trg_line_event_from_product before insert on public.sale_lines for each row execute function app.line_event_from_product();

create or replace function public.link_product_sales(p_product uuid) returns int
language plpgsql security definer set search_path = public, app as $$
declare p public.products; n int;
begin
  select * into p from public.products where id = p_product;
  if p.id is null or p.event_id is null then return 0; end if;
  if not (app.has_perm('billing','configure',p.company_id) or app.has_perm('expenses','edit',p.company_id)) then raise exception 'Sin permiso'; end if;
  perform set_config('app.line_event', 'on', true);
  update public.sale_lines l set event_id = p.event_id from public.sales s
    where s.id = l.sale_id and s.company_id = p.company_id and s.cancelled_at is null and l.product_id = p.id and l.event_id is null;
  get diagnostics n = row_count;
  perform set_config('app.line_event', '', true);
  return n;
end $$;
grant execute on function public.link_product_sales(uuid) to authenticated;
notify pgrst, 'reload schema';
