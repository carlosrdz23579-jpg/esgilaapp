-- =====================================================================
-- 0056  Pronto pago de EVO.
--   EVO deja el 5 % de pronto pago de un contrato como "Crédito de venta", así que al importar salía como adeudo.
--   evo_early_discount(company, bps, apply): en las ventas YA importadas, si lo que falta de una mensualidad es ese
--   porcentaje (±$1), lo convierte en descuento (baja el total; nada se borra y queda en el historial).
-- =====================================================================
create or replace function app.no_direct_write() returns trigger
language plpgsql set search_path = public, app as $$
begin
  if tg_op = 'DELETE' then raise exception 'Las ventas y cajas no se borran'; end if;
  if tg_table_name = 'sale_lines' and coalesce(current_setting('app.line_event', true), '') = 'on'
     and (to_jsonb(new) - 'event_id') = (to_jsonb(old) - 'event_id') then
    return new;   -- solo cambia el evento, desde set_lines_event
  end if;
  if tg_table_name = 'sale_lines' and coalesce(current_setting('app.sale_fix', true), '') = 'on'
     and (to_jsonb(new) - array['discount_cents','amount_cents','detail']) = (to_jsonb(old) - array['discount_cents','amount_cents','detail']) then
    return new;   -- descuento de pronto pago de EVO, desde evo_early_discount
  end if;
  if tg_table_name in ('sale_lines', 'sale_payments') then raise exception 'Las ventas no se editan: se cancelan'; end if;
  return new;
end $$;

create or replace function public.evo_early_discount(p_company uuid, p_bps int[] default array[500], p_apply boolean default false)
returns jsonb language plpgsql security definer set search_path = public, app as $$
declare r record; n int := 0; total bigint := 0; ln uuid;
begin
  if not (app.has_perm('cashbox','configure',p_company) or app.has_perm('billing','configure',p_company)) then
    raise exception 'Necesitas permiso de configurar caja o cobranza';
  end if;
  for r in
    select s.id, s.total_cents, b.balance_cents
    from public.sales s join public.sale_balances b on b.sale_id = s.id
    where s.company_id = p_company and s.evo_sale_id is not null and s.cancelled_at is null
      and b.balance_cents > 0 and b.balance_cents < s.total_cents
      and not exists (select 1 from public.sale_lines l where l.sale_id = s.id and l.kind <> 'mensualidad')
      and exists (select 1 from unnest(p_bps) bp where abs(b.balance_cents - round(s.total_cents * bp / 10000.0)) <= 100)
  loop
    n := n + 1; total := total + r.balance_cents;
    if p_apply then
      select id into ln from public.sale_lines where sale_id = r.id order by month nulls last, id limit 1;
      perform set_config('app.sale_fix', 'on', true);
      update public.sale_lines set discount_cents = discount_cents + r.balance_cents, amount_cents = amount_cents - r.balance_cents,
        detail = coalesce(detail, '{}'::jsonb) || '{"pronto_pago_evo": true}'::jsonb
      where id = ln;
      perform set_config('app.sale_fix', '', true);
      update public.sales set total_cents = total_cents - r.balance_cents where id = r.id;
    end if;
  end loop;
  return jsonb_build_object('sales', n, 'cents', total, 'applied', p_apply);
end $$;
grant execute on function public.evo_early_discount(uuid, int[], boolean) to authenticated;
notify pgrst, 'reload schema';
