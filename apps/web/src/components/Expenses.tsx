import { useCallback, useEffect, useMemo, useState } from 'react';
import { supabase } from '../lib/supabase';
import { useAuth } from '../lib/auth';
import { usePersisted } from '../lib/usePersisted';
import { formatMXN } from '../lib/money';
import { Modal, ModuleTabs } from './ui';
import { toCents } from './Billing';

const field = 'rounded-xl border border-slate-200 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-brand';
const btn = 'rounded-xl bg-brand px-4 py-2 text-sm font-medium text-white shadow-sm disabled:opacity-50';
const money = (c: number) => formatMXN(Math.round(c));
const todayMx = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Mexico_City' });
const MONTHS = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
const ml = (ym: string) => `${MONTHS[+ym.slice(5, 7) - 1]} ${ym.slice(0, 4)}`;
const lastDay = (ym: string) => new Date(Date.UTC(+ym.slice(0, 4), +ym.slice(5, 7), 0)).toISOString().slice(0, 10);
const KIND: Record<string, { l: string; cls: string }> = { administrativo: { l: 'Gasto administrativo', cls: 'bg-sky-100 text-sky-700' }, costo: { l: 'Costo', cls: 'bg-amber-100 text-amber-800' },
  inversion: { l: 'Inversión', cls: 'bg-purple-100 text-purple-700' } };

interface Cat { id: string; name: string; kind: string; is_active: boolean; sort: number }
interface Ex { id: string; date: string; month: string; category_id: string; description: string; amount_cents: number; payment_method: string | null; supplier: string | null;
  event_id: string | null; product_id: string | null; product_qty: number | null; recurring_id: string | null; author_name: string | null; cancelled_at: string | null; cancel_reason: string | null; cancelled_name: string | null;
  status?: string; reviewed_name?: string | null; review_note?: string | null; split_mode?: string; split?: Record<string, unknown> }
interface Ev { id: string; name: string; date: string | null; end_date: string | null; notes: string | null; is_closed: boolean }
interface Prod { id: string; name: string; category: string; price_cents: number; cost_cents: number | null }
interface PayRow { department: string; kind: string; people: number; gross_cents: number }

export default function Expenses() {
  const { companies, companyId, can } = useAuth();
  const [co, setCo] = usePersisted('gastos.sucursal', companyId !== 'all' ? companyId : companies[0]?.id ?? '');
  useEffect(() => { if (companyId !== 'all') setCo(companyId); }, [companyId, setCo]);
  const [tab, setTab] = usePersisted('gastos.tab', 'resumen');
  const [month, setMonth] = useState(todayMx().slice(0, 7));
  const [cats, setCats] = useState<Cat[]>([]); const [events, setEvents] = useState<Ev[]>([]); const [products, setProducts] = useState<Prod[]>([]);
  const loadRefs = useCallback(async () => {
    if (!co) return;
    const [c, e, p] = await Promise.all([supabase.from('expense_categories').select('*').eq('company_id', co).order('sort').order('name'),
      supabase.from('events').select('*').eq('company_id', co).order('date', { ascending: false }),
      supabase.from('products').select('id,name,category,price_cents,cost_cents').eq('company_id', co).is('deleted_at', null).order('name')]);
    setCats((c.data as Cat[]) ?? []); setEvents((e.data as Ev[]) ?? []); setProducts((p.data as Prod[]) ?? []);
  }, [co]);
  useEffect(() => { loadRefs(); }, [loadRefs]);
  const canCfg = can('expenses', 'configure');
  const tabs: [string, string][] = [['resumen', 'Resumen del mes'], ['gastos', 'Gastos'], ['nomina', 'Nómina'], ['eventos', 'Eventos'], ['productos', 'Utilidad y reparto por producto']];
  const settings: [string, string][] = canCfg ? [['categorias', 'Categorías'], ['fijos', 'Gastos fijos mensuales'], ['deptos', 'Nómina: costo o gasto por departamento']] : [];
  return (
    <div className="space-y-4">
      <ModuleTabs id="gastos" tabs={tabs} settings={settings} value={tab} onChange={setTab} right={<>
        {['resumen', 'gastos', 'nomina'].includes(tab) && <input type="month" className={field} value={month} onChange={e => setMonth(e.target.value)} />}
        <select className={field} value={co} onChange={e => setCo(e.target.value)}>{companies.map(c => <option key={c.id} value={c.id}>{c.trade_name}</option>)}</select></>} />
      {co && tab === 'resumen' && <Summary co={co} month={month} cats={cats} />}
      {co && tab === 'gastos' && <ExpenseList co={co} month={month} cats={cats} events={events} products={products} onCompany={setCo} onMonth={setMonth} />}
      {co && tab === 'nomina' && <Payroll co={co} month={month} />}
      {co && tab === 'eventos' && <Events co={co} events={events} cats={cats} onChanged={loadRefs} />}
      {co && tab === 'productos' && <ProductProfit co={co} products={products} />}
      {co && tab === 'categorias' && <Categories co={co} cats={cats} onChanged={loadRefs} />}
      {co && tab === 'fijos' && <Recurring co={co} cats={cats} />}
      {co && tab === 'deptos' && <DeptKinds co={co} />}
    </div>
  );
}

