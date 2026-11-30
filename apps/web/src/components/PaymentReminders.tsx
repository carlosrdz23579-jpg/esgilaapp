import { useCallback, useEffect, useMemo, useState } from 'react';
import { supabase } from '../lib/supabase';
import { useAuth } from '../lib/auth';
import { formatMXN } from '../lib/money';
import { computeOwed, todayMx, monthName, type OwedItem } from '../lib/owed';
import { StudentCardById } from './Students';

// Avisos de pago por WhatsApp: a quién le falta pagar (adeudo) y el recordatorio de pronto pago del mes siguiente.
// Un mensaje por familia (las hermanas van juntas). Queda registro de a quién ya se le avisó.
const field = 'rounded-xl border border-slate-200 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-brand';
const money = (c: number) => formatMXN(Math.round(c));
type Kind = 'adeudo' | 'pronto_pago';
interface Stu { id: string; full_name: string; nickname: string | null; guardian_name: string | null; guardian_phone: string | null; phone: string | null; family_id: string | null }
interface Bal { sale_id: string; folio: number; student_id: string | null; balance_cents: number }
interface Fam { key: string; students: Stu[]; items: OwedItem[]; normal: Record<string, number>; phone: string; tutor: string }
interface Sent { student_id: string; author_name: string | null; created_at: string }

const DEFAULTS: Record<Kind, string> = {
  adeudo: 'Hola {tutor} 👋, le saludamos de {sucursal}.\nLe recordamos que tiene pendiente:\n{detalle}\nTotal: *{total}*\n\nPuede pagar en recepción o por transferencia. Si ya pagó, por favor ignore este mensaje. ¡Gracias!',
  pronto_pago: 'Hola {tutor} 👋, le saludamos de {sucursal}.\nLe recordamos la mensualidad de *{mes}*:\n{detalle}\n\nPagando *antes del 1 de {mes}* aplica el pronto pago. Del 1 al {dia_limite} es el precio normal y a partir del {dia_recargo} lleva recargo. ¡Gracias!',
};
const VARS = '{tutor} {alumnas} {detalle} {total} {sucursal} {mes} {dia_limite} {dia_recargo}';
const phoneOf = (s: Stu) => { const d = (s.guardian_phone || s.phone || '').replace(/\D/g, ''); return d.length === 10 ? `52${d}` : d.length >= 12 ? d : ''; };
const firstName = (s: Stu) => s.nickname || s.full_name.split(' ')[0];
const nextYm = () => { const t = todayMx(); const d = new Date(Date.UTC(+t.slice(0, 4), +t.slice(5, 7), 1)); return d.toISOString().slice(0, 7); };
const prevDay = (ym: string) => new Date(Date.UTC(+ym.slice(0, 4), +ym.slice(5, 7) - 1, 0)).toISOString().slice(0, 10);

