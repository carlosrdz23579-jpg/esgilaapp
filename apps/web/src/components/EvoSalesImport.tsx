import { useEffect, useMemo, useState } from 'react';
import { supabase } from '../lib/supabase';
import { formatMXN } from '../lib/money';
import { parseEvoCaja, suggestPlan, planFromEvo, serviceKind, eventNameFrom, eventDateFrom, eventFamily, nextEvent, type EvoCaja } from '@domain/evo-caja';

// Importar el reporte de CAJA de EVO: cada venta con sus cobros. Crea las cuentas que falten con su código de EVO.
const field = 'rounded-lg border border-slate-200 px-2 py-1 text-sm';
const money = (c: number) => formatMXN(Math.round(c));
interface Plan { id: string; discipline: string; name: string; hours_per_week: number | null }
interface Prod { id: string; name: string }
interface Ev { id: string; name: string; date: string | null }
interface Map_ { target: string; plan_id: string | null; product_id: string | null; event_id: string | null; event_new?: string | null; event_auto?: string | null }
const TARGETS: [string, string][] = [['plan', 'Plan (mensualidad)'], ['anualidad', 'Anualidad'], ['producto', 'Producto'], ['evento', 'Evento'], ['otro', 'Otro (recargo, cambio de plan, etc.)']];

// NEW = "agregar al catálogo" al importar (plan, producto o evento que todavía no existe)
const NEW = '__new';
const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
function guess(kind: string, name: string, plans: Plan[], prods: Prod[], events: Ev[]): Map_ {
  const none = { plan_id: null, product_id: null, event_id: null };
  if (kind === 'contrato') {
    const np = planFromEvo(name);
    const found = suggestPlan(name, plans) ?? plans.find(p => same(p.discipline, np.discipline) && same(p.name, np.name));
    return { ...none, target: 'plan', plan_id: found?.id ?? NEW };
  }
  const e = events.find(x => same(x.name, name)); if (e) return { ...none, target: 'evento', event_id: e.id };
  const k = serviceKind(name);
  const p = prods.find(x => same(x.name, name));
  if (p || k.target === 'producto') {
    // un producto puede ser parte de un evento (boletos y vestuario del festival): se liga para la utilidad del evento
    // concepto general sin fecha ("Leotardo y moño Intramurales"): cada venta va al evento de ese tipo que sigue a su fecha
    const fam = eventFamily(name);
    if (fam && !eventDateFrom(name, 2000) && !/\d{4}/.test(name)) return { ...none, target: 'producto', product_id: p?.id ?? NEW, event_auto: fam };
    const evName = eventNameFrom(name); const ev = evName ? events.find(x => same(x.name, evName)) : undefined;
    return { ...none, target: 'producto', product_id: p?.id ?? NEW, event_id: ev?.id ?? (evName ? NEW : null), event_new: ev ? null : evName };
  }
  return { ...none, target: k.target, event_id: k.target === 'evento' ? NEW : null };
}

