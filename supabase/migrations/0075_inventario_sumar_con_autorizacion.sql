-- =====================================================================
-- 0075  Todo lo que SUMA piezas al inventario (entradas, ajustes y conteos hacia arriba)
--       queda pendiente de autorizar si lo registra alguien sin permiso Gastos → Autorizar.
--       Aplica igual a cualquier empresa (ESGILA, tiendita…). Ventas, cancelaciones, mermas
--       y ajustes hacia abajo siguen como antes.
-- =====================================================================
create or replace function app.purchase_status() returns trigger language plpgsql security definer set search_path = public, app as $$
begin
  if app.is_backoffice() or app.is_director() or app.has_perm('expenses','authorize',new.company_id) then new.status := 'aprobado';
  elsif tg_table_name = 'stock_moves' and not (to_jsonb(new)->>'kind' in ('entrada', 'ajuste', 'conteo') and coalesce((to_jsonb(new)->>'qty')::int, 0) > 0) then new.status := 'aprobado';
  elsif tg_table_name = 'expenses' and to_jsonb(new)->>'recurring_id' is not null then new.status := 'aprobado';  -- gastos fijos que se crean solos
  else new.status := 'pendiente'; end if;
  new.reviewed_name := null; new.reviewed_at := null;
  return new;
end $$;
notify pgrst, 'reload schema';
