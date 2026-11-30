-- =====================================================================
-- 0057  Suspender un plan por mes, mes parcial y adeudos importados que no lo eran.
--  · subscription_pauses: ese mes el plan no se cobra (ausencia). No se borra: se quita (cancelled_at).
--  · billing_rules.partial_tiers: recargo del mes parcial según cuántas clases se cobran.
--  · evo_convert_discount: convierte en descuento lo que falta de ventas importadas elegidas
--    (pronto pago o mes parcial que en EVO quedó como "crédito de venta").
-- =====================================================================
alter table public.billing_rules add column if not exists partial_tiers jsonb not null
  default '[{"upTo":2,"bps":2000},{"upTo":4,"bps":1500},{"upTo":6,"bps":1000}]';

create table if not exists public.subscription_pauses (
  id              uuid primary key default gen_random_uuid(),
  subscription_id uuid not null references public.subscriptions(id),
  month           date not null check (extract(day from month) = 1),
  reason          text not null check (length(trim(reason)) >= 3),
  author_name     text,
  created_by      uuid references public.app_users(id) default auth.uid(),
  created_at      timestamptz not null default now(),
  cancelled_at    timestamptz,
  cancelled_name  text
);
create unique index if not exists sp_month on public.subscription_pauses (subscription_id, month) where cancelled_at is null;

create or replace function app.guard_pause() returns trigger
language plpgsql security definer set search_path = public, app as $$
begin
  if tg_op = 'DELETE' then raise exception 'Una suspensión no se borra: se quita'; end if;
  if tg_op = 'INSERT' then
    new.created_by := auth.uid(); new.author_name := app.author_name(auth.uid()); new.cancelled_at := null;
    if exists (select 1 from public.paid_months pm where pm.subscription_id = new.subscription_id and pm.month = new.month) then
      raise exception 'Ese mes ya está pagado: cancela la venta o deja el saldo a favor';
    end if;
    return new;
  end if;
  if (new.subscription_id, new.month, new.reason, new.created_by, new.created_at) is distinct from (old.subscription_id, old.month, old.reason, old.created_by, old.created_at)
     or old.cancelled_at is not null or new.cancelled_at is null then
    raise exception 'Solo se puede quitar la suspensión';
  end if;
  new.cancelled_name := app.author_name(auth.uid());
  return new;
end $$;
drop trigger if exists trg_guard_pause on public.subscription_pauses;
create trigger trg_guard_pause before insert or update or delete on public.subscription_pauses for each row execute function app.guard_pause();
drop trigger if exists aud_pauses on public.subscription_pauses;
create trigger aud_pauses after insert or update on public.subscription_pauses for each row execute function app.audit();

alter table public.subscription_pauses enable row level security;
drop policy if exists spz_sel on public.subscription_pauses; create policy spz_sel on public.subscription_pauses for select using (app.can_billing(app.sub_company(subscription_id)) or app.can_see_students(app.sub_company(subscription_id)));
drop policy if exists spz_ins on public.subscription_pauses; create policy spz_ins on public.subscription_pauses for insert with check (app.has_perm('billing','edit',app.sub_company(subscription_id)));
drop policy if exists spz_upd on public.subscription_pauses; create policy spz_upd on public.subscription_pauses for update using (app.has_perm('billing','edit',app.sub_company(subscription_id)));
grant select, insert, update on public.subscription_pauses to authenticated;

create or replace function public.evo_convert_discount(p_company uuid, p_sales uuid[], p_reason text)
returns jsonb language plpgsql security definer set search_path = public, app as $$
declare r record; n int := 0; total bigint := 0; ln uuid;
begin
  if not (app.has_perm('cashbox','configure',p_company) or app.has_perm('billing','configure',p_company)) then
    raise exception 'Necesitas permiso de configurar caja o cobranza';
  end if;
  for r in
    select s.id, b.balance_cents from public.sales s join public.sale_balances b on b.sale_id = s.id
    where s.id = any(p_sales) and s.company_id = p_company and s.evo_sale_id is not null and s.cancelled_at is null
      and b.balance_cents > 0 and b.balance_cents < s.total_cents
  loop
    select id into ln from public.sale_lines where sale_id = r.id order by month nulls last, id limit 1;
    perform set_config('app.sale_fix', 'on', true);
    update public.sale_lines set discount_cents = discount_cents + r.balance_cents, amount_cents = amount_cents - r.balance_cents,
      detail = coalesce(detail, '{}'::jsonb) || jsonb_build_object('descuento_evo', p_reason)
    where id = ln and amount_cents >= r.balance_cents;
    perform set_config('app.sale_fix', '', true);
    if found then
      update public.sales set total_cents = total_cents - r.balance_cents where id = r.id;
      n := n + 1; total := total + r.balance_cents;
    end if;
  end loop;
  return jsonb_build_object('sales', n, 'cents', total);
end $$;
grant execute on function public.evo_convert_discount(uuid, uuid[], text) to authenticated;
notify pgrst, 'reload schema';
