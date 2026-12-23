-- =====================================================================
-- 0074  Recibos por correo
--   Al cerrar la caja (o con el botón "Enviar por correo" de un recibo) la función
--   send-receipts manda a los papás el recibo de cada pago, desde la cuenta de Gmail
--   configurada (secretos GMAIL_USER y GMAIL_APP_PASSWORD de la función).
--   Aquí queda la bitácora: a quién se mandó, cuándo y si falló, para no mandar dos veces.
-- =====================================================================
alter table public.companies add column if not exists email_receipts boolean not null default true;

create table if not exists public.receipt_emails (
  id          uuid primary key default gen_random_uuid(),
  company_id  uuid not null references public.companies(id),
  sale_id     uuid not null references public.sales(id),
  payment_id  uuid references public.sale_payments(id),
  to_email    text,
  status      text not null check (status in ('enviado', 'error', 'sin_correo')),
  error       text,
  sent_by     uuid references public.app_users(id),
  created_at  timestamptz not null default now()
);
create index if not exists re_sale on public.receipt_emails (sale_id);
create index if not exists re_payment on public.receipt_emails (payment_id) where status = 'enviado';
alter table public.receipt_emails enable row level security;
drop policy if exists re_sel on public.receipt_emails; create policy re_sel on public.receipt_emails for select using (app.can_cash(company_id));
grant select on public.receipt_emails to authenticated;   -- solo la función (service role) escribe
notify pgrst, 'reload schema';
