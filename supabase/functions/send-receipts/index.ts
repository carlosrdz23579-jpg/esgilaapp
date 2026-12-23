// send-receipts — manda por correo los recibos de pago a los papás, desde Gmail.
//   POST { sale_id, only_new: true } → al cobrar o abonar: los pagos de esa venta que no se hayan mandado (si no está como pendiente de recibo)
//   POST { session_id }            → al cerrar caja: lo que falte de esa caja (sin las ventas marcadas como pendiente de recibo)
//   POST { sale_id, to? }          → a mano desde el recibo: lo manda aunque esté pendiente de recibo o ya se haya mandado
// Secretos (supabase secrets set …): GMAIL_USER, GMAIL_APP_PASSWORD (contraseña de aplicación de Google, no la normal).
import { createClient } from 'npm:@supabase/supabase-js@2';
import { SMTPClient } from 'https://deno.land/x/denomailer@1.6.0/mod.ts';

const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type' };
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { ...cors, 'Content-Type': 'application/json' } });
const money = (c: number) => (Number(c) / 100).toLocaleString('es-MX', { style: 'currency', currency: 'MXN' });
const esc = (s: unknown) => String(s ?? '').replace(/[&<>"]/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]!));

Deno.serve(async req => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  const GMAIL_USER = Deno.env.get('GMAIL_USER'); const GMAIL_PASS = Deno.env.get('GMAIL_APP_PASSWORD');
  if (!GMAIL_USER || !GMAIL_PASS) return json({ error: 'Falta configurar el correo de recibos (GMAIL_USER y GMAIL_APP_PASSWORD).', configured: false }, 200);
  const url = Deno.env.get('SUPABASE_URL')!;
  // quien llama: con su sesión se revisa que pueda ver esa caja o recibo (RLS)
  const asUser = createClient(url, Deno.env.get('SUPABASE_ANON_KEY')!, { global: { headers: { Authorization: req.headers.get('Authorization') ?? '' } } });
  const admin = createClient(url, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
  const { data: u } = await asUser.auth.getUser(); if (!u?.user) return json({ error: 'Sin sesión' }, 401);
  const body = await req.json().catch(() => ({})) as { session_id?: string; sale_id?: string; to?: string; only_new?: boolean };
  const manual = !!body.sale_id && !body.only_new;   // a mano: fuerza el envío

  // pagos a mandar
  let payQ;
  if (body.session_id) {
    const s = await asUser.from('cash_sessions').select('id').eq('id', body.session_id).maybeSingle(); if (!s.data) return json({ error: 'No tienes acceso a esa caja' }, 403);
    payQ = admin.from('sale_payments').select('id,sale_id,amount_cents,reference,receipt_no,paid_at,payment_method_id').eq('session_id', body.session_id);
  } else if (body.sale_id) {
    const s = await asUser.from('sales').select('id').eq('id', body.sale_id).maybeSingle(); if (!s.data) return json({ error: 'No tienes acceso a ese recibo' }, 403);
    payQ = admin.from('sale_payments').select('id,sale_id,amount_cents,reference,receipt_no,paid_at,payment_method_id').eq('sale_id', body.sale_id);
  } else return json({ error: 'Falta session_id o sale_id' }, 400);
  const { data: pays, error } = await payQ; if (error) return json({ error: error.message }, 500);
  if (!pays?.length) return json({ sent: 0, skipped: 0, errors: [] });

  const saleIds = [...new Set(pays.map(p => p.sale_id))];
  const [{ data: sales }, { data: lines }, { data: methods }, { data: done }] = await Promise.all([
    admin.from('sales').select('id,company_id,folio,student_id,customer_name,sold_at,total_cents,seller_name,cancelled_at,receipt_hold').in('id', saleIds),
    admin.from('sale_lines').select('sale_id,description,amount_cents').in('sale_id', saleIds),
    admin.from('payment_methods').select('id,name'),
    manual ? Promise.resolve({ data: [] }) : admin.from('receipt_emails').select('payment_id').in('sale_id', saleIds).eq('status', 'enviado'),
  ]);
  const sent = new Set((done ?? []).map((x: { payment_id: string }) => x.payment_id));
  const stuIds = [...new Set((sales ?? []).map(s => s.student_id).filter(Boolean))];
  const coIds = [...new Set((sales ?? []).map(s => s.company_id))];
  const [{ data: students }, { data: companies }] = await Promise.all([
    stuIds.length ? admin.from('students').select('id,full_name,email,guardian_name').in('id', stuIds) : Promise.resolve({ data: [] }),
    admin.from('companies').select('id,trade_name,email_receipts').in('id', coIds),
  ]);

  // Gmail por omisión; para otro proveedor (Outlook, hosting propio) se ponen SMTP_HOST y SMTP_PORT
  const host = Deno.env.get('SMTP_HOST') || 'smtp.gmail.com'; const port = Number(Deno.env.get('SMTP_PORT') || 465);
  const smtp = new SMTPClient({ connection: { hostname: host, port, tls: port === 465, auth: { username: GMAIL_USER, password: GMAIL_PASS } } });
  let nSent = 0, nSkip = 0; const errors: string[] = []; const log: Record<string, unknown>[] = [];
  // un correo por recibo: junta los pagos de la misma venta
  for (const sale of sales ?? []) {
    if (sale.cancelled_at) continue;
    const co = (companies ?? []).find(c => c.id === sale.company_id);
    if (!manual && co && co.email_receipts === false) continue;
    if (!manual && sale.receipt_hold) continue;   // pendiente de recibo: solo a mano
    const ps = pays.filter(p => p.sale_id === sale.id && (manual || !sent.has(p.id))); if (!ps.length) continue;
    const st = (students ?? []).find((x: { id: string }) => x.id === sale.student_id) as { full_name: string; email: string | null; guardian_name: string | null } | undefined;
    const to = (body.to || st?.email || '').trim();
    if (!to || !to.includes('@')) { nSkip++; for (const p of ps) log.push({ company_id: sale.company_id, sale_id: sale.id, payment_id: p.id, status: 'sin_correo', sent_by: u.user.id }); continue; }
    const allPays = pays.filter(p => p.sale_id === sale.id); const paid = allPays.reduce((n, p) => n + Number(p.amount_cents), 0);
    const rows = (lines ?? []).filter(l => l.sale_id === sale.id).map(l => `<tr><td style="padding:4px 0;border-top:1px solid #eee">${esc(l.description)}</td><td style="padding:4px 0;border-top:1px solid #eee;text-align:right">${money(l.amount_cents)}</td></tr>`).join('');
    const payRows = ps.map(p => `<tr style="color:#555;font-size:13px"><td>${p.receipt_no ? `Recibo de pago N° ${p.receipt_no} · ` : ''}${esc((methods ?? []).find(m => m.id === p.payment_method_id)?.name)}${p.reference ? ` · ${esc(p.reference)}` : ''}</td><td style="text-align:right">${money(p.amount_cents)}</td></tr>`).join('');
    const html = `<div style="font-family:Arial,sans-serif;max-width:480px;margin:auto;color:#222">
      <h2 style="text-align:center;margin:0">${esc(co?.trade_name)}</h2>
      <p style="text-align:center;color:#666;margin:4px 0 16px">Recibo F ${sale.folio} · ${new Date(sale.sold_at).toLocaleString('es-MX', { timeZone: 'America/Mexico_City' })}</p>
      <p>Hola${st?.guardian_name ? ` ${esc(st.guardian_name)}` : ''}, te compartimos el recibo de pago de <b>${esc(st?.full_name ?? sale.customer_name ?? '')}</b>.</p>
      <table style="width:100%;border-collapse:collapse;font-size:14px">${rows}
        <tr style="font-weight:bold"><td style="padding:6px 0;border-top:2px solid #222">Total</td><td style="padding:6px 0;border-top:2px solid #222;text-align:right">${money(sale.total_cents)}</td></tr>${payRows}
        ${paid < Number(sale.total_cents) ? `<tr style="color:#b91c1c;font-weight:bold"><td>Saldo pendiente</td><td style="text-align:right">${money(Number(sale.total_cents) - paid)}</td></tr>` : ''}</table>
      <p style="color:#888;font-size:12px;margin-top:16px">Atendió: ${esc(sale.seller_name)}. Este correo se envía automáticamente; si tienes alguna duda responde a este mensaje o acude a recepción.</p></div>`;
    try {
      await smtp.send({ from: `${co?.trade_name ?? 'ESGILA'} <${GMAIL_USER}>`, to, subject: `Recibo F ${sale.folio} · ${co?.trade_name ?? 'ESGILA'}`, html, content: 'auto' });
      nSent++; for (const p of ps) log.push({ company_id: sale.company_id, sale_id: sale.id, payment_id: p.id, to_email: to, status: 'enviado', sent_by: u.user.id });
      if (sale.receipt_hold) await admin.from('sales').update({ receipt_hold: false }).eq('id', sale.id);   // ya se mandó: deja de estar pendiente
    } catch (e) {
      const m = (e as Error).message; errors.push(`F ${sale.folio}: ${m}`);
      for (const p of ps) log.push({ company_id: sale.company_id, sale_id: sale.id, payment_id: p.id, to_email: to, status: 'error', error: m, sent_by: u.user.id });
    }
  }
  await smtp.close().catch(() => {});
  if (log.length) await admin.from('receipt_emails').insert(log);
  return json({ sent: nSent, skipped: nSkip, errors });
});
