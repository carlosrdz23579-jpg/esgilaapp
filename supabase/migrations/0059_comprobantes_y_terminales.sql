-- =====================================================================
-- 0059  Comprobantes de todo pago, recibos numerados y terminales de tarjeta.
--  · proofs: comprobante de un cobro (transferencia del papá, voucher/autorización de tarjeta),
--    de un pago de nómina (foto del recibo firmado o comprobante de transferencia; varios por persona)
--    o del corte de caja (foto del corte firmado). No se borra: se anula con motivo.
--    Las transferencias se verifican por una segunda persona (doble chequeo).
--  · sale_payments.receipt_no: número de recibo de pago (cada cobro o abono tiene el suyo).
--  · card_terminals: terminales por sucursal (BBVA, Santander, Banorte, HSBC, Clip…).
--    Las claves de la API del banco NO se guardan aquí (van como secretos del servidor).
-- =====================================================================
create table if not exists public.card_terminals (
  id          uuid primary key default gen_random_uuid(),
  company_id  uuid not null references public.companies(id),
  provider    text not null check (provider in ('bbva', 'santander', 'banorte', 'hsbc', 'banamex', 'scotiabank', 'clip', 'mercadopago', 'getnet', 'otro')),
  name        text not null,
  affiliation text,                 -- número de afiliación (el que aparece en el estado de cuenta)
  serial      text,
  mode        text not null default 'manual' check (mode in ('manual', 'api')),
  api_status  text,                 -- notas de la conexión con el proveedor
  is_active   boolean not null default true,
  created_at  timestamptz not null default now()
);
alter table public.card_terminals enable row level security;
drop policy if exists ct_sel on public.card_terminals; create policy ct_sel on public.card_terminals for select using (app.can_cash(company_id));
drop policy if exists ct_all on public.card_terminals; create policy ct_all on public.card_terminals for all
  using (app.has_perm('cashbox','configure',company_id)) with check (app.has_perm('cashbox','configure',company_id));
grant select, insert, update on public.card_terminals to authenticated;
drop trigger if exists aud_card_terminals on public.card_terminals;
create trigger aud_card_terminals after insert or update on public.card_terminals for each row execute function app.audit();

create table if not exists public.proofs (
  id            uuid primary key default gen_random_uuid(),
  company_id    uuid not null references public.companies(id),
  target        text not null check (target in ('sale_payment', 'payroll', 'cash_session')),
  target_id     uuid,                -- sale_payments.id / cash_sessions.id
  run_id        uuid references public.payroll_runs(id),
  employee_id   uuid references public.employees(id),
  kind          text not null check (kind in ('transferencia', 'tarjeta', 'recibo_firmado', 'corte', 'otro')),
  path          text,                -- archivo en el bucket "comprobantes"
  terminal_id   uuid references public.card_terminals(id),
  auth_code     text,                -- autorización / folio de la terminal o clave de rastreo
  amount_cents  bigint,
  note          text,
  author_name   text,
  created_by    uuid references public.app_users(id) default auth.uid(),
  created_at    timestamptz not null default now(),
  verified_by   uuid references public.app_users(id),
  verified_name text,
  verified_at   timestamptz,
  voided_at     timestamptz,
  void_reason   text,
  voided_name   text,
  check (path is not null or auth_code is not null),
  check (target <> 'payroll' or (run_id is not null and employee_id is not null)),
  check (target = 'payroll' or target_id is not null)
);
create index if not exists proofs_target on public.proofs (target, target_id);
create index if not exists proofs_run on public.proofs (run_id, employee_id);