export default function EvoSalesImport({ co }: { co: string }) {
  const [rep, setRep] = useState<EvoCaja | null>(null); const [file, setFile] = useState(''); const [msg, setMsg] = useState<string | null>(null);
  const [plans, setPlans] = useState<Plan[]>([]); const [prods, setProds] = useState<Prod[]>([]); const [events, setEvents] = useState<Ev[]>([]);
  const [map, setMap] = useState<Record<string, Map_>>({}); const [known, setKnown] = useState<Set<string>>(new Set());
  const [grace, setGrace] = useState(30);
  // (el margen de arriba: días después del evento que todavía cuentan para él)
  const [busy, setBusy] = useState<string | null>(null); const [result, setResult] = useState<{ sales: number; new_students: number; payments: number; skipped: number; warnings: string[] } | null>(null);
  useEffect(() => {
    Promise.all([supabase.from('plans').select('id,discipline,name,hours_per_week').eq('company_id', co).order('discipline').order('name'),
      supabase.from('products').select('id,name').eq('company_id', co).is('deleted_at', null).order('name'),
      supabase.from('events').select('id,name,date').eq('company_id', co).order('date', { ascending: false }),
      supabase.from('evo_concepts').select('*').eq('company_id', co)]).then(([p, pr, e, m]) => {
      setPlans((p.data as Plan[]) ?? []); setProds((pr.data as Prod[]) ?? []); setEvents((e.data as Ev[]) ?? []);
      const saved: Record<string, Map_> = {}; for (const x of (m.data ?? []) as (Map_ & { description: string })[]) saved[x.description] = x;
      setMap(saved); setKnown(new Set(Object.keys(saved)));
    });
  }, [co]);

  async function read(files: File[]) {
    setMsg(null); setRep(null); setResult(null); setFile(files.map(f => f.name).join(', '));
    try {
      const XLSX = await import('xlsx');
      const rows: Record<string, unknown>[] = [];
      for (const f of files) {
        const wb = XLSX.read(await f.arrayBuffer());
        const sh = wb.Sheets['CAIXA'] ?? wb.Sheets[wb.SheetNames[0]];
        rows.push(...XLSX.utils.sheet_to_json<Record<string, unknown>>(sh, { raw: false, defval: null }));
      }
      const r = parseEvoCaja(rows);
      if (!r.sales.length) return setMsg(r.warnings[0] ?? 'No encontré ventas en el archivo. ¿Es el reporte de caja de EVO?');
      setRep(r);
      setMap(m => { const out = { ...m }; for (const s of r.sales) if (!out[s.description]) out[s.description] = guess(s.kind, s.description, plans, prods, events); return out; });
    } catch (e) { setMsg(`No pude leer el archivo: ${(e as Error).message}`); }
  }

  const concepts = useMemo(() => {
    if (!rep) return [];
    const g = new Map<string, { kind: string; n: number; total: number; pieces: number; first: string; last: string }>();
    for (const s of rep.sales) {
      const x = g.get(s.description) ?? { kind: s.kind, n: 0, total: 0, pieces: 0, first: s.sold_at, last: s.sold_at };
      x.n++; x.total += s.total_cents; x.pieces += Math.max(1, s.months.length || s.qty); if (s.sold_at < x.first) x.first = s.sold_at; if (s.sold_at > x.last) x.last = s.sold_at; g.set(s.description, x);
    }
    return [...g.entries()].sort((a, b) => (a[1].kind === b[1].kind ? b[1].n - a[1].n : a[1].kind === 'contrato' ? -1 : 1));
  }, [rep]);
  const tot = rep ? { total: rep.sales.reduce((n, s) => n + s.total_cents, 0), paid: rep.sales.reduce((n, s) => n + s.paid_cents, 0), owed: rep.sales.reduce((n, s) => n + s.owed_cents, 0),
    clients: new Set(rep.sales.map(s => s.client_id)).size } : null;
  const byMethod = rep ? rep.sales.flatMap(s => s.payments).reduce<Record<string, number>>((m, p) => ({ ...m, [p.method]: (m[p.method] ?? 0) + p.amount_cents }), {}) : {};
  const set = (d: string, v: Partial<Map_>) => setMap(m => {
    const cur = { ...m[d], ...v };
    // al cambiar el tipo, si no hay uno existente elegido, se propone agregarlo al catálogo
    if (v.target === 'plan' && !cur.plan_id) cur.plan_id = NEW;
    if (v.target === 'producto' && !cur.product_id) cur.product_id = NEW;
    if (v.target === 'evento' && !cur.event_id) cur.event_id = NEW;
    return { ...m, [d]: cur };
  });
  const toCreate = concepts.filter(([d]) => { const m = map[d]; return m && ((m.target === 'plan' && m.plan_id === NEW) || (m.target === 'producto' && (m.product_id === NEW || m.event_id === NEW)) || (m.target === 'evento' && m.event_id === NEW)); });

  // Agrega al catálogo lo que no existe: planes (con su disciplina y horas), productos (con su precio promedio) y eventos.
  async function createMissing(): Promise<{ map: Record<string, Map_>; events: Ev[] } | string> {
    const out = { ...map };
    const hp = await supabase.from('hour_prices').select('hours,price_cents').eq('company_id', co);
    const tableHours = new Set(((hp.data ?? []) as { hours: number; price_cents: number | null }[]).filter(x => x.price_cents !== null).map(x => Number(x.hours)));
    let newPlans = [...plans], newProds = [...prods], newEvents = [...events];
    for (const [d, x] of toCreate) {
      const m = { ...out[d] };
      const unit = Math.round(x.total / Math.max(1, x.pieces));
      if (m.target === 'plan') {
        const np = planFromEvo(d);
        let pl = newPlans.find(p => same(p.discipline, np.discipline) && same(p.name, np.name));
        if (!pl) {
          const useTable = np.hours !== null && tableHours.has(np.hours);
          const r = await supabase.from('plans').insert({ company_id: co, discipline: np.discipline, name: np.name, hours_per_week: np.hours, use_table: useTable,
            sort: newPlans.filter(p => same(p.discipline, np.discipline)).length + 1 }).select('id,discipline,name,hours_per_week').single();
          if (r.error) return `Plan "${d}": ${r.error.message}`;
          pl = r.data as Plan; newPlans = [...newPlans, pl];
          if (!useTable) { const r2 = await supabase.from('plan_prices').insert({ plan_id: pl.id, effective_month: `${x.last.slice(0, 7)}-01`, price_cents: unit }); if (r2.error) return `Precio de "${d}": ${r2.error.message}`; }
        }
        m.plan_id = pl.id;
      } else if (m.target === 'producto') {
        if (m.event_id === NEW && m.event_new) {
          let ev = newEvents.find(e => same(e.name, m.event_new!));
          if (!ev) {
            const r = await supabase.from('events').insert({ company_id: co, name: m.event_new, date: eventDateFrom(m.event_new, +x.first.slice(0, 4)) ?? x.last.slice(0, 10), notes: 'Creado al importar de EVO' }).select('id,name,date').single();
            if (r.error) return `Evento "${m.event_new}": ${r.error.message}`;
            ev = r.data as Ev; newEvents = [...newEvents, ev];
          }
          m.event_id = ev.id;
        }
        let pr = m.product_id !== NEW ? newProds.find(p => p.id === m.product_id) : newProds.find(p => same(p.name, d));
        if (!pr) {
          const r = await supabase.from('products').insert({ company_id: co, name: d, category: serviceKind(d).category ?? 'servicio', price_cents: unit }).select('id,name').single();
          if (r.error) return `Producto "${d}": ${r.error.message}`;
          pr = r.data as Prod; newProds = [...newProds, pr];
        }
        m.product_id = pr.id;
      } else if (m.target === 'evento') {
        let ev = newEvents.find(e => same(e.name, d));
        if (!ev) {
          const r = await supabase.from('events').insert({ company_id: co, name: d, date: eventDateFrom(d, +x.first.slice(0, 4)) ?? x.last.slice(0, 10), notes: 'Creado al importar de EVO' }).select('id,name,date').single();
          if (r.error) return `Evento "${d}": ${r.error.message}`;
          ev = r.data as Ev; newEvents = [...newEvents, ev];
        }
        m.event_id = ev.id;
      }
      out[d] = m;
    }
    setPlans(newPlans); setProds(newProds); setEvents(newEvents); setMap(out);
    return { map: out, events: newEvents };
  }
  const missing = concepts.filter(([d]) => { const m = map[d]; return !m || (m.target === 'producto' && !m.product_id) || (m.target === 'evento' && !m.event_id); });


  async function run() {
    if (!rep) return;
    if (!confirm(`Se importarán ${rep.sales.length} ventas (${money(tot!.total)}, cobrado ${money(tot!.paid)}, adeudo ${money(tot!.owed)}).${toCreate.length ? ` Antes se agregan ${toCreate.length} planes, productos o eventos nuevos al catálogo.` : ''} Las ventas que ya se importaron antes no se duplican; solo se agregan sus cobros nuevos. ¿Continuar?`)) return;
    setMsg(null); setBusy('Agregando al catálogo lo que falta…');
    const made = await createMissing();
    if (typeof made === 'string') { setBusy(null); return setMsg(made); }
    const created = made.map;
    // Conceptos generales (p. ej. leotardos de intramurales): cada venta al evento de ese tipo que sigue a su fecha
    let unlinked = 0;
    const evFor = (s: EvoCaja['sales'][number]) => {
      const fam = created[s.description]?.event_auto; if (!fam) return undefined;
      const ev = nextEvent(fam, s.sold_at.slice(0, 10), made.events, grace); if (!ev) unlinked++;
      return ev?.id;
    };
    setBusy('Guardando conceptos…');
    const fx = (v: string | null) => (v === NEW ? null : v);
    const { error: e1 } = await supabase.from('evo_concepts').upsert(concepts.map(([d]) => ({ company_id: co, description: d, target: created[d].target,
      plan_id: created[d].target === 'plan' ? fx(created[d].plan_id) : null, product_id: created[d].target === 'producto' ? fx(created[d].product_id) : null,
      event_id: ['evento', 'producto'].includes(created[d].target) && !created[d].event_auto ? fx(created[d].event_id) : null,
      event_auto: created[d].target === 'producto' ? created[d].event_auto ?? null : null, updated_at: new Date().toISOString() })), { onConflict: 'company_id,description' });
    if (e1) { setBusy(null); return setMsg(e1.message); }
    const acc = { sales: 0, new_students: 0, payments: 0, skipped: 0, warnings: [...rep.warnings] };
    const B = 150;
    for (let i = 0; i < rep.sales.length; i += B) {
      setBusy(`Importando ${Math.min(i + B, rep.sales.length)} de ${rep.sales.length}…`);
      const batch = rep.sales.slice(i, i + B).map(full => { const { paid_cents: _p, owed_cents: _o, ...s } = full; return { ...s, event_id: evFor(full) }; });   // early_discount_cents va incluido
      const { data, error } = await supabase.rpc('import_evo_sales', { p_company: co, p_rows: batch });
      if (error) { setBusy(null); setResult(acc); return setMsg(`Se detuvo en la venta ${i + 1}: ${error.message}. Lo anterior ya quedó guardado; puedes volver a subir el archivo y seguirá donde se quedó.`); }
      const d = data as typeof acc; acc.sales += d.sales; acc.new_students += d.new_students; acc.payments += d.payments; acc.skipped += d.skipped; acc.warnings.push(...d.warnings);
    }
    if (unlinked) acc.warnings.unshift(`${unlinked} ventas de conceptos generales (p. ej. leotardos de intramurales) son posteriores al último evento de ese tipo y quedaron sin evento.`);
    setBusy(null); setResult(acc); setKnown(new Set(concepts.map(([d]) => d)));
  }

  return (
    <div className="space-y-4">
      <div className="space-y-2 rounded-2xl bg-white p-4 shadow-sm">
        <h3 className="font-semibold">Importar historial de caja de EVO</h3>
        <p className="text-sm text-slate-600">En EVO: <b>Caja</b> → elige el rango de fechas → exportar a Excel. Puedes subir varios archivos (meses o sucursal) a la vez, y volver a subir uno más grande después: no se duplica nada.</p>
        <input type="file" multiple accept=".xls,.xlsx,.csv" onChange={e => e.target.files?.length && read([...e.target.files])} />
        <ul className="list-disc pl-5 text-xs text-slate-500">
          <li>Cada venta se liga a la alumna por su <b>código de EVO</b>; si no existe, se crea su cuenta (sin plan). Al importar después una lista de EVO, cae en la misma cuenta.</li>
          <li>"Crédito de venta" y "Saldo deudor" quedan como <b>adeudo</b>; aparecen en Adeudos y en el estado de cuenta.</li>
          <li>Los cobros cuentan en el día en que se hicieron (reportes y flujo de ese mes), no en la caja de hoy.</li>
          <li>EVO deja el <b>5 % de pronto pago</b> de una mensualidad como "Crédito de venta": eso se toma como descuento, no como adeudo.</li>
        </ul>
        <EvoDebtReview co={co} />
      </div>
      {msg && <p className="rounded bg-red-50 p-2 text-sm text-red-700">{msg}</p>}
      {rep && tot && <>
        <div className="grid gap-3 sm:grid-cols-4">
          <div className="rounded-2xl bg-white p-3 shadow-sm"><p className="text-xs text-slate-500">Ventas · {rep.from} a {rep.to}</p><p className="text-xl font-semibold">{rep.sales.length}</p><p className="text-xs text-slate-500">{tot.clients} clientes · {file}</p></div>
          <div className="rounded-2xl bg-white p-3 shadow-sm"><p className="text-xs text-slate-500">Vendido</p><p className="text-xl font-semibold">{money(tot.total)}</p></div>
          <div className="rounded-2xl bg-white p-3 shadow-sm"><p className="text-xs text-slate-500">Cobrado (entró)</p><p className="text-xl font-semibold text-green-700">{money(tot.paid)}</p>
            <p className="text-xs text-slate-500">{Object.entries(byMethod).map(([k, v]) => `${k} ${money(v)}`).join(' · ')}</p></div>
          <div className="rounded-2xl bg-white p-3 shadow-sm"><p className="text-xs text-slate-500">Adeudo</p><p className="text-xl font-semibold text-red-700">{money(tot.owed)}</p>
            {rep.sales.some(x => x.early_discount_cents) && <p className="text-xs text-slate-500">sin contar {rep.sales.filter(x => x.early_discount_cents).length} pronto pagos ({money(rep.sales.reduce((n, x) => n + x.early_discount_cents, 0))}) que se toman como descuento</p>}</div>
        </div>
        <div className="rounded-2xl bg-white p-4 shadow-sm">
          <h4 className="mb-1 text-sm font-semibold">¿A qué corresponde cada concepto de EVO?</h4>
          {concepts.some(([d]) => map[d]?.event_auto) && <p className="mb-2 rounded-lg bg-slate-50 p-2 text-xs">🎪 Conceptos generales (leotardos de intramurales): cada venta va al evento siguiente a su fecha, y lo pagado hasta
            <select className={`${field} mx-1`} value={grace} onChange={e => setGrace(+e.target.value)}>{[0, 15, 30, 45].map(n => <option key={n} value={n}>{n}</option>)}</select>
            días <b>después</b> de un evento todavía cuenta para ese evento.</p>}
          <p className="mb-2 text-xs text-slate-500">Los contratos se ligan al plan (por horas y disciplina). Lo que no existe se marca <span className="rounded bg-green-50 px-1 text-green-700">➕ Agregar</span> y se da de alta al importar: los planes con su disciplina y horas (precio de la tabla por horas, o el promedio que se cobró), los productos con el precio promedio y los eventos con su fecha. Lo que elijas se recuerda para la próxima importación.{toCreate.length ? ` Se agregarán ${toCreate.length}.` : ''}{missing.length ? ` Faltan ${missing.length} por definir.` : ''}</p>
          <div className="max-h-[28rem] overflow-y-auto"><table className="w-full text-sm">
            <thead className="sticky top-0 bg-slate-50 text-left text-xs uppercase text-slate-500"><tr><th className="px-2 py-1">Concepto en EVO</th><th className="px-2 py-1 text-right">Ventas</th><th className="px-2 py-1">Es</th><th className="px-2 py-1">Cuál</th></tr></thead>
            <tbody>{concepts.map(([d, x]) => { const m = map[d] ?? { target: 'otro', plan_id: null, product_id: null, event_id: null }; return (
              <tr key={d} className={`border-t ${missing.some(y => y[0] === d) ? 'bg-amber-50' : ''}`}>
                <td className="px-2 py-1">{x.kind === 'contrato' ? '📄 ' : ''}{d}{known.has(d) && <span className="ml-1 text-[11px] text-slate-400">(guardado)</span>}</td>
                <td className="px-2 py-1 text-right text-xs">{x.n}<span className="block text-slate-400">{money(x.total)}</span></td>
                <td className="px-2 py-1"><select className={field} value={m.target} onChange={e => set(d, { target: e.target.value })}>{TARGETS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></td>
                <td className="px-2 py-1">
                  {m.target === 'plan' && <select className={`${field} ${m.plan_id === NEW ? 'border-green-400 bg-green-50' : ''}`} value={m.plan_id ?? ''} onChange={e => set(d, { plan_id: e.target.value || null })}>
                    <option value={NEW}>➕ Agregar plan: {planFromEvo(d).discipline} · {planFromEvo(d).name}</option><option value="">— sin ligar a un plan —</option>
                    {plans.map(p => <option key={p.id} value={p.id}>{p.discipline} · {p.name}</option>)}</select>}
                  {m.target === 'producto' && <select className={`${field} ${m.product_id === NEW ? 'border-green-400 bg-green-50' : ''}`} value={m.product_id ?? ''} onChange={e => set(d, { product_id: e.target.value || null })}>
                    <option value={NEW}>➕ Agregar producto ({money(x.total / Math.max(1, x.pieces))} c/u)</option>
                    {prods.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select>}
                  {m.target === 'producto' && <select title="¿Es parte de un evento?" className={`${field} mt-1 block ${m.event_id === NEW || m.event_auto ? 'border-green-400 bg-green-50' : ''}`} value={m.event_auto ? `auto:${m.event_auto}` : m.event_id ?? ''}
                    onChange={e => { const v = e.target.value; set(d, v.startsWith('auto:') ? { event_auto: v.slice(5), event_id: null, event_new: null } : v.startsWith('new:') ? { event_id: NEW, event_new: v.slice(4), event_auto: null } : { event_id: v || null, event_new: null, event_auto: null }); }}>
                    <option value="">Sin evento</option>
                    {eventFamily(d) && <option value={`auto:${eventFamily(d)}`}>🎪 Cada venta al {eventFamily(d)} siguiente a su fecha</option>}
                    {(() => { const nm = m.event_new ?? eventNameFrom(d); return nm && !events.some(e => same(e.name, nm)) ? <option value={m.event_id === NEW ? NEW : `new:${nm}`}>🎪 ➕ Parte de: {nm} (nuevo)</option> : null; })()}
                    {events.map(p => <option key={p.id} value={p.id}>🎪 Parte de: {p.name}</option>)}</select>}
                  {m.target === 'evento' && <select className={`${field} ${m.event_id === NEW ? 'border-green-400 bg-green-50' : ''}`} value={m.event_id ?? ''} onChange={e => set(d, { event_id: e.target.value || null })}>
                    <option value={NEW}>➕ Agregar evento</option>{events.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select>}
                </td></tr>); })}</tbody></table></div>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <button disabled={!!busy || missing.length > 0} className="rounded-xl bg-brand px-4 py-2 text-sm font-medium text-white disabled:opacity-50" onClick={run}>Importar {rep.sales.length} ventas</button>
          {busy && <span className="text-sm text-slate-500">{busy}</span>}
          {missing.length > 0 && <span className="text-xs text-amber-700">Elige el producto o evento de los renglones en amarillo.</span>}
        </div>
      </>}
      {result && <div className="space-y-1 rounded-2xl bg-green-50 p-4 text-sm text-green-800">
        <p><b>Listo.</b> {result.sales} ventas nuevas · {result.payments} cobros · {result.new_students} cuentas nuevas creadas con su código de EVO{result.skipped ? ` · ${result.skipped} cobros ya estaban` : ''}.</p>
        {result.warnings.length > 0 && <details className="text-xs text-amber-800"><summary>{result.warnings.length} avisos</summary>{result.warnings.map((w, i) => <p key={i}>{w}</p>)}</details>}
      </div>}
    </div>
  );
}

/** Adeudos de mensualidades importadas de EVO que en realidad no lo son: pronto pago (5 %) o mes parcial
 *  (pagó 3 de 4 semanas, 7 de 8 clases…). Se revisan y los elegidos se convierten en descuento. */
function EvoDebtReview({ co }: { co: string }) {
  interface R { id: string; folio: number; sold_on: string; total_cents: number; students: { full_name: string } | null; sale_lines: { kind: string; description: string; month: string | null }[]; sale_payments: { amount_cents: number }[] }
  interface Row { id: string; folio: number; date: string; who: string; what: string; total: number; owed: number; why: 'pronto' | 'hermanos' | 'otro' | 'parcial' | 'adeudo'; label: string }
  const [rows, setRows] = useState<Row[] | null>(null); const [sel, setSel] = useState<Set<string>>(new Set()); const [busy, setBusy] = useState(false); const [msg, setMsg] = useState<string | null>(null);
  const [show, setShow] = useState<Row['why'] | 'todo'>('todo');
  function classify(total: number, owed: number): Pick<Row, 'why' | 'label'> {
    const pct = (b: number) => Math.abs(owed - Math.round(total * b)) <= 100;
    if (pct(0.05)) return { why: 'pronto', label: 'Pronto pago 5 %' };
    if (pct(0.15)) return { why: 'hermanos', label: 'Hermanos 15 %' };
    if (pct(1 - 0.85 * 0.95)) return { why: 'hermanos', label: 'Hermanos 15 % + pronto pago 5 %' };
    if (pct(0.10)) return { why: 'otro', label: 'Descuento 10 %' };
    if (pct(0.20)) return { why: 'otro', label: 'Descuento 20 %' };
    for (const n of [4, 8, 12, 16]) for (let k = 1; k < n; k++) {
      if (Math.abs(owed - (total * k) / n) <= 100) {
        const paid = n - k;
        return { why: 'parcial', label: n === 4 ? `Mes parcial: pagó ${paid} de 4 semanas` : `Mes parcial: pagó ${paid} de ${n} clases` };
      }
    }
    return { why: 'adeudo', label: 'Adeudo' };
  }
  const [loading, setLoading] = useState<string | null>(null);
  async function load() { setLoading('Revisando…'); try { await doLoad(); } catch (e) { setMsg(`No se pudo revisar: ${(e as Error).message}`); } finally { setLoading(null); } }
  async function doLoad() {
    setMsg(null); setRows(null);
    const out: Row[] = [];
    // primero los saldos (ligero), luego el detalle solo de las ventas con adeudo
    const bal: { sale_id: string; folio: number; sold_on: string; total_cents: number; balance_cents: number }[] = [];
    for (let p = 0; ; p++) {
      const r = await supabase.from('sale_balances').select('sale_id,folio,sold_on,total_cents,balance_cents').eq('company_id', co).gt('balance_cents', 0).order('sale_id').range(p * 1000, p * 1000 + 999);
      if (r.error) return setMsg(r.error.message);
      bal.push(...((r.data ?? []) as typeof bal)); if ((r.data ?? []).length < 1000) break;
    }
    const ids = bal.filter(b => Number(b.balance_cents) < Number(b.total_cents)).map(b => b.sale_id);
    for (let p = 0; p * 200 < ids.length; p++) {
      setLoading(`Revisando ${Math.min((p + 1) * 200, ids.length)} de ${ids.length}…`);
      const r = await supabase.from('sales').select('id,folio,sold_on,total_cents,students(full_name),sale_lines(kind,description,month),sale_payments(amount_cents)')
        .in('id', ids.slice(p * 200, p * 200 + 200)).not('evo_sale_id', 'is', null);
      if (r.error) return setMsg(r.error.message);
      for (const x of (r.data as unknown as R[]) ?? []) {
        if (!x.sale_lines.length || x.sale_lines.some(l => l.kind !== 'mensualidad')) continue;
        const total = Number(x.total_cents), owed = total - x.sale_payments.reduce((n, y) => n + Number(y.amount_cents), 0);
        if (owed <= 0 || owed >= total) continue;
        out.push({ id: x.id, folio: x.folio, date: x.sold_on, who: x.students?.full_name ?? '', what: x.sale_lines[0].description, total, owed, ...classify(total, owed) });
      }
    }
    out.sort((a, b) => a.date.localeCompare(b.date));
    setRows(out); setSel(new Set(out.filter(x => x.why !== 'adeudo' && x.why !== 'otro').map(x => x.id)));
  }
  async function convert() {
    if (!rows) return;
    const chosen = rows.filter(r => sel.has(r.id));
    if (!chosen.length || !confirm(`Se convertirán ${chosen.length} adeudos (${formatMXN(chosen.reduce((n, r) => n + r.owed, 0))}) en descuento. El total de cada venta baja a lo que se cobró; queda en su historial. ¿Continuar?`)) return;
    setBusy(true); setMsg(null);
    let n = 0, c = 0;
    for (const why of ['pronto', 'hermanos', 'otro', 'parcial', 'adeudo'] as const) {
      const ids = chosen.filter(r => r.why === why).map(r => r.id); if (!ids.length) continue;
      for (let i = 0; i < ids.length; i += 300) {
        const { data, error } = await supabase.rpc('evo_convert_discount', { p_company: co, p_sales: ids.slice(i, i + 300),
          p_reason: why === 'pronto' ? 'Pronto pago (EVO)' : why === 'hermanos' ? 'Descuento de hermanos (EVO)' : why === 'otro' ? 'Descuento (EVO)' : why === 'parcial' ? 'Mes parcial (EVO)' : 'Ajuste de adeudo importado' });
        if (error) { setBusy(false); return setMsg(error.message); }
        n += (data as { sales: number }).sales; c += (data as { cents: number }).cents;
      }
    }
    setBusy(false); setMsg(`Listo: ${n} ventas corregidas (${formatMXN(c)}).`); load();
  }
  const list = rows?.filter(r => show === 'todo' || r.why === show) ?? [];
  const count = (w: Row['why']) => rows?.filter(r => r.why === w).length ?? 0;
  return (
    <div className="space-y-2 rounded-lg bg-amber-50 p-2 text-xs text-amber-900">
      <div className="flex flex-wrap items-center gap-2">
        <span>Adeudos de mensualidades importadas que en realidad fueron <b>pronto pago</b> o <b>mes parcial</b> (EVO los deja como "crédito de venta").</span>
        <button type="button" disabled={!!loading} className="rounded-lg border border-amber-400 bg-white px-2 py-1 hover:bg-amber-100 disabled:opacity-60" onClick={load}>{loading ?? (rows ? 'Volver a revisar' : 'Revisar ventas importadas')}</button>
      </div>
      {rows && <>
        <div className="flex flex-wrap gap-1">{([['todo', `Todas (${rows.length})`], ['pronto', `Pronto pago (${count('pronto')})`], ['hermanos', `Hermanos (${count('hermanos')})`], ['otro', `Descuento 10/20 % (${count('otro')})`], ['parcial', `Mes parcial (${count('parcial')})`], ['adeudo', `Adeudo real (${count('adeudo')})`]] as const).map(([k, l]) =>
          <button key={k} onClick={() => setShow(k)} className={`rounded-full px-2 py-0.5 ${show === k ? 'bg-amber-600 text-white' : 'bg-white'}`}>{l}</button>)}</div>
        <div className="max-h-80 overflow-y-auto rounded bg-white text-slate-700">
          {list.map(r => <label key={r.id} className="flex items-center gap-2 border-b px-2 py-1 last:border-0">
            <input type="checkbox" checked={sel.has(r.id)} onChange={() => setSel(s => { const n = new Set(s); if (n.has(r.id)) n.delete(r.id); else n.add(r.id); return n; })} />
            <span className="w-20 shrink-0">{r.date}</span><span className="flex-1">{r.who} · F {r.folio} · {r.what}</span>
            <span className={`rounded px-1 ${r.why === 'adeudo' ? 'bg-red-100 text-red-700' : 'bg-green-100 text-green-700'}`}>{r.label}</span>
            <span className="w-28 text-right">{formatMXN(r.total)} · debe <b>{formatMXN(r.owed)}</b></span></label>)}
          {!list.length && <p className="p-2 text-slate-400">Nada en esta lista.</p>}
        </div>
        <div className="flex items-center gap-2"><button disabled={busy || !sel.size} className="rounded-lg bg-amber-600 px-3 py-1 text-white disabled:opacity-50" onClick={convert}>Convertir {sel.size} en descuento</button>
          <span>"Descuento 10/20 %" y "Adeudo real" no vienen marcados: revísalos y marca los que sí fueron descuento.</span></div>
      </>}
      {msg && <p className="font-medium">{msg}</p>}
    </div>
  );
}