export default function PaymentReminders({ co }: { co: string }) {
  const { can, companies } = useAuth(); const canCfg = can('billing', 'configure') || can('cashbox', 'configure');
  const [kind, setKind] = useState<Kind>('adeudo'); const [ym, setYm] = useState(nextYm());
  const [fams, setFams] = useState<Fam[] | null>(null); const [msg, setMsg] = useState<string | null>(null); const [q, setQ] = useState('');
  const [tpl, setTpl] = useState<Record<Kind, string>>(DEFAULTS); const [edit, setEdit] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);
  const [days, setDays] = useState({ due: 5, sur: 6 }); const [sent, setSent] = useState<Sent[]>([]); const [hideSent, setHideSent] = useState(true);
  const sucursal = companies.find(c => c.id === co)?.trade_name ?? 'ESGILA';
  const month = kind === 'adeudo' ? todayMx().slice(0, 7) : ym;

  useEffect(() => {
    supabase.from('billing_rules').select('due_day,surcharge1_day,reminder_templates').eq('company_id', co).maybeSingle().then(({ data }) => {
      if (data) { setDays({ due: data.due_day ?? 5, sur: data.surcharge1_day ?? 6 }); setTpl({ ...DEFAULTS, ...((data.reminder_templates as Record<Kind, string>) ?? {}) }); }
    });
  }, [co]);
  const loadSent = useCallback(async () => {
    const r = await supabase.from('payment_reminders').select('student_id,author_name,created_at').eq('company_id', co).eq('kind', kind).eq('month', `${month}-01`).order('created_at');
    setSent((r.data as Sent[]) ?? []);
  }, [co, kind, month]);
  useEffect(() => { loadSent(); }, [loadSent]);

  useEffect(() => {
    setFams(null); setMsg(null);
    (async () => {
      const subs = await supabase.from('subscriptions').select('student_id').eq('company_id', co).is('cancelled_at', null).not('student_id', 'is', null);
      let ids = [...new Set((subs.data ?? []).map(x => x.student_id as string))];
      let items: OwedItem[] = []; const normal: Record<string, number> = {};
      if (kind === 'adeudo') {
        const r = await computeOwed({ company: co, studentIds: ids }); if (r.error) setMsg(r.error);
        items = r.items.filter(i => !i.future);
        const b = await supabase.from('sale_balances').select('sale_id,folio,student_id,balance_cents').eq('company_id', co).gt('balance_cents', 0);
        for (const x of ((b.data as Bal[]) ?? []).filter(x => x.student_id)) items.push({ key: `bal|${x.sale_id}`, kind: 'mensualidad', studentId: x.student_id!, description: `Saldo del recibo F ${x.folio}`,
          base: Number(x.balance_cents), discount: 0, surcharge: 0, amount: Number(x.balance_cents), detail: { folio: x.folio }, overdue: true, future: false });
        ids = [...new Set([...ids, ...items.map(i => i.studentId)])];
      } else {
        // precio con pronto pago (pagando el último día del mes anterior) y precio normal (del 1 al día límite)
        const [early, norm] = await Promise.all([computeOwed({ company: co, studentIds: ids, payDate: prevDay(ym), includeNext: true }),
          computeOwed({ company: co, studentIds: ids, payDate: `${ym}-01`, includeNext: true })]);
        if (early.error) setMsg(early.error);
        items = early.items.filter(i => i.kind === 'mensualidad' && i.month?.slice(0, 7) === ym);
        for (const i of norm.items) if (i.kind === 'mensualidad' && i.month?.slice(0, 7) === ym) normal[`${i.studentId}|${i.subscriptionId ?? ''}`] = i.amount;
      }
      const st: Stu[] = [];
      for (let p = 0; p * 300 < ids.length; p++) {
        const r = await supabase.from('students').select('id,full_name,nickname,guardian_name,guardian_phone,phone,family_id').in('id', ids.slice(p * 300, p * 300 + 300));
        st.push(...((r.data as Stu[]) ?? []));
      }
      const by = new Map<string, Fam>();
      for (const s of st) {
        const mine = items.filter(i => i.studentId === s.id); if (!mine.length) continue;
        const k = s.family_id ?? s.id;
        const f = by.get(k) ?? { key: k, students: [], items: [], normal: {}, phone: '', tutor: '' };
        f.students.push(s); f.items.push(...mine);
        for (const i of mine) { const nk = `${i.studentId}|${i.subscriptionId ?? ''}`; if (normal[nk] !== undefined) f.normal[i.key] = normal[nk]; }
        if (!f.phone) f.phone = phoneOf(s); if (!f.tutor && s.guardian_name) f.tutor = s.guardian_name.split(' ')[0];
        by.set(k, f);
      }
      setFams([...by.values()].sort((a, b) => b.items.reduce((n, i) => n + i.amount, 0) - a.items.reduce((n, i) => n + i.amount, 0)));
    })().catch(e => setMsg((e as Error).message));
  }, [co, kind, ym]);

  const label = (i: OwedItem, f: Fam) => {
    const who = f.students.length > 1 ? `${firstName(f.students.find(s => s.id === i.studentId)!)}: ` : '';
    if (i.key.startsWith('bal|')) return `${who}${i.description}`;
    if (i.kind === 'anualidad') return `${who}Anualidad ${i.year}`;
    return `${who}${i.kind === 'cambio_plan' ? 'Cambio de plan ' : 'Mensualidad '}${monthName(i.month!.slice(0, 7))}${i.surcharge ? ' (con recargo)' : ''}`;
  };
  const message = (f: Fam) => {
    const total = f.items.reduce((n, i) => n + i.amount, 0);
    const detalle = f.items.map(i => kind === 'adeudo' ? `• ${label(i, f)}: ${money(i.amount)}`
      : `• ${f.students.length > 1 ? `${firstName(f.students.find(s => s.id === i.studentId)!)}: ` : ''}${money(i.amount)} con pronto pago${f.normal[i.key] && f.normal[i.key] !== i.amount ? ` (normal ${money(f.normal[i.key])})` : ''}`).join('\n');
    const alumnas = f.students.map(firstName).join(' y ');
    return tpl[kind].replaceAll('{tutor}', f.tutor || 'familia').replaceAll('{alumnas}', alumnas).replaceAll('{detalle}', detalle).replaceAll('{total}', money(total))
      .replaceAll('{sucursal}', sucursal).replaceAll('{mes}', monthName(month)).replaceAll('{dia_limite}', String(days.due)).replaceAll('{dia_recargo}', String(days.sur));
  };
  const sentOf = (f: Fam) => sent.filter(x => f.students.some(s => s.id === x.student_id)).at(-1);
  async function mark(f: Fam) {
    const total = f.items.reduce((n, i) => n + i.amount, 0);
    await supabase.from('payment_reminders').insert(f.students.map(s => ({ company_id: co, student_id: s.id, kind, month: `${month}-01`,
      amount_cents: f.items.filter(i => i.studentId === s.id).reduce((n, i) => n + i.amount, 0) || total })));
    loadSent();
  }
  async function saveTpl() {
    const ex = await supabase.from('billing_rules').select('company_id').eq('company_id', co).maybeSingle();
    const { error } = ex.data ? await supabase.from('billing_rules').update({ reminder_templates: tpl }).eq('company_id', co)
      : await supabase.from('billing_rules').insert({ company_id: co, reminder_templates: tpl });
    setMsg(error ? error.message : null); if (!error) setEdit(false);
  }

  const list = useMemo(() => (fams ?? []).filter(f => (!q || f.students.some(s => s.full_name.toLowerCase().includes(q.toLowerCase()))) && (!hideSent || !sentOf(f))), [fams, q, hideSent, sent]); // eslint-disable-line react-hooks/exhaustive-deps
  const total = (fams ?? []).reduce((n, f) => n + f.items.reduce((m, i) => m + i.amount, 0), 0);
  const done = (fams ?? []).filter(f => sentOf(f)).length;
  return (
    <div className="space-y-3">
      {openId && <StudentCardById id={openId} onClose={() => setOpenId(null)} />}
      <div className="flex flex-wrap items-center gap-2 rounded-xl bg-white p-3 shadow-sm">
        <div className="inline-flex overflow-hidden rounded-xl border">{([['adeudo', '💸 Adeudos de hoy'], ['pronto_pago', '⏰ Pronto pago']] as const).map(([k, l]) =>
          <button key={k} onClick={() => setKind(k)} className={`px-3 py-2 text-sm ${kind === k ? 'bg-brand text-white' : ''}`}>{l}</button>)}</div>
        {kind === 'pronto_pago' && <label className="text-xs">Mensualidad de<input type="month" className={`${field} ml-1`} value={ym} onChange={e => setYm(e.target.value)} /></label>}
        <input className={field} placeholder="Buscar alumna" value={q} onChange={e => setQ(e.target.value)} />
        <label className="flex items-center gap-1 text-xs"><input type="checkbox" checked={hideSent} onChange={e => setHideSent(e.target.checked)} />Ocultar a quien ya se le avisó</label>
        {canCfg && <button className="ml-auto text-xs text-brand" onClick={() => setEdit(!edit)}>✏️ Editar mensaje</button>}
      </div>
      {edit && <div className="space-y-2 rounded-xl bg-white p-3 shadow-sm">
        <textarea rows={8} className={`${field} w-full font-mono text-xs`} value={tpl[kind]} onChange={e => setTpl({ ...tpl, [kind]: e.target.value })} />
        <p className="text-xs text-slate-500">Puedes usar: {VARS}. Los *asteriscos* salen en negritas en WhatsApp.</p>
        <div className="flex gap-2"><button className="rounded-xl bg-brand px-4 py-2 text-sm text-white" onClick={saveTpl}>Guardar mensaje</button>
          <button className="text-sm text-slate-500" onClick={() => setTpl({ ...tpl, [kind]: DEFAULTS[kind] })}>Volver al original</button></div>
      </div>}
      {msg && <p className="rounded bg-red-50 p-2 text-sm text-red-700">{msg}</p>}
      {!fams ? <p className="text-sm text-slate-400">Calculando…</p> : <>
        <p className="text-sm">{kind === 'adeudo' ? <>{fams.length} familias deben <b>{money(total)}</b> hoy</> : <>{fams.length} familias por pagar {monthName(ym)} · con pronto pago <b>{money(total)}</b></>}
          {' · '}<span className="text-green-700">{done} avisadas</span>{fams.filter(f => !f.phone).length > 0 && <span className="text-amber-700"> · {fams.filter(f => !f.phone).length} sin teléfono</span>}</p>
        <div className="grid gap-3 lg:grid-cols-2">{list.map(f => { const s = sentOf(f); const m = message(f); return (
          <div key={f.key} className={`space-y-2 rounded-2xl bg-white p-3 shadow-sm ${s ? 'opacity-70' : ''}`}>
            <div className="flex items-start gap-2">
              <div className="flex-1">{f.students.map((x, k) => <span key={x.id}>{k > 0 && ' · '}<button className="font-semibold hover:text-brand hover:underline" title="Abrir ficha" onClick={() => setOpenId(x.id)}>{x.full_name}</button></span>)}
                <p className="text-xs text-slate-500">{f.tutor ? `${f.students[0].guardian_name} · ` : ''}{f.phone ? f.phone.slice(2) : <span className="text-red-600">sin teléfono</span>}</p></div>
              <b className="text-right">{money(f.items.reduce((n, i) => n + i.amount, 0))}</b>
            </div>
            <details><summary className="cursor-pointer text-xs text-slate-500">Ver mensaje</summary><pre className="mt-1 whitespace-pre-wrap rounded-lg bg-green-50 p-2 font-sans text-xs">{m}</pre></details>
            <div className="flex flex-wrap items-center gap-2 text-xs">
              {f.phone ? <a className="rounded-lg bg-green-600 px-3 py-1.5 font-medium text-white" href={`https://wa.me/${f.phone}?text=${encodeURIComponent(m)}`} target="_blank" rel="noreferrer" onClick={() => mark(f)}>WhatsApp</a>
                : <button className="rounded-lg border px-3 py-1.5" onClick={() => navigator.clipboard.writeText(m)}>Copiar mensaje</button>}
              {!s && <button className="text-slate-500" onClick={() => mark(f)}>Marcar como avisado</button>}
              {s && <span className="text-green-700">✓ avisado {new Date(s.created_at).toLocaleDateString('es-MX', { day: 'numeric', month: 'short' })} por {s.author_name}</span>}
            </div>
          </div>); })}</div>
        {!list.length && <p className="rounded-2xl border border-dashed bg-white p-6 text-center text-sm text-slate-500">{fams.length ? 'Ya se les avisó a todas. 🎉' : kind === 'adeudo' ? 'Nadie debe hoy.' : 'Todas pagaron ese mes.'}</p>}
        <p className="text-xs text-slate-500">{kind === 'adeudo' ? 'Incluye mensualidades vencidas, recibos con saldo e importes con recargo del día. ' : 'Solo las mensualidades de ese mes que todavía no se pagan; las hermanas no llevan pronto pago (su descuento de hermanas ya va incluido). '}
          Al abrir WhatsApp queda registrado como avisado; los avisos se cuentan por mes.</p>
      </>}
    </div>
  );
}