create or replace function app.guard_proof() returns trigger
language plpgsql security definer set search_path = public, app as $$
begin
  if tg_op = 'DELETE' then raise exception 'Un comprobante no se borra: se anula con motivo'; end if;
  if tg_op = 'INSERT' then
    new.created_by := auth.uid(); new.author_name := app.author_name(auth.uid());
    new.verified_by := null; new.verified_name := null; new.verified_at := null; new.voided_at := null;
    return new;
  end if;
  if (new.company_id, new.target, new.target_id, new.run_id, new.employee_id, new.kind, new.path, new.terminal_id, new.auth_code, new.amount_cents, new.created_by, new.created_at)
     is distinct from (old.company_id, old.target, old.target_id, old.run_id, old.employee_id, old.kind, old.path, old.terminal_id, old.auth_code, old.amount_cents, old.created_by, old.created_at) then
    raise exception 'Un comprobante no se edita: anúlalo y sube otro';
  end if;
  if new.verified_at is not null and old.verified_at is null then
    if old.created_by = auth.uid() and not app.is_director() then raise exception 'Lo verifica una persona distinta a quien lo subió'; end if;
    new.verified_by := auth.uid(); new.verified_name := app.author_name(auth.uid()); new.verified_at := now();
  elsif new.voided_at is not null and old.voided_at is null then
    if length(trim(coalesce(new.void_reason, ''))) < 3 then raise exception 'Escribe el motivo para anular'; end if;
    new.voided_name := app.author_name(auth.uid()); new.voided_at := now();
  else
    raise exception 'Solo se puede verificar o anular';
  end if;
  return new;
end $$;
drop trigger if exists trg_guard_proof on public.proofs;
create trigger trg_guard_proof before insert or update or delete on public.proofs for each row execute function app.guard_proof();
drop trigger if exists aud_proofs on public.proofs;
create trigger aud_proofs after insert or update on public.proofs for each row execute function app.audit();

create or replace function app.proof_ok(p_company uuid, p_target text) returns boolean
language sql stable security definer set search_path = public, app as $$
  select case when p_target = 'payroll' then app.has_perm('payroll','view',p_company) or app.has_perm('payroll','edit',p_company) or app.has_perm('payroll','authorize',p_company)
              else app.can_cash(p_company) end $$;
alter table public.proofs enable row level security;
drop policy if exists pf_sel on public.proofs; create policy pf_sel on public.proofs for select using (app.proof_ok(company_id, target));
drop policy if exists pf_ins on public.proofs; create policy pf_ins on public.proofs for insert with check (app.proof_ok(company_id, target));
drop policy if exists pf_upd on public.proofs; create policy pf_upd on public.proofs for update using (app.proof_ok(company_id, target));
grant select, insert, update on public.proofs to authenticated;

-- Archivos: comprobantes/<sucursal>/<…>
create or replace function app.proof_path_ok(p_name text) returns boolean
language plpgsql stable security definer set search_path = public, app as $$
declare co uuid;
begin
  begin co := split_part(p_name, '/', 1)::uuid; exception when others then return false; end;
  return app.can_cash(co) or app.has_perm('payroll','view',co) or app.has_perm('payroll','edit',co) or app.has_perm('payroll','authorize',co);
end $$;
grant execute on function app.proof_path_ok(text) to authenticated;
do $$ begin
  if exists (select 1 from information_schema.schemata where schema_name = 'storage') then
    insert into storage.buckets (id, name, public) values ('comprobantes', 'comprobantes', false) on conflict (id) do nothing;
    execute 'drop policy if exists comprobantes_select on storage.objects';
    execute 'create policy comprobantes_select on storage.objects for select to authenticated using (bucket_id = ''comprobantes'' and app.proof_path_ok(name))';
    execute 'drop policy if exists comprobantes_insert on storage.objects';
    execute 'create policy comprobantes_insert on storage.objects for insert to authenticated with check (bucket_id = ''comprobantes'' and app.proof_path_ok(name))';
  end if;
end $$;

-- ---------- Recibo de pago numerado ----------
alter table public.sale_payments add column if not exists receipt_no int;
create table if not exists public.receipt_counters (company_id uuid primary key references public.companies(id), last int not null default 0);
create or replace function app.payment_receipt_no() returns trigger
language plpgsql security definer set search_path = public, app as $$
declare co uuid;
begin
  if new.evo_ref is not null or new.receipt_no is not null then return new; end if;   -- los importados de EVO no llevan recibo nuevo
  select company_id into co from public.sales where id = new.sale_id;
  insert into public.receipt_counters (company_id, last) values (co, 1)
    on conflict (company_id) do update set last = receipt_counters.last + 1 returning last into new.receipt_no;
  return new;
end $$;
drop trigger if exists trg_receipt_no on public.sale_payments;
create trigger trg_receipt_no before insert on public.sale_payments for each row execute function app.payment_receipt_no();

grant execute on all functions in schema app to authenticated;
notify pgrst, 'reload schema';