// ---------------------------------------------------------------- Gastos del mes
function ExpenseList({ co, month, cats, events, products, onCompany, onMonth }: { co: string; month: string; cats: Cat[]; events: Ev[]; products: Prod[]; onCompany: (c: string) => void; onMonth: (m: string) => void }) {
  const { can, companies, user } = useAuth(); const canEdit = can('expenses', 'edit'); const canAuth = user?.role === 'director' || can('expenses', 'authorize');
  const [split, setSplit] = useState<{ mode: string; cos: string[]; pct: Record<string, string> }>({ mode: 'ninguno', cos: [], pct: {} });
  const [rows, setRows] = useState<Ex[]>([]); const [msg, setMsg] = useState<string | null>(null); const [fKind, setFKind] = useState(''); const [showCancelled, setShowCancelled] = useState(false);
  const empty = { date: todayMx(), category_id: '', description: '', amount: '', payment_method: 'Transferencia', supplier: '', event_id: '', product_id: '', product_qty: '' };
  const [f, setF] = useState(empty); const [adding, setAdding] = useState(false);
  const load = useCallback(async () => {
    if (canEdit) await supabase.rpc('generate_recurring', { p_company: co, p_month: `${month}-01` });   // los fijos del mes aparecen solos
    const { data, error } = await supabase.from('expenses').select('*').eq('company_id', co).eq('month', `${month}-01`).order('date', { ascending: false });
    if (error) setMsg(error.message); setRows((data as Ex[]) ?? []);
  }, [co, month, canEdit]);
  useEffect(() => { load(); }, [load]);
  const cat = (id: string) => cats.find(c => c.id === id);
  async function add(ev: React.FormEvent) {
    ev.preventDefault(); setMsg(null);
    const cos = [...new Set([co, ...split.cos])];
    if (split.mode !== 'ninguno' && cos.length < 2) return setMsg('Elige con qué otra empresa se comparte el gasto.');
    if (split.mode === 'porcentaje' && Math.abs(cos.reduce((n, c) => n + (Number(split.pct[c]) || 0), 0) - 100) > 0.01) return setMsg('Los porcentajes deben sumar 100.');
    const splitJson = split.mode === 'alumnas' ? { companies: cos } : split.mode === 'porcentaje' ? Object.fromEntries(cos.map(c => [c, Number(split.pct[c]) || 0])) : {};
    const { data, error } = await supabase.from('expenses').insert({ company_id: co, date: f.date, month: `${f.date.slice(0, 7)}-01`, category_id: f.category_id, description: f.description.trim(),
      amount_cents: toCents(f.amount), payment_method: f.payment_method || null, supplier: f.supplier.trim() || null, event_id: f.event_id || null,
      product_id: f.product_id || null, product_qty: f.product_id && f.product_qty ? +f.product_qty : null, split_mode: split.mode, split: splitJson }).select('status').single();
    if (error) return setMsg(error.message);
    if (f.date.slice(0, 7) !== month) onMonth(f.date.slice(0, 7));
    setMsg((data as { status: string }).status === 'pendiente' ? 'Guardado. Quedó PENDIENTE DE AUTORIZAR: no cuenta en los reportes hasta que lo autoricen.' : null);
    setF({ ...empty, date: f.date, payment_method: f.payment_method }); setSplit({ mode: 'ninguno', cos: [], pct: {} }); setAdding(false); load();
  }
  async function cancel(x: Ex) {
    const reason = prompt(`Motivo para cancelar "${x.description}" (${money(x.amount_cents)}):`); if (!reason) return;
    const { error } = await supabase.from('expenses').update({ cancelled_at: new Date().toISOString(), cancel_reason: reason }).eq('id', x.id); if (error) setMsg(error.message); else load();
  }
  const valid = rows.filter(r => !r.cancelled_at && (r.status ?? 'aprobado') === 'aprobado'); const pending = rows.filter(r => !r.cancelled_at && r.status === 'pendiente');
  async function review(x: Ex, ok: boolean) {
    const note = ok ? null : prompt('¿Por qué se rechaza?'); if (!ok && !note?.trim()) return;
    const { error } = await supabase.rpc('review_purchase', { p_kind: 'gasto', p_id: x.id, p_ok: ok, p_note: note }); if (error) setMsg(error.message); else load();
  }
  const coName = (id: string) => companies.find(c => c.id === id)?.trade_name ?? '';
  const byKind = (k: string) => valid.filter(r => cat(r.category_id)?.kind === k).reduce((n, r) => n + Number(r.amount_cents), 0);
  const list = rows.filter(r => (showCancelled || !r.cancelled_at) && (!fKind || cat(r.category_id)?.kind === fKind));
  return (
    <div className="space-y-3">
      <div className="grid gap-3 sm:grid-cols-4">
        {Object.entries(KIND).map(([k, v]) => <button key={k} onClick={() => setFKind(fKind === k ? '' : k)} className={`rounded-2xl bg-white p-3 text-left shadow-sm ${fKind === k ? 'ring-2 ring-brand' : ''}`}>
          <p className="text-xs text-slate-500">{v.l}{k !== 'inversion' ? ' (sin nómina)' : ''}</p><p className="text-xl font-semibold">{money(byKind(k))}</p></button>)}
        <div className="rounded-2xl bg-white p-3 shadow-sm"><p className="text-xs text-slate-500">Total {ml(month)}</p><p className="text-xl font-semibold">{money(valid.reduce((n, r) => n + Number(r.amount_cents), 0))}</p></div>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {canEdit && !adding && <button className={btn} onClick={() => setAdding(true)}>+ Registrar gasto</button>}
        <label className="ml-auto flex items-center gap-1 text-sm"><input type="checkbox" checked={showCancelled} onChange={e => setShowCancelled(e.target.checked)} />Ver cancelados</label>
      </div>
      {adding && <form onSubmit={add} className="space-y-2 rounded-2xl border-2 border-brand/30 bg-white p-4 shadow-sm">
        <div className="grid gap-2 sm:grid-cols-4">
          <label className="text-xs">Gimnasio que lo pagó<select className={`${field} block w-full`} value={co} onChange={e => onCompany(e.target.value)}>{companies.map(c => <option key={c.id} value={c.id}>{c.trade_name}</option>)}</select></label>
          <label className="text-xs">Fecha en que se hizo<input type="date" required className={`${field} block w-full`} value={f.date} onChange={e => setF({ ...f, date: e.target.value })} /></label>
          <label className="text-xs sm:col-span-2">Categoría<select required className={`${field} block w-full`} value={f.category_id} onChange={e => setF({ ...f, category_id: e.target.value })}>
            <option value="">Elige…</option>{Object.entries(KIND).map(([k, v]) => <optgroup key={k} label={v.l}>{cats.filter(c => c.kind === k && c.is_active).map(c => <option key={c.id} value={c.id}>{c.name}</option>)}</optgroup>)}</select></label>
          <label className="text-xs">Monto<input required className={`${field} block w-full`} placeholder="$" value={f.amount} onChange={e => setF({ ...f, amount: e.target.value })} /></label>
          <label className="text-xs sm:col-span-2">Descripción<input required className={`${field} block w-full`} value={f.description} onChange={e => setF({ ...f, description: e.target.value })} /></label>
          <label className="text-xs">Proveedor<input className={`${field} block w-full`} value={f.supplier} onChange={e => setF({ ...f, supplier: e.target.value })} /></label>
          <label className="text-xs">Forma de pago<select className={`${field} block w-full`} value={f.payment_method} onChange={e => setF({ ...f, payment_method: e.target.value })}>
            {['Transferencia', 'Efectivo', 'Tarjeta', 'Domiciliado', 'Otro'].map(x => <option key={x}>{x}</option>)}</select></label>
          <label className="text-xs sm:col-span-2">Ligar a un evento (opcional)<select className={`${field} block w-full`} value={f.event_id} onChange={e => setF({ ...f, event_id: e.target.value })}>
            <option value="">—</option>{events.filter(e => !e.is_closed).map(e => <option key={e.id} value={e.id}>{e.name}{e.date ? ` · ${e.date}` : ''}</option>)}</select></label>
          <label className="text-xs">Ligar a un producto (opcional)<select className={`${field} block w-full`} value={f.product_id} onChange={e => setF({ ...f, product_id: e.target.value })}>
            <option value="">—</option>{products.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
          {f.product_id && <label className="text-xs">¿Cuántas piezas?<input type="number" min={1} className={`${field} block w-full`} value={f.product_qty} onChange={e => setF({ ...f, product_qty: e.target.value })} /></label>}
        </div>
        {companies.length > 1 && <div className="space-y-2 rounded-lg bg-slate-50 p-2 text-sm">
          <div className="flex flex-wrap items-center gap-3"><span className="text-xs font-medium">¿Es un gasto compartido?</span>
            {[['ninguno', 'No, solo de este gimnasio'], ['alumnas', 'Sí, según las alumnas de cada uno en el mes'], ['porcentaje', 'Sí, con porcentajes fijos']].map(([k, l]) =>
              <label key={k} className="flex items-center gap-1 text-xs"><input type="radio" checked={split.mode === k} onChange={() => setSplit({ ...split, mode: k })} />{l}</label>)}</div>
          {split.mode !== 'ninguno' && <div className="flex flex-wrap gap-3">{companies.map(c => { const on = c.id === co || split.cos.includes(c.id); return (
            <span key={c.id} className="flex items-center gap-1 text-xs"><input type="checkbox" checked={on} disabled={c.id === co} onChange={() => setSplit({ ...split, cos: on ? split.cos.filter(x => x !== c.id) : [...split.cos, c.id] })} />{c.trade_name}
              {split.mode === 'porcentaje' && on && <input className="w-14 rounded border px-1 py-0.5" placeholder="%" value={split.pct[c.id] ?? ''} onChange={e => setSplit({ ...split, pct: { ...split.pct, [c.id]: e.target.value } })} />}</span>); })}</div>}
          {split.mode === 'alumnas' && <p className="text-[11px] text-slate-500">Se reparte según cuántas alumnas activas tuvo cada gimnasio al cierre del mes del gasto (se recalcula solo si cambian).</p>}
        </div>}
        <p className="text-xs text-slate-500">Se registra en {ml(f.date.slice(0, 7))}, el mes de la fecha en que se hizo. Ligarlo a un evento o producto sirve para sacar su utilidad (ej. 10 camisas compradas en $250 contra lo que se vendió).{!canAuth && ' Lo que registres queda pendiente de autorizar.'}</p>
        <div className="flex gap-2"><button className={btn}>Guardar</button><button type="button" className="text-sm text-slate-500" onClick={() => setAdding(false)}>Cancelar</button></div>
      </form>}
      {msg && <p className={`rounded p-2 text-sm ${msg.startsWith('Guardado') ? 'bg-amber-50 text-amber-800' : 'bg-red-50 text-red-700'}`}>{msg}</p>}
      {pending.length > 0 && <p className="rounded-xl border border-red-200 bg-red-50 p-2 text-sm font-medium text-red-700">⚠ {pending.length} gasto(s) pendiente(s) de autorizar por {money(pending.reduce((n, r) => n + Number(r.amount_cents), 0))} — no cuentan hasta que se autoricen.</p>}
      <div className="overflow-x-auto rounded-2xl bg-white shadow-sm">
        <table className="w-full text-sm">
          <thead className="bg-slate-50 text-left text-xs uppercase text-slate-500"><tr><th className="px-3 py-2">Fecha</th><th className="px-3 py-2">Categoría</th><th className="px-3 py-2">Descripción</th>
            <th className="px-3 py-2">Ligado a</th><th className="px-3 py-2 text-right">Monto</th><th className="px-3 py-2"></th></tr></thead>
          <tbody>{list.map(x => { const c = cat(x.category_id); return (
            <tr key={x.id} className={`border-t ${x.cancelled_at || x.status === 'rechazado' ? 'text-slate-400 line-through' : x.status === 'pendiente' ? 'bg-red-50/60' : ''}`}>
              <td className="px-3 py-1.5">{x.date}</td>
              <td className="px-3 py-1.5"><span className={`rounded-full px-2 py-0.5 text-xs ${KIND[c?.kind ?? 'administrativo'].cls}`}>{c?.name ?? '—'}</span></td>
              <td className="px-3 py-1.5">{x.description}{x.recurring_id && <span className="ml-1 text-xs text-slate-400">(fijo)</span>}
                <span className="block text-xs text-slate-500">{[x.supplier, x.payment_method, x.author_name].filter(Boolean).join(' · ')}{x.cancelled_at ? ` · cancelado: ${x.cancel_reason}` : ''}</span>
                {x.status === 'pendiente' && <span className="mt-0.5 inline-block rounded-full bg-red-600 px-2 py-0.5 text-[11px] font-semibold text-white">PENDIENTE DE AUTORIZAR</span>}
                {x.status === 'rechazado' && <span className="block text-xs text-red-700 no-underline">Rechazado por {x.reviewed_name}: {x.review_note}</span>}
                {x.status === 'aprobado' && x.reviewed_name && <span className="block text-[11px] text-green-700">Autorizado por {x.reviewed_name}</span>}
                {x.split_mode && x.split_mode !== 'ninguno' && <span className="block text-[11px] text-purple-700">Compartido {x.split_mode === 'alumnas' ? `por alumnas entre ${((x.split?.companies as string[]) ?? []).map(coName).join(', ')}` : `: ${Object.entries(x.split ?? {}).map(([c, v]) => `${coName(c)} ${v}%`).join(', ')}`}</span>}</td>
              <td className="px-3 py-1.5 text-xs">{x.event_id && `🎪 ${events.find(e => e.id === x.event_id)?.name ?? ''}`}{x.product_id && `📦 ${products.find(p => p.id === x.product_id)?.name ?? ''}${x.product_qty ? ` × ${x.product_qty}` : ''}`}</td>
              <td className="px-3 py-1.5 text-right font-medium">{money(x.amount_cents)}</td>
              <td className="space-x-2 whitespace-nowrap px-3 py-1.5 text-right">{canAuth && x.status === 'pendiente' && !x.cancelled_at && <><button className="rounded bg-green-600 px-2 py-0.5 text-xs text-white" onClick={() => review(x, true)}>Autorizar</button>
                <button className="text-xs text-red-600" onClick={() => review(x, false)}>Rechazar</button></>}
                {canEdit && !x.cancelled_at && x.status !== 'rechazado' && <button className="text-xs text-red-600" onClick={() => cancel(x)}>Cancelar</button>}</td>
            </tr>); })}
            {!list.length && <tr><td colSpan={6} className="px-3 py-6 text-center text-slate-400">Sin gastos en {ml(month)}.</td></tr>}</tbody>
        </table>
      </div>
      <p className="text-xs text-slate-500">La nómina no se captura aquí: se toma sola de las nóminas autorizadas (pestaña Nómina). Los gastos fijos mensuales se agregan solos al abrir el mes.</p>
    </div>
  );
}

// ---------------------------------------------------------------- Nómina del mes
function Payroll({ co, month }: { co: string; month: string }) {
  const [rows, setRows] = useState<PayRow[]>([]);
  useEffect(() => { supabase.rpc('payroll_expense', { p_company: co, p_month: `${month}-01` }).then(r => setRows((r.data as PayRow[]) ?? [])); }, [co, month]);
  const sum = (k: string) => rows.filter(r => r.kind === k).reduce((n, r) => n + Number(r.gross_cents), 0);
  return (
    <div className="space-y-3">
      <div className="grid gap-3 sm:grid-cols-3">
        <div className="rounded-2xl bg-white p-3 shadow-sm"><p className="text-xs text-slate-500">Costo (maestros)</p><p className="text-xl font-semibold">{money(sum('costo'))}</p></div>
        <div className="rounded-2xl bg-white p-3 shadow-sm"><p className="text-xs text-slate-500">Gasto administrativo (staff)</p><p className="text-xl font-semibold">{money(sum('administrativo'))}</p></div>
        <div className="rounded-2xl bg-white p-3 shadow-sm"><p className="text-xs text-slate-500">Nómina total {ml(month)}</p><p className="text-xl font-semibold">{money(sum('costo') + sum('administrativo'))}</p></div>
      </div>
      <div className="overflow-x-auto rounded-2xl bg-white shadow-sm"><table className="w-full text-sm">
        <thead className="bg-slate-50 text-left text-xs uppercase text-slate-500"><tr><th className="px-3 py-2">Departamento</th><th className="px-3 py-2">Cuenta como</th><th className="px-3 py-2">Personas</th><th className="px-3 py-2 text-right">Nómina</th></tr></thead>
        <tbody>{rows.map(r => <tr key={r.department} className="border-t"><td className="px-3 py-1.5">{r.department}</td><td className="px-3 py-1.5"><span className={`rounded-full px-2 py-0.5 text-xs ${KIND[r.kind].cls}`}>{KIND[r.kind].l}</span></td>
          <td className="px-3 py-1.5">{r.people}</td><td className="px-3 py-1.5 text-right">{money(r.gross_cents)}</td></tr>)}
          {!rows.length && <tr><td colSpan={4} className="px-3 py-6 text-center text-slate-400">No hay nóminas autorizadas pagadas en {ml(month)}.</td></tr>}</tbody></table></div>
      <p className="text-xs text-slate-500">Sale de las nóminas autorizadas, por fecha de pago, con lo bruto (antes de descuentos como préstamos). Qué departamento es costo y cuál gasto se ajusta en el engrane ⚙️.</p>
    </div>
  );
}

// ---------------------------------------------------------------- Resumen del mes (estado de resultados)
interface SumData { flow: number; planSales: number; otherSales: number; byKindSales: Record<string, number>; plans: number; ex: Record<string, number>; pay: Record<string, number>; byCat: { name: string; kind: string; total: number }[] }
function Summary({ co, month, cats }: { co: string; month: string; cats: Cat[] }) {
  const [d, setD] = useState<SumData | null>(null);
  useEffect(() => {
    setD(null);
    (async () => {
      const from = `${month}-01`, to = lastDay(month);
      const [pays, pre, lines, prem, subs, ex, pay] = await Promise.all([
        supabase.from('sale_payments').select('amount_cents,sales!inner(company_id,cancelled_at)').eq('sales.company_id', co).is('sales.cancelled_at', null).gte('paid_on', from).lte('paid_on', to),
        supabase.from('plan_prepayments').select('total_cents').eq('company_id', co).is('cancelled_at', null).gte('paid_on', from).lte('paid_on', to),
        Promise.all([
          supabase.from('sale_lines').select('id,kind,month,amount_cents,sales!inner(company_id,cancelled_at,sold_on)').eq('sales.company_id', co).is('sales.cancelled_at', null).eq('month', from),
          supabase.from('sale_lines').select('id,kind,month,amount_cents,sales!inner(company_id,cancelled_at,sold_on)').eq('sales.company_id', co).is('sales.cancelled_at', null).gte('sales.sold_on', from).lte('sales.sold_on', to)])
          .then(([a, b]) => { const m = new Map<string, unknown>(); for (const x of [...(a.data ?? []), ...(b.data ?? [])]) m.set((x as { id: string }).id, x); return { data: [...m.values()] }; }),
        supabase.from('plan_prepaid_months').select('amount_cents').eq('company_id', co).eq('month', from),
        supabase.from('subscriptions').select('id,student_id').eq('company_id', co).is('cancelled_at', null).lte('start_month', from).or(`end_month.is.null,end_month.gte.${from}`),
        supabase.rpc('expense_shares', { p_companies: [co], p_from: from, p_to: from }),
        supabase.rpc('payroll_expense', { p_company: co, p_month: from })]);
      const ls = (lines.data ?? []) as unknown as { kind: string; month: string | null; amount_cents: number; sales: { sold_on: string } }[];
      const planSales = ls.filter(l => ['mensualidad', 'cambio_plan'].includes(l.kind) && l.month === from).reduce((n, l) => n + Number(l.amount_cents), 0)
        + (prem.data ?? []).reduce((n, x) => n + Number(x.amount_cents), 0);
      const others = ls.filter(l => !['mensualidad', 'cambio_plan', 'saldo_favor'].includes(l.kind) && l.sales.sold_on >= from && l.sales.sold_on <= to);
      const byKindSales: Record<string, number> = {}; for (const l of others) byKindSales[l.kind] = (byKindSales[l.kind] ?? 0) + Number(l.amount_cents);
      // gastos de esta empresa + su parte de los gastos compartidos
      const exr = (ex.data ?? []) as { amount_cents: number; category_name: string; kind: string; shared: boolean }[];
      const exK: Record<string, number> = { administrativo: 0, costo: 0, inversion: 0 }; const byCatM = new Map<string, { kind: string; total: number }>();
      for (const e of exr) { exK[e.kind ?? 'administrativo'] += Number(e.amount_cents); const k = `${e.category_name}${e.shared ? ' (compartido)' : ''}`;
        byCatM.set(k, { kind: e.kind, total: (byCatM.get(k)?.total ?? 0) + Number(e.amount_cents) }); }
      const payK: Record<string, number> = { administrativo: 0, costo: 0 }; for (const r of (pay.data as PayRow[]) ?? []) payK[r.kind] += Number(r.gross_cents);
      setD({ flow: (pays.data ?? []).reduce((n, x) => n + Number(x.amount_cents), 0) + (pre.data ?? []).reduce((n, x) => n + Number(x.total_cents), 0),
        planSales, otherSales: others.reduce((n, l) => n + Number(l.amount_cents), 0), byKindSales, plans: new Set((subs.data ?? []).map(x => x.id)).size,
        ex: exK, pay: payK, byCat: [...byCatM.entries()].map(([name, v]) => ({ name, kind: v.kind, total: v.total })).sort((a, b) => b.total - a.total) });
    })();
  }, [co, month, cats]);
  if (!d) return <p className="text-sm text-slate-400">Calculando…</p>;
  const income = d.planSales + d.otherSales;
  const admin = d.ex.administrativo + d.pay.administrativo, cost = d.ex.costo + d.pay.costo;
  const profit = income - admin - cost; const margin = income ? profit / income : 0;
  const avgPlan = d.plans ? d.planSales / d.plans : 0;
  const adminPerPlan = d.plans ? admin / d.plans : 0; const breakeven = avgPlan ? (admin + cost) / avgPlan : 0;
  const KS: Record<string, string> = { producto: 'Productos', anualidad: 'Anualidades', otro: 'Otros' };
  const row = (l: string, v: number, strong = false, tone = '') => <p className={`flex justify-between py-1 ${strong ? 'border-t pt-2 font-semibold' : ''} ${tone}`}><span>{l}</span><span>{money(v)}</span></p>;
  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
        <Kpi label="Punto de equilibrio" value={breakeven ? `${Math.ceil(breakeven)} planes` : '—'} sub={breakeven ? (d.plans >= Math.ceil(breakeven) ? `sobran ${d.plans - Math.ceil(breakeven)} · tienes ${d.plans}` : `faltan ${Math.ceil(breakeven) - d.plans} · tienes ${d.plans}`) : 'sin planes cobrados'} tone={breakeven ? (d.plans >= Math.ceil(breakeven) ? 'green' : 'red') : undefined} />
        <Kpi label="Utilidad del mes" value={money(profit)} sub={`margen ${(margin * 100).toFixed(1)} %`} tone={profit >= 0 ? 'green' : 'red'} />
        <Kpi label="Ingresos por ventas" value={money(income)} sub={`planes ${money(d.planSales)} · otros ${money(d.otherSales)}`} />
        <Kpi label="Gastos + costos" value={money(admin + cost)} sub={`inversión aparte ${money(d.ex.inversion)}`} />
        <Kpi label="Flujo de caja (lo que entró)" value={money(d.flow)} sub="incluye adelantos y abonos del mes" />
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <div className="rounded-2xl bg-white p-4 text-sm shadow-sm">
          <h4 className="mb-2 font-semibold">Estado de resultados · {ml(month)}</h4>
          {row('Venta de planes (mensualidades del mes)', d.planSales)}
          {Object.entries(d.byKindSales).map(([k, v]) => row(KS[k] ?? k, v))}
          {row('Ingresos', income, true)}
          {row('Costos (maestros + costos directos)', -cost)}
          <p className="pl-4 text-xs text-slate-500">nómina de maestros {money(d.pay.costo)} · otros costos {money(d.ex.costo)}</p>
          {row('Utilidad bruta', income - cost, true)}
          {row('Gastos administrativos', -admin)}
          <p className="pl-4 text-xs text-slate-500">nómina de staff {money(d.pay.administrativo)} · otros gastos {money(d.ex.administrativo)}</p>
          {row('Utilidad de operación', profit, true, profit >= 0 ? 'text-green-700' : 'text-red-700')}
          {d.ex.inversion > 0 && row('Inversión (no entra en la utilidad)', -d.ex.inversion)}
        </div>
        <div className="space-y-4">
          <div className="rounded-2xl bg-white p-4 text-sm shadow-sm">
            <h4 className="mb-2 font-semibold">Planes</h4>
            <p className="flex justify-between py-1"><span>Planes activos en el mes</span><b>{d.plans}</b></p>
            <p className="flex justify-between py-1"><span>Precio promedio cobrado por plan</span><b>{money(avgPlan)}</b></p>
            <p className="flex justify-between py-1"><span>Gasto administrativo por plan</span><b>{money(adminPerPlan)}</b></p>
            {breakeven > 0 ? (() => { const be = Math.ceil(breakeven); const diff = d.plans - be; return (
              <div className="mt-2 grid grid-cols-3 gap-2 text-center">
                <div className="rounded-xl bg-slate-50 p-2"><p className="text-xs text-slate-500">Punto de equilibrio</p><p className="text-2xl font-semibold">{be}</p><p className="text-[11px] text-slate-500">planes en {ml(month)}</p></div>
                <div className="rounded-xl bg-slate-50 p-2"><p className="text-xs text-slate-500">Planes activos</p><p className="text-2xl font-semibold">{d.plans}</p><p className="text-[11px] text-slate-500">este mes</p></div>
                <div className={`rounded-xl p-2 ${diff >= 0 ? 'bg-green-50 text-green-700' : 'bg-red-50 text-red-700'}`}><p className="text-xs">{diff >= 0 ? 'Sobran' : 'Faltan'}</p>
                  <p className="text-2xl font-semibold">{Math.abs(diff)}</p><p className="text-[11px]">planes</p></div>
              </div>); })() : <p className="text-xs text-slate-400">Sin planes cobrados este mes para calcular el punto de equilibrio.</p>}
            <p className="mt-1 text-[11px] text-slate-500">Punto de equilibrio = (gastos + costos) ÷ precio promedio del plan = {money(admin + cost)} ÷ {money(avgPlan)}</p>
          </div>
          <div className="rounded-2xl bg-white p-4 text-sm shadow-sm">
            <h4 className="mb-2 font-semibold">Gastos por categoría (sin nómina)</h4>
            {d.byCat.map(c => <p key={c.name} className="flex justify-between py-0.5"><span><span className={`mr-2 inline-block h-2 w-2 rounded-full ${c.kind === 'costo' ? 'bg-amber-500' : c.kind === 'inversion' ? 'bg-purple-500' : 'bg-sky-500'}`} />{c.name}</span><span>{money(c.total)}</span></p>)}
            {!d.byCat.length && <p className="text-slate-400">Sin gastos capturados.</p>}
          </div>
        </div>
      </div>
      <p className="text-xs text-slate-500">"Venta de planes" cuenta las mensualidades que corresponden a este mes, aunque se hayan pagado antes (adelantos, pronto pago) o se deban todavía en abonos. "Flujo de caja" es el dinero que entró en el mes, de cualquier mes.</p>
    </div>
  );
}
function Kpi({ label, value, sub, tone }: { label: string; value: string; sub?: string; tone?: 'green' | 'red' }) {
  return <div className="rounded-2xl bg-white p-4 shadow-sm"><p className="text-xs text-slate-500">{label}</p>
    <p className={`text-2xl font-semibold ${tone === 'green' ? 'text-green-700' : tone === 'red' ? 'text-red-700' : ''}`}>{value}</p>{sub && <p className="text-xs text-slate-500">{sub}</p>}</div>;
}

