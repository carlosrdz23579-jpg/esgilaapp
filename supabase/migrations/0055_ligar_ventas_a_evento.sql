-- =====================================================================
-- 0055  Ligar (o desligar) ventas ya registradas a un evento, después de cobrarlas o importarlas.
--   Es lo único que se puede cambiar de un renglón de venta; queda en el historial (audit).
-- =====================================================================
create or replace function app.no_direct_write() returns trigger
language plpgsql set search_path = public, app as $$
begin
  if tg_op = 'DELETE' then raise exception 'Las ventas y cajas no se borran'; end if;
  if tg_table_name = 'sale_lines' and coalesce(current_setting('app.line_event', true), '') = 'on'
     and (to_jsonb(new) - 'event_id') = (to_jsonb(old) - 'event_id') then
    return new;   -- solo cambia el evento, desde set_lines_event
  end if;
  if tg_table_name in ('sale_lines', 'sale_payments') then raise exception 'Las ventas no se editan: se cancelan'; end if;
  return new;
end $$;

create or replace function public.set_lines_event(p_lines uuid[], p_event uuid) returns int
language plpgsql security definer set search_path = public, app as $$
declare co uuid; n int;
begin
  select distinct s.company_id into co from public.sale_lines l join public.sales s on s.id = l.sale_id where l.id = any(p_lines) limit 1;
  if co is null then return 0; end if;
  if exists (select 1 from public.sale_lines l join public.sales s on s.id = l.sale_id where l.id = any(p_lines) and s.company_id <> co) then
    raise exception 'Las ventas deben ser de la misma sucursal';
  end if;
  if not (app.has_perm('expenses','edit',co) or app.has_perm('billing','configure',co)) then raise exception 'Sin permiso'; end if;
  if p_event is not null and not exists (select 1 from public.events where id = p_event and company_id = co) then raise exception 'El evento es de otra sucursal'; end if;
  perform set_config('app.line_event', 'on', true);
  update public.sale_lines set event_id = p_event where id = any(p_lines) and event_id is distinct from p_event;
  get diagnostics n = row_count;
  perform set_config('app.line_event', '', true);
  return n;
end $$;
grant execute on function public.set_lines_event(uuid[], uuid) to authenticated;
notify pgrst, 'reload schema';
