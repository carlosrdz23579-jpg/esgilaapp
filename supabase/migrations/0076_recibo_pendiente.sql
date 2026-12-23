-- =====================================================================
-- 0076  Recibos por correo: se mandan al momento de cobrar y, lo que no se haya mandado, al cerrar caja.
--       Si al cobrar se quita la casilla "Enviar recibo por correo", la venta queda como
--       PENDIENTE DE RECIBO: no se manda sola; se manda a mano desde el recibo cuando se quiera.
-- =====================================================================
alter table public.sales add column if not exists receipt_hold boolean not null default false;
create index if not exists sales_receipt_hold on public.sales (company_id) where receipt_hold and cancelled_at is null;

create or replace function public.set_receipt_hold(p_sale uuid, p_hold boolean) returns void
language plpgsql security definer set search_path = public, app as $$
declare co uuid;
begin
  select company_id into co from public.sales where id = p_sale;
  if co is null then raise exception 'Ese recibo no existe'; end if;
  if not app.can_cash(co) then raise exception 'Sin permiso de caja'; end if;
  update public.sales set receipt_hold = p_hold where id = p_sale;
end $$;
grant execute on function public.set_receipt_hold(uuid, boolean) to authenticated;
notify pgrst, 'reload schema';