// ---------------------------------------------------------------- Eventos
function Events({ co, events, cats, onChanged }: { co: string; events: Ev[]; cats: Cat[]; onChanged: () => void }) {
  const { can } = useAuth(); const canEdit = can('expenses', 'edit') || can('billing', 'configure');
  const [f, setF] = useState({ name: '', date: '', end_date: '', notes: '' }); const [msg, setMsg] = useState<string | null>(null);
  const [nums, setNums] = useState<Record<string, { inc: number; exp: number; byCat: Record<string, number> }>>({});
  useEffect(() => {
    if (!events.length) return;
    const ids = events.map(e => e.id);
    Promise.all([supabase.from('sale_lines').select('event_id,amount_cents,sales!inner(cancelled_at)').in('event_id', ids).is('sales.cancelled_at', null),
      supabase.from('expenses').select('event_id,amount_cents,category_id').in('event_id', ids).is('cancelled_at', null).eq('status', 'aprobado')]).then(([s, e]) => {
      const out: typeof nums = {};
      for (const id of ids) out[id] = { inc: 0, exp: 0, byCat: {} };
      for (const x of (s.data ?? []) as { event_id: string; amount_cents: number }[]) out[x.event_id].inc += Number(x.amount_cents);
      for (const x of (e.data ?? []) as { event_id: string; amount_cents: number; category_id: string }[]) { out[x.event_id].exp += Number(x.amount_cents); out[x.event_id].byCat[x.category_id] = (out[x.event_id].byCat[x.category_id] ?? 0) + Number(x.amount_cents); }
      setNums(out);
    });
  }, [events]);
  async function add(ev: React.FormEvent) {
    ev.preventDefault(); setMsg(null);
    const { error } = await supabase.from('events').insert({ company_id: co, name: f.name.trim(), date: f.date || null, end_date: f.end_date || null, notes: f.notes.trim() || null });
    if (error) setMsg(error.message); else { setF({ name: '', date: '', end_date: '', notes: '' }); onChanged(); }
  }
  async function close(e: Ev) { await supabase.from('events').update({ is_closed: !e.is_closed }).eq('id', e.id); onChanged(); }
  const [ed, setEd] = useState<{ id: string; name: string; date: string; end_date: string; notes: string } | null>(null);
  const [linking, setLinking] = useState<string | null>(null);
  async function saveEdit(ev: React.FormEvent) {
    ev.preventDefault(); if (!ed) return; setMsg(null);
    if (ed.end_date && ed.date && ed.end_date < ed.date) return setMsg('La fecha final no puede ser antes de la inicial.');
    const { data, error } = await supabase.from('events').update({ name: ed.name.trim(), date: ed.date || null, end_date: ed.end_date || null, notes: ed.notes.trim() || null }).eq('id', ed.id).select('id');
    if (error) return setMsg(error.message); if (!data?.length) return setMsg('No se guardó: sin permiso.');
    setEd(null); onChanged();
  }
  return (
    <div className="space-y-3">
      <div className="grid gap-3 md:grid-cols-2">{events.map(e => { const n = nums[e.id] ?? { inc: 0, exp: 0, byCat: {} }; const p = n.inc - n.exp; return (
        <div key={e.id} className={`space-y-2 rounded-2xl bg-white p-4 shadow-sm ${e.is_closed ? 'opacity-70' : ''}`}>
          <div className="flex items-start gap-2"><div><b>🎪 {e.name}</b><p className="text-xs text-slate-500">{e.date ?? 'sin fecha'}{e.end_date ? ` a ${e.end_date}` : ''}{e.is_closed ? ' · cerrado' : ''}</p></div>
            {canEdit && <span className="ml-auto space-x-3 text-xs"><button className="text-brand" onClick={() => setEd({ id: e.id, name: e.name, date: e.date ?? '', end_date: e.end_date ?? '', notes: e.notes ?? '' })}>Editar</button>
              <button className="text-brand" onClick={() => setLinking(linking === e.id ? null : e.id)}>Ligar ventas</button>
              <button className="text-slate-500" onClick={() => close(e)}>{e.is_closed ? 'Reabrir' : 'Cerrar evento'}</button></span>}</div>
          {linking === e.id && <LinkSales co={co} ev={e} events={events} onDone={() => { onChanged(); }} />}
          {ed?.id === e.id && <form onSubmit={saveEdit} className="grid gap-2 rounded-xl border p-2 sm:grid-cols-3">
            <label className="text-xs sm:col-span-3">Nombre<input required className={`${field} block w-full`} value={ed.name} onChange={x => setEd({ ...ed, name: x.target.value })} /></label>
            <label className="text-xs">Fecha<input type="date" className={`${field} block w-full`} value={ed.date} onChange={x => setEd({ ...ed, date: x.target.value })} /></label>
            <label className="text-xs">Hasta<input type="date" className={`${field} block w-full`} value={ed.end_date} onChange={x => setEd({ ...ed, end_date: x.target.value })} /></label>
            <label className="text-xs">Notas<input className={`${field} block w-full`} value={ed.notes} onChange={x => setEd({ ...ed, notes: x.target.value })} /></label>
            <div className="flex gap-2 sm:col-span-3"><button className={btn}>Guardar</button><button type="button" className="text-sm text-slate-500" onClick={() => setEd(null)}>Cancelar</button></div>
          </form>}
          <div className="grid grid-cols-3 gap-2 text-center text-sm">
            <div className="rounded-xl bg-green-50 p-2"><p className="text-xs text-slate-500">Ingresos</p><b>{money(n.inc)}</b></div>
            <div className="rounded-xl bg-red-50 p-2"><p className="text-xs text-slate-500">Gastos</p><b>{money(n.exp)}</b></div>
            <div className="rounded-xl bg-slate-50 p-2"><p className="text-xs text-slate-500">Utilidad</p><b className={p >= 0 ? 'text-green-700' : 'text-red-700'}>{money(p)}</b>
              {n.inc > 0 && <p className="text-[11px] text-slate-500">{((p / n.inc) * 100).toFixed(0)} %</p>}</div></div>
          {Object.keys(n.byCat).length > 0 && <p className="text-xs text-slate-500">{Object.entries(n.byCat).map(([c, v]) => `${cats.find(x => x.id === c)?.name}: ${money(v)}`).join(' · ')}</p>}
          {e.notes && <p className="text-xs text-slate-600">{e.notes}</p>}
        </div>); })}</div>
      {!events.length && <p className="rounded-2xl border border-dashed bg-white p-4 text-sm text-slate-500">Aún no hay eventos.</p>}
      {canEdit && <form onSubmit={add} className="flex flex-wrap items-end gap-2 rounded-2xl bg-white p-4 shadow-sm">
        <label className="text-xs">Nuevo evento<input required className={`${field} block w-60`} placeholder="Festival navideño 2026" value={f.name} onChange={e => setF({ ...f, name: e.target.value })} /></label>
        <label className="text-xs">Fecha<input type="date" className={`${field} block`} value={f.date} onChange={e => setF({ ...f, date: e.target.value })} /></label>
        <label className="text-xs">Hasta<input type="date" className={`${field} block`} value={f.end_date} onChange={e => setF({ ...f, end_date: e.target.value })} /></label>
        <label className="grow text-xs">Notas<input className={`${field} block w-full`} value={f.notes} onChange={e => setF({ ...f, notes: e.target.value })} /></label>
        <button className={btn}>Crear</button></form>}
      {msg && <p className="rounded bg-red-50 p-2 text-sm text-red-700">{msg}</p>}
      <p className="text-xs text-slate-500">Los ingresos son las ventas ligadas al evento: las de Caja con el evento elegido, las importadas de EVO, o las que ligues después con "Ligar ventas". Los gastos, los registrados ligados al evento.</p>
    </div>
  );
}

