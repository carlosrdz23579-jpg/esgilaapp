-- =====================================================================
-- 0058  Avisos de pago por WhatsApp: registro de a quién se le avisó y mensajes editables por sucursal.
--   payment_reminders   alumna · tipo (adeudo / pronto_pago) · mes · monto avisado · quién y cuándo
--   billing_rules.reminder_templates  { adeudo, pronto_pago } con {tutor} {alumnas} {detalle} {total} {sucursal} …
-- =====================================================================
create table if not exists public.payment_reminders (
  id           uuid primary key default gen_random_uuid(),
  company_id   uuid not null,
  student_id   uuid not null,
  kind         text not null check (kind in ('adeudo', 'pronto_pago')),
  month        date not null,                 -- mes del aviso (para no repetir)
  amount_cents bigint,
  author_name  text,
  created_by   uuid references public.app_users(id) default auth.uid(),
  created_at   timestamptz not null default now(),
  foreign key (student_id, company_id) references public.students(id, company_id)
);
create index if not exists pr_month on public.payment_reminders (company_id, month, kind);
create or replace function app.guard_payment_reminder() returns trigger
language plpgsql security definer set search_path = public, app as $$
begin
  if not app.is_backoffice() then new.created_by := auth.uid(); end if;
  new.author_name := app.author_name(new.created_by); return new;
end $$;
drop trigger if exists trg_pr on public.payment_reminders;
create trigger trg_pr before insert on public.payment_reminders for each row execute function app.guard_payment_reminder();
alter table public.payment_reminders enable row level security;
drop policy if exists pr_sel on public.payment_reminders; create policy pr_sel on public.payment_reminders for select using (app.can_cash(company_id) or app.can_billing(company_id));
drop policy if exists pr_ins on public.payment_reminders; create policy pr_ins on public.payment_reminders for insert with check (app.can_cash(company_id) or app.can_billing(company_id));
grant select, insert on public.payment_reminders to authenticated;

alter table public.billing_rules add column if not exists reminder_templates jsonb;
notify pgrst, 'reload schema';