// Ligar (o quitar) ventas ya cobradas o importadas a un evento
function LinkSales({ co, ev, events, onDone }: { co: string; ev: Ev; events: Ev[]; onDone: () => void }) {
  interface L { id: string; description: string; amount_cents: number; event_id: string | null; sales: { sold_on: string; customer_name: string | null; folio: number; students: { full_name: string } | null } }
  const back = (d: string, n: number) => new Date(Date.parse(d + 'T12:00:00Z') + n * 86400000).toISOString().slice(0, 10);
  const base = ev.date ?? todayMx();
  const [q, setQ] = useState(ev.name.split(' ')[0]); const [from, setFrom] = useState(back(base, -90)); const [to, setTo] = useState(back(ev.end_date ?? base, 45));
  const [only, setOnly] = useState(true); const [rows, setRows] = useState<L[]>([]); const [sel, setSel] = useState<Set<string>>(new Set()); const [msg, setMsg] = useState<string | null>(null);
  const search = useCallback(async () => {
    setMsg(null); setSel(new Set());
    let r = supabase.from('sale_lines').select('id,description,amount_cents,event_id,sales!inner(company_id,cancelled_at,sold_on,customer_name,folio,students(full_name))')
      .eq('sales.company_id', co).is('sales.cancelled_at', null).gte('sales.sold_on', from).lte('sales.sold_on', to).order('id').limit(500);
    if (q.trim()) r = r.ilike('description', `%${q.trim()}%`);
    if (only) r = r.or(`event_id.is.null,event_id.eq.${ev.id}`);
    const { data, error } = await r; if (error) return setMsg(error.message);
    setRows(((data as unknown as L[]) ?? []).sort((a, b) => a.sales.sold_on.localeCompare(b.sales.sold_on)));
  }, [co, q, from, to, only, ev.id]);
  useEffect(() => { search(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  async function apply(target: string | null) {
    const ids = [...sel]; if (!ids.length) return;
    const { data, error } = await supabase.rpc('set_lines_event', { p_lines: ids, p_event: target });
    if (error) return setMsg(error.message); setMsg(`${data} ventas ${target ? 'ligadas' : 'quitadas'}.`); search(); onDone();
  }
  const toggle = (id: string) => setSel(s => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const selTotal = rows.filter(r => sel.has(r.id)).reduce((n, r) => n + Number(r.amount_cents), 0);
  return (
    <div className="space-y-2 rounded-xl border p-2 text-sm">
      <div className="flex flex-wrap items-end gap-2">
        <label className="text-xs">Concepto contiene<input className={`${field} block w-48`} value={q} onChange={e => setQ(e.target.value)} /></label>
        <label className="text-xs">Del<input type="date" className={`${field} block`} value={from} onChange={e => setFrom(e.target.value)} /></label>
        <label className="text-xs">Al<input type="date" className={`${field} block`} value={to} onChange={e => setTo(e.target.value)} /></label>
        <label className="flex items-center gap-1 text-xs"><input type="checkbox" checked={only} onChange={e => setOnly(e.target.checked)} />Solo sin evento o de este</label>
        <button className="rounded-xl border px-3 py-2 text-xs" onClick={search}>Buscar</button>
      </div>
      <div className="max-h-72 overflow-y-auto">
        <label className="flex items-center gap-2 border-b py-1 text-xs text-slate-500"><input type="checkbox" checked={rows.length > 0 && sel.size === rows.length} onChange={e => setSel(e.target.checked ? new Set(rows.map(r => r.id)) : new Set())} />Seleccionar todas ({rows.length})</label>
        {rows.map(r => <label key={r.id} className="flex items-center gap-2 border-b py-1 text-xs last:border-0">
          <input type="checkbox" checked={sel.has(r.id)} onChange={() => toggle(r.id)} />
          <span className="w-20 shrink-0 text-slate-500">{r.sales.sold_on}</span>
          <span className="flex-1">{r.sales.students?.full_name ?? r.sales.customer_name ?? `Folio ${r.sales.folio}`} · {r.description}</span>
          {r.event_id && <span className={`rounded px-1 ${r.event_id === ev.id ? 'bg-green-100 text-green-700' : 'bg-slate-100'}`}>🎪 {events.find(x => x.id === r.event_id)?.name ?? 'otro'}</span>}
          <span className="w-20 text-right font-medium">{money(r.amount_cents)}</span></label>)}
        {!rows.length && <p className="py-3 text-center text-xs text-slate-400">No hay ventas con ese concepto en esas fechas.</p>}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <button disabled={!sel.size} className={btn} onClick={() => apply(ev.id)}>Ligar {sel.size || ''} a este evento{sel.size ? ` (${money(selTotal)})` : ''}</button>
        <button disabled={!sel.size} className="rounded-xl border px-3 py-2 text-xs text-red-700 disabled:opacity-50" onClick={() => apply(null)}>Quitar de su evento</button>
        {msg && <span className="text-xs text-slate-600">{msg}</span>}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- Utilidad por producto
function ProductProfit({ co, products }: { co: string; products: Prod[] }) {
  const { can, companies, user } = useAuth();
  const canCfg = user?.role === 'director' || can('expenses', 'configure'); const canApply = canCfg || can('expenses', 'authorize');
  const [mes, setMes] = usePersisted<string>('gastos.utilidad.mes', '');   // '' = todo el historial
  const [data, setData] = useState<Record<string, { qty: number; inc: number; cost: number; boughtQty: number }>>({});
  const [splits, setSplits] = useState<Record<string, { company_id: string; pct: number }[]>>({});
  const [apps, setApps] = useState<Record<string, { id: string; applied_name: string | null; created_at: string; detail: Record<string, number> }>>({});
  const [edit, setEdit] = useState<Prod | null>(null); const [n, setN] = useState(0); const [msg, setMsg] = useState<string | null>(null);
  useEffect(() => {
    let sq = supabase.from('sale_lines').select('product_id,qty,amount_cents,sales!inner(company_id,cancelled_at,sold_on)').eq('sales.company_id', co).is('sales.cancelled_at', null).not('product_id', 'is', null);
    if (mes) sq = sq.gte('sales.sold_on', `${mes}-01`).lte('sales.sold_on', lastDay(mes));
    const ids = products.map(p => p.id);
    Promise.all([sq,
      // el costo por pieza sale de todas las compras registradas (no solo las del mes)
      supabase.from('expenses').select('product_id,product_qty,amount_cents').eq('company_id', co).is('cancelled_at', null).eq('status', 'aprobado').not('product_id', 'is', null),
      ids.length ? supabase.from('product_splits').select('product_id,company_id,pct').in('product_id', ids) : Promise.resolve({ data: [] }),
      mes && ids.length ? supabase.from('profit_applications').select('id,product_id,applied_name,created_at,detail').in('product_id', ids).eq('month', `${mes}-01`).is('cancelled_at', null) : Promise.resolve({ data: [] }),
    ]).then(([s, e, sp, pa]) => {
      const out: typeof data = {};
      const g = (id: string) => (out[id] ??= { qty: 0, inc: 0, cost: 0, boughtQty: 0 });
      for (const x of (s.data ?? []) as { product_id: string; qty: number; amount_cents: number }[]) { g(x.product_id).qty += Number(x.qty); g(x.product_id).inc += Number(x.amount_cents); }
      for (const x of (e.data ?? []) as { product_id: string; product_qty: number | null; amount_cents: number }[]) { g(x.product_id).cost += Number(x.amount_cents); g(x.product_id).boughtQty += Number(x.product_qty ?? 0); }
      setData(out);
      const sm: typeof splits = {}; for (const x of (sp.data ?? []) as { product_id: string; company_id: string; pct: number }[]) (sm[x.product_id] ??= []).push({ company_id: x.company_id, pct: Number(x.pct) });
      setSplits(sm);
      const am: typeof apps = {}; for (const x of (pa.data ?? []) as ({ product_id: string } & (typeof apps)[string])[]) am[x.product_id] = x;
      setApps(am);
    });
  }, [co, mes, n, products]);
  const rows = useMemo(() => products.map(p => {
    const d = data[p.id] ?? { qty: 0, inc: 0, cost: 0, boughtQty: 0 };
    const unit = d.boughtQty ? d.cost / d.boughtQty : p.cost_cents ?? null;   // costo por pieza: de las compras registradas o el costo capturado
    const soldCost = unit !== null ? unit * d.qty : null;
    return { p, d, unit, soldCost, profit: soldCost !== null ? d.inc - soldCost : null };
  }).filter(r => r.d.qty || (!mes && r.d.cost)), [products, data, mes]);
  const coName = (id: string) => companies.find(c => c.id === id)?.trade_name ?? '¿?';
  const share = (pid: string, profit: number) => (splits[pid] ?? []).map(x => ({ ...x, amount: Math.round(profit * x.pct / 100) }));
  async function apply(p: Prod, profit: number) {
    const det: Record<string, number> = {}; for (const x of share(p.id, profit)) det[x.company_id] = x.amount;
    const { error } = await supabase.from('profit_applications').insert({ product_id: p.id, month: `${mes}-01`, profit_cents: Math.round(profit), detail: det });
    if (error) setMsg(error.message); else setN(x => x + 1);
  }
  async function unapply(id: string) {
    const r = prompt('¿Por qué se desmarca? (queda en el historial)'); if (!r?.trim()) return;
    const { error } = await supabase.from('profit_applications').update({ cancelled_at: new Date().toISOString(), cancel_reason: r.trim() }).eq('id', id);
    if (error) setMsg(error.message); else setN(x => x + 1);
  }
  const months = useMemo(() => { const out: string[] = []; const d = new Date(`${todayMx().slice(0, 7)}-01T12:00:00Z`); for (let i = 0; i < 18; i++) { out.push(d.toISOString().slice(0, 7)); d.setUTCMonth(d.getUTCMonth() - 1); } return out; }, []);
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <select className={field} value={mes} onChange={e => setMes(e.target.value)}><option value="">Todo el historial</option>{months.map(m => <option key={m} value={m}>{ml(m)}</option>)}</select>
        {!mes && <span className="text-xs text-slate-500">Elige un mes para ver el reparto entre empresas y marcar «ya se aplicó».</span>}
      </div>
      {msg && <p className="rounded bg-red-50 p-2 text-sm text-red-700">{msg}</p>}
      <div className="overflow-x-auto rounded-2xl bg-white shadow-sm"><table className="w-full text-sm">
        <thead className="bg-slate-50 text-left text-xs uppercase text-slate-500"><tr><th className="px-3 py-2">Producto</th><th className="px-3 py-2 text-right">Vendidas</th><th className="px-3 py-2 text-right">Ingresos</th>
          <th className="px-3 py-2 text-right">Compradas</th><th className="px-3 py-2 text-right">Costo por pieza</th><th className="px-3 py-2 text-right">Utilidad de lo vendido</th><th className="px-3 py-2">Reparto entre empresas</th>{mes && <th className="px-3 py-2">¿Ya se aplicó?</th>}</tr></thead>
        <tbody>{rows.map(({ p, d, unit, profit }) => { const sp = splits[p.id] ?? []; const ap = apps[p.id]; return <tr key={p.id} className="border-t align-top">
          <td className="px-3 py-1.5 font-medium">{p.name}</td><td className="px-3 py-1.5 text-right">{d.qty}</td><td className="px-3 py-1.5 text-right">{money(d.inc)}</td>
          <td className="px-3 py-1.5 text-right">{d.boughtQty || '—'}{d.cost ? <span className="block text-xs text-slate-500">{money(d.cost)}</span> : null}</td>
          <td className="px-3 py-1.5 text-right">{unit !== null ? money(unit) : <span className="text-xs text-slate-400">sin costo</span>}</td>
          <td className={`px-3 py-1.5 text-right font-semibold ${profit !== null && profit < 0 ? 'text-red-700' : 'text-green-700'}`}>{profit !== null ? <>{money(profit)}{d.inc ? <span className="block text-xs font-normal">{((profit / d.inc) * 100).toFixed(0)} %</span> : null}</> : '—'}</td>
          <td className="px-3 py-1.5 text-xs">{sp.length ? (ap ? Object.entries(ap.detail) : share(p.id, profit ?? 0).map(x => [x.company_id, x.amount] as [string, number])).map(([cid, amt]) =>
              <span key={cid} className="block">{coName(cid)} <b>{sp.find(x => x.company_id === cid)?.pct ?? '—'} %</b>{profit !== null ? ` · ${money(Number(amt))}` : ''}</span>)
            : <span className="text-slate-400">Todo para esta empresa</span>}
            {canCfg && <button className="mt-0.5 block text-brand underline" onClick={() => setEdit(p)}>{sp.length ? 'Cambiar' : 'Repartir…'}</button>}</td>
          {mes && <td className="px-3 py-1.5 text-xs">{ap ? <span className="text-green-700">✓ Aplicado por {ap.applied_name}<span className="block text-slate-500">{new Date(ap.created_at).toLocaleDateString('es-MX')}</span>
              {canApply && <button className="text-slate-500 underline" onClick={() => unapply(ap.id)}>Desmarcar</button>}</span>
            : canApply && profit !== null ? <button className="rounded-lg border px-2 py-1 hover:bg-slate-50" onClick={() => apply(p, profit)}>☐ Marcar como aplicado</button> : <span className="text-amber-700">Pendiente</span>}</td>}
        </tr>; })}
          {!rows.length && <tr><td colSpan={mes ? 8 : 7} className="px-3 py-6 text-center text-slate-400">{mes ? 'No hubo ventas de productos en ese mes.' : 'Todavía no hay ventas ni compras de productos.'}</td></tr>}</tbody></table></div>
      <p className="text-xs text-slate-500">Ejemplo: compras 10 camisas en $250 (gasto ligado al producto, 10 piezas) → $25 por pieza; vendes 10 a $50 → $500 de ingreso, $250 de costo, utilidad $250 (50 %). Si no hay compras registradas, se usa el costo capturado en el producto.
        Con «Repartir…» decides qué porcentaje de la utilidad de cada producto le toca a cada empresa; al marcar «ya se aplicó» se guarda cuánto le tocó a cada una ese mes (con quién y cuándo), aunque después cambies los porcentajes.</p>
      {edit && <SplitEditor p={edit} current={splits[edit.id] ?? []} onClose={() => setEdit(null)} onDone={() => { setEdit(null); setN(x => x + 1); }} />}
    </div>
  );
}

function SplitEditor({ p, current, onClose, onDone }: { p: Prod; current: { company_id: string; pct: number }[]; onClose: () => void; onDone: () => void }) {
  const { companies } = useAuth();
  const [v, setV] = useState<Record<string, string>>(() => Object.fromEntries(current.map(x => [x.company_id, String(x.pct)])));
  const [msg, setMsg] = useState<string | null>(null); const [busy, setBusy] = useState(false);
  const sum = Object.values(v).reduce((s, x) => s + (Number(x) || 0), 0);
  async function save() {
    const rows = Object.entries(v).filter(([, x]) => Number(x) > 0).map(([company_id, x]) => ({ product_id: p.id, company_id, pct: Number(x) }));
    if (rows.length && Math.abs(sum - 100) > 0.01) return setMsg('Los porcentajes deben sumar 100 %.');
    setBusy(true);
    const d = await supabase.from('product_splits').delete().eq('product_id', p.id);
    const r = d.error ? d : rows.length ? await supabase.from('product_splits').insert(rows) : d;
    setBusy(false); if (r.error) setMsg(r.error.message); else onDone();
  }
  return (
    <Modal title={`Reparto de la utilidad: ${p.name}`} onClose={onClose}>
      <p className="text-sm text-slate-600">¿Qué porcentaje de la utilidad le toca a cada empresa? Deja todo vacío para que se quede completa en la empresa que lo vende.</p>
      <div className="space-y-1">{companies.map(c => <label key={c.id} className="flex items-center gap-2 text-sm"><span className="flex-1">{c.trade_name}</span>
        <input type="number" min={0} max={100} step="0.01" className={`${field} w-24 text-right`} value={v[c.id] ?? ''} onChange={e => setV({ ...v, [c.id]: e.target.value })} /> %</label>)}</div>
      <p className={`text-sm font-medium ${sum === 0 || Math.abs(sum - 100) < 0.01 ? 'text-green-700' : 'text-red-700'}`}>Suma: {sum} %</p>
      {msg && <p className="rounded bg-red-50 p-2 text-sm text-red-700">{msg}</p>}
      <button className={btn} disabled={busy} onClick={save}>Guardar reparto</button>
    </Modal>
  );
}

// ---------------------------------------------------------------- Configuración (engrane)
function Categories({ co, cats, onChanged }: { co: string; cats: Cat[]; onChanged: () => void }) {
  const [f, setF] = useState({ name: '', kind: 'administrativo' }); const [msg, setMsg] = useState<string | null>(null);
  async function add(ev: React.FormEvent) {
    ev.preventDefault(); const { error } = await supabase.from('expense_categories').insert({ company_id: co, name: f.name.trim(), kind: f.kind, sort: cats.length + 1 });
    if (error) setMsg(error.message.includes('ec_name') ? 'Ya existe esa categoría.' : error.message); else { setF({ ...f, name: '' }); onChanged(); }
  }
  async function patch(c: Cat, v: Partial<Cat>) { const { error } = await supabase.from('expense_categories').update(v).eq('id', c.id); if (error) setMsg(error.message); else onChanged(); }
  return (
    <div className="space-y-3">
      <div className="grid gap-3 md:grid-cols-3">{Object.entries(KIND).map(([k, v]) => <div key={k} className="rounded-2xl bg-white p-4 shadow-sm">
        <h4 className="mb-2 text-sm font-semibold">{v.l}</h4>
        {cats.filter(c => c.kind === k).map(c => <div key={c.id} className="flex items-center gap-2 py-0.5 text-sm">
          <input key={c.name} className={`flex-1 rounded-lg border border-transparent px-1 hover:border-slate-200 ${c.is_active ? '' : 'text-slate-400 line-through'}`} defaultValue={c.name} onBlur={e => e.target.value.trim() && e.target.value !== c.name && patch(c, { name: e.target.value.trim() })} />
          <select className="rounded border px-1 text-xs" value={c.kind} onChange={e => patch(c, { kind: e.target.value })}>{Object.entries(KIND).map(([kk, vv]) => <option key={kk} value={kk}>{vv.l}</option>)}</select>
          <input type="checkbox" checked={c.is_active} onChange={e => patch(c, { is_active: e.target.checked })} title="Activa" /></div>)}
      </div>)}</div>
      <form onSubmit={add} className="flex flex-wrap items-end gap-2 rounded-2xl bg-white p-4 shadow-sm">
        <label className="text-xs">Nueva categoría<input required className={`${field} block w-60`} value={f.name} onChange={e => setF({ ...f, name: e.target.value })} /></label>
        <label className="text-xs">Tipo<select className={`${field} block`} value={f.kind} onChange={e => setF({ ...f, kind: e.target.value })}>{Object.entries(KIND).map(([k, v]) => <option key={k} value={k}>{v.l}</option>)}</select></label>
        <button className={btn}>Agregar</button></form>
      {msg && <p className="rounded bg-red-50 p-2 text-sm text-red-700">{msg}</p>}
      <p className="text-xs text-slate-500"><b>Costo</b>: lo que cuesta dar el servicio o vender (maestros, material, mercancía). <b>Gasto administrativo</b>: lo que cuesta operar (renta, luz, staff). <b>Inversión</b>: compras grandes que duran (aparatos, remodelación); no entra en la utilidad del mes.</p>
    </div>
  );
}

function Recurring({ co, cats }: { co: string; cats: Cat[] }) {
  interface R { id: string; category_id: string; description: string; amount_cents: number; day: number; from_month: string; to_month: string | null; is_active: boolean }
  const [rows, setRows] = useState<R[]>([]); const [msg, setMsg] = useState<string | null>(null);
  const [f, setF] = useState({ category_id: '', description: '', amount: '', day: '1', from: todayMx().slice(0, 7) });
  const load = useCallback(async () => { const r = await supabase.from('recurring_expenses').select('*').eq('company_id', co).order('day'); setRows((r.data as R[]) ?? []); }, [co]);
  useEffect(() => { load(); }, [load]);
  async function add(ev: React.FormEvent) {
    ev.preventDefault(); setMsg(null);
    const { error } = await supabase.from('recurring_expenses').insert({ company_id: co, category_id: f.category_id, description: f.description.trim(), amount_cents: toCents(f.amount), day: +f.day, from_month: `${f.from}-01` });
    if (error) setMsg(error.message); else { setF({ ...f, description: '', amount: '' }); load(); }
  }
  async function patch(r: R, v: Partial<R>) { const { error } = await supabase.from('recurring_expenses').update(v).eq('id', r.id); if (error) setMsg(error.message); else load(); }
  return (
    <div className="space-y-3">
      <div className="overflow-x-auto rounded-2xl bg-white shadow-sm"><table className="w-full text-sm">
        <thead className="bg-slate-50 text-left text-xs uppercase text-slate-500"><tr><th className="px-3 py-2">Gasto fijo</th><th className="px-3 py-2">Categoría</th><th className="px-3 py-2">Día</th><th className="px-3 py-2">Desde</th>
          <th className="px-3 py-2 text-right">Monto</th><th className="px-3 py-2">Activo</th></tr></thead>
        <tbody>{rows.map(r => <tr key={r.id} className={`border-t ${r.is_active ? '' : 'text-slate-400'}`}>
          <td className="px-3 py-1.5">{r.description}</td><td className="px-3 py-1.5">{cats.find(c => c.id === r.category_id)?.name}</td><td className="px-3 py-1.5">{r.day}</td>
          <td className="px-3 py-1.5">{r.from_month.slice(0, 7)}</td>
          <td className="px-3 py-1.5 text-right"><input key={r.amount_cents} className="w-28 rounded border px-2 py-1 text-right" defaultValue={(r.amount_cents / 100).toFixed(2)}
            onBlur={e => toCents(e.target.value) !== r.amount_cents && toCents(e.target.value) > 0 && patch(r, { amount_cents: toCents(e.target.value) })} /></td>
          <td className="px-3 py-1.5"><input type="checkbox" checked={r.is_active} onChange={e => patch(r, { is_active: e.target.checked })} /></td></tr>)}
          {!rows.length && <tr><td colSpan={6} className="px-3 py-6 text-center text-slate-400">Sin gastos fijos.</td></tr>}</tbody></table></div>
      <form onSubmit={add} className="flex flex-wrap items-end gap-2 rounded-2xl bg-white p-4 shadow-sm">
        <label className="text-xs">Categoría<select required className={`${field} block`} value={f.category_id} onChange={e => setF({ ...f, category_id: e.target.value })}><option value="">Elige…</option>
          {cats.filter(c => c.is_active).map(c => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
        <label className="text-xs">Descripción<input required className={`${field} block w-56`} placeholder="Renta Viñedos" value={f.description} onChange={e => setF({ ...f, description: e.target.value })} /></label>
        <label className="text-xs">Monto mensual<input required className={`${field} block w-28`} value={f.amount} onChange={e => setF({ ...f, amount: e.target.value })} /></label>
        <label className="text-xs">Día<input type="number" min={1} max={28} className={`${field} block w-16`} value={f.day} onChange={e => setF({ ...f, day: e.target.value })} /></label>
        <label className="text-xs">Desde<input type="month" className={`${field} block`} value={f.from} onChange={e => setF({ ...f, from: e.target.value })} /></label>
        <button className={btn}>Agregar</button></form>
      {msg && <p className="rounded bg-red-50 p-2 text-sm text-red-700">{msg}</p>}
      <p className="text-xs text-slate-500">Cada mes se registran solos al abrir Gastos de ese mes. Si un mes cambia el monto (ej. la luz), cancela el automático de ese mes y registra el real; cambiar el monto aquí aplica de los meses siguientes.</p>
    </div>
  );
}

function DeptKinds({ co }: { co: string }) {
  const [rows, setRows] = useState<{ id: string; name: string; expense_kind: string }[]>([]);
  const load = useCallback(async () => { const r = await supabase.from('departments').select('id,name,expense_kind').eq('company_id', co).order('name'); setRows(r.data ?? []); }, [co]);
  useEffect(() => { load(); }, [load]);
  async function set(id: string, k: string) { await supabase.from('departments').update({ expense_kind: k }).eq('id', id); load(); }
  return (
    <div className="space-y-2">
      <div className="rounded-2xl bg-white p-4 shadow-sm">{rows.map(r => <div key={r.id} className="flex items-center gap-3 border-b py-2 text-sm last:border-0">
        <span className="flex-1">{r.name}</span>
        <div className="inline-flex overflow-hidden rounded-lg border">{[['costo', 'Costo (da clases)'], ['administrativo', 'Gasto administrativo']].map(([k, l]) =>
          <button key={k} onClick={() => set(r.id, k)} className={`px-3 py-1 text-xs ${r.expense_kind === k ? 'bg-brand text-white' : ''}`}>{l}</button>)}</div></div>)}</div>
      <p className="text-xs text-slate-500">La nómina de los departamentos que dan clases (coaches, maestros) cuenta como costo; la del staff (recepción, limpieza, dirección) como gasto administrativo.</p>
    </div>
  );
}
