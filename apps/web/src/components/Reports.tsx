import { useEffect, useMemo, useState } from 'react';
import { useCached, refreshReports, reportsLoadedAt } from '../lib/useCached';
import { PersonLink } from '../lib/person';
import { supabase } from '../lib/supabase';
import { useAuth } from '../lib/auth';
import { usePersisted } from '../lib/usePersisted';
import { formatMXN } from '../lib/money';
import { ModuleTabs } from './ui';
import { computeOwed } from '../lib/owed';

// Panel de reportes de alumnas y planes, por mes y sucursal (o ambas).
const field = 'rounded-xl border border-slate-200 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-brand';
const money = (c: number) => formatMXN(Math.round(c));
const MONTHS = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
const ml = (ym: string) => `${MONTHS[+ym.slice(5, 7) - 1]} ${ym.slice(2, 4)}`;
const todayMx = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Mexico_City' });
const addM = (ym: string, n: number) => { const d = new Date(Date.UTC(+ym.slice(0, 4), +ym.slice(5, 7) - 1 + n, 1)); return d.toISOString().slice(0, 7); };
const lastDay = (ym: string) => new Date(Date.UTC(+ym.slice(0, 4), +ym.slice(5, 7), 0)).toISOString().slice(0, 10);
const pct = (a: number, b: number) => (b ? `${((a / b) * 100).toFixed(1)} %` : '—');
const WD = ['Dom', 'Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb'];

interface Stu { id: string; company_id: string; full_name: string; kind: string; created_at: string; enrolled_on: string | null; became_student_on: string | null; withdrawn_on: string | null; withdrawal_reason: string | null; family_id: string | null }
interface Sub { id: string; company_id: string; plan_id: string; student_id: string | null; family_id: string | null; start_month: string; end_month: string | null }
interface Plan { id: string; discipline: string; name: string; hours_per_week: number | null }
interface Line { subscription_id: string | null; month: string | null; kind: string; amount_cents: number; student_id: string | null }

const startOf = (s: Stu) => s.became_student_on ?? s.enrolled_on ?? s.created_at.slice(0, 10);
const activeAt = (s: Stu, day: string) => s.kind === 'alumna' && startOf(s) <= day && (!s.withdrawn_on || s.withdrawn_on > day);
const subIn = (x: Sub, m: string) => x.start_month <= m && (!x.end_month || x.end_month >= m);

export default function Reports() {
  const { companies, companyId } = useAuth();
  const [sel, setSel] = usePersisted<string[]>('reportes.empresas', companyId !== 'all' ? [companyId] : []);
  const [tab, setTab] = usePersisted('reportes.tab', 'resumen');
  const [month, setMonth] = usePersisted('reportes.mes', todayMx().slice(0, 7));
  const [open, setOpen] = useState(false); const [, force] = useState(0);
  // Sin selección = todas las que puedes ver
  const ids = useMemo(() => { const valid = sel.filter(id => companies.some(c => c.id === id)); return (valid.length ? valid : companies.map(c => c.id)).sort(); }, [sel, companies]);
  const label = ids.length === companies.length ? 'Todas las empresas' : ids.map(id => companies.find(c => c.id === id)?.trade_name ?? '').join(' + ');
  const toggle = (id: string) => setSel(ids.includes(id) ? ids.filter(x => x !== id) : [...ids, id]);
  const at = reportsLoadedAt();
  useEffect(() => { const h = () => force(n => n + 1); window.addEventListener('esgila:reports-refresh', h); const t = window.setInterval(h, 30000); return () => { window.removeEventListener('esgila:reports-refresh', h); clearInterval(t); }; }, []);
  const tabs: [string, string][] = [['junta', 'Junta mensual'], ['resumen', 'Resumen'], ['alumnas', 'Altas y bajas'], ['retencion', 'Retención'], ['planes', 'Planes'], ['grupos', 'Ocupación de grupos'], ['asistencia', 'Asistencia'], ['prospectos', 'Prospectos']];
  return (
    <div className="space-y-4">
      <ModuleTabs id="reportes" tabs={tabs} value={tab} onChange={setTab} right={<>
        <input type="month" className={field} value={month} onChange={e => setMonth(e.target.value)} />
        <div className="relative">
          <button className={`${field} max-w-[16rem] truncate text-left`} onClick={() => setOpen(!open)} title={label}>🏢 {label} ▾</button>
          {open && <div className="absolute right-0 z-30 mt-1 w-64 space-y-1 rounded-xl border bg-white p-2 shadow-lg">
            <p className="px-1 text-[11px] text-slate-500">Elige qué empresas entran en el reporte</p>
            {companies.map(c => <label key={c.id} className="flex cursor-pointer items-center gap-2 rounded px-1 py-1 text-sm hover:bg-slate-50">
              <input type="checkbox" checked={ids.includes(c.id)} disabled={ids.length === 1 && ids.includes(c.id)} onChange={() => toggle(c.id)} />{c.trade_name}</label>)}
            <div className="flex gap-2 border-t pt-1 text-xs"><button className="text-brand" onClick={() => setSel([])}>Todas</button><button className="ml-auto text-slate-500" onClick={() => setOpen(false)}>Listo</button></div>
          </div>}
        </div>
        <button className={`${field} whitespace-nowrap`} onClick={refreshReports} title="Vuelve a cargar los datos del reporte">🔄 Actualizar</button></>} />
      {at > 0 && <p className="-mt-2 text-right text-[11px] text-slate-400">Datos cargados a las {new Date(at).toLocaleTimeString('es-MX', { hour: '2-digit', minute: '2-digit' })} · se quedan así hasta que toques «Actualizar»</p>}
      {ids.length > 0 && <Body tab={tab} ids={ids} month={month} names={Object.fromEntries(companies.map(c => [c.id, c.trade_name]))} />}
    </div>
  );
}

interface Data { stu: Stu[]; subs: Sub[]; plans: Plan[]; lines: Line[] }
function Body({ tab, ids, month, names }: { tab: string; ids: string[]; month: string; names: Record<string, string> }) {
  const { data: d, err } = useCached<Data>(`base|${ids.join(',')}|${month}`, async () => {
    const from6 = `${addM(month, -5)}-01`, to = `${month}-01`;
    // Se pagina porque PostgREST entrega máximo 1000 filas por consulta.
    async function all<T>(q: () => any): Promise<T[]> {   // eslint-disable-line @typescript-eslint/no-explicit-any
      const out: T[] = [];
      for (let p = 0; ; p++) { const r = await q().range(p * 1000, p * 1000 + 999); if (r.error) throw r.error; out.push(...(r.data as T[])); if ((r.data as T[]).length < 1000) break; }
      return out;
    }
      const [stu, subs, plans, lines] = await Promise.all([
        all<Stu>(() => supabase.from('students').select('id,company_id,full_name,kind,created_at,enrolled_on,became_student_on,withdrawn_on,withdrawal_reason,family_id').in('company_id', ids).order('id')),
        all<Sub>(() => supabase.from('subscriptions').select('id,company_id,plan_id,student_id,family_id,start_month,end_month').in('company_id', ids).is('cancelled_at', null).lte('start_month', to).or(`end_month.is.null,end_month.gte.${from6}`).order('id')),
        all<Plan>(() => supabase.from('plans').select('id,discipline,name,hours_per_week').in('company_id', ids).order('id')),
        all<Line>(() => supabase.from('sale_lines').select('subscription_id,month,kind,amount_cents,student_id,sales!inner(company_id,cancelled_at)').in('sales.company_id', ids).is('sales.cancelled_at', null)
          .in('kind', ['mensualidad', 'cambio_plan']).gte('month', from6).lte('month', to).order('id')),
      ]);
      const pre = await all<{ subscription_id: string; month: string; amount_cents: number }>(() => supabase.from('plan_prepaid_months').select('subscription_id,month,amount_cents').in('company_id', ids).gte('month', from6).lte('month', to).order('prepayment_id'));
      return { stu, subs, plans, lines: [...lines, ...pre.map(p => ({ subscription_id: p.subscription_id, month: p.month, kind: 'mensualidad', amount_cents: p.amount_cents, student_id: null }))] };
  });
  if (err) return <p className="rounded bg-red-50 p-2 text-sm text-red-700">{err}</p>;
  if (!d) return <p className="text-sm text-slate-400">Calculando…</p>;
  if (tab === 'junta') return <Meeting d={d} ids={ids} month={month} names={names} />;
  if (tab === 'alumnas') return <Moves d={d} month={month} />;
  if (tab === 'retencion') return <Retention d={d} ids={ids} month={month} names={names} />;
  if (tab === 'planes') return <Plans d={d} month={month} names={names} multi={ids.length > 1} />;
  if (tab === 'grupos') return <Groups ids={ids} month={month} names={names} />;
  if (tab === 'asistencia') return <Attendance ids={ids} month={month} />;
  if (tab === 'prospectos') return <Prospects ids={ids} month={month} />;
  return <Summary d={d} month={month} />;
}

function Kpi({ label, value, sub, tone }: { label: string; value: string | number; sub?: string; tone?: 'green' | 'red' }) {
  return <div className="rounded-2xl bg-white p-4 shadow-sm"><p className="text-xs text-slate-500">{label}</p>
    <p className={`text-2xl font-semibold ${tone === 'green' ? 'text-green-700' : tone === 'red' ? 'text-red-700' : ''}`}>{value}</p>{sub && <p className="text-xs text-slate-500">{sub}</p>}</div>;
}
function Bars({ rows, fmt = String }: { rows: { label: string; value: number; hint?: string }[]; fmt?: (n: number) => string }) {
  const max = Math.max(1, ...rows.map(r => r.value));
  return <div className="space-y-1.5">{rows.map(r => <div key={r.label} className="flex items-center gap-2 text-sm">
    <span className="w-28 shrink-0 truncate text-xs text-slate-600" title={r.label}>{r.label}</span>
    <div className="h-5 flex-1 rounded bg-slate-100"><div className="h-5 rounded bg-brand/70" style={{ width: `${(r.value / max) * 100}%` }} /></div>
    <span className="w-28 shrink-0 text-right text-xs font-medium">{fmt(r.value)}{r.hint ? <span className="ml-1 font-normal text-slate-400">{r.hint}</span> : null}</span></div>)}</div>;
}

// Métricas por mes que usan Resumen y la tendencia
function monthStats(d: Data, ym: string) {
  const first = `${ym}-01`, last = lastDay(ym), prevLast = lastDay(addM(ym, -1));
  const startActive = d.stu.filter(s => activeAt(s, prevLast)).length;
  const active = d.stu.filter(s => activeAt(s, last));
  const altas = d.stu.filter(s => s.kind === 'alumna' && startOf(s) >= first && startOf(s) <= last);
  const bajas = d.stu.filter(s => s.withdrawn_on && s.withdrawn_on >= first && s.withdrawn_on <= last);
  const subs = d.subs.filter(x => subIn(x, first));
  const withPlan = new Set<string>(); const famStu = new Map<string, string[]>();
  for (const s of d.stu) if (s.family_id) famStu.set(s.family_id, [...(famStu.get(s.family_id) ?? []), s.id]);
  for (const x of subs) { if (x.student_id) withPlan.add(x.student_id); else if (x.family_id) for (const id of famStu.get(x.family_id) ?? []) withPlan.add(id); }
  const income = d.lines.filter(l => l.month === first).reduce((n, l) => n + Number(l.amount_cents), 0);
  return { startActive, active, altas, bajas, subs, withPlan: active.filter(s => withPlan.has(s.id)).length, income,
    retention: startActive ? (startActive - bajas.filter(s => startOf(s) <= prevLast).length) / startActive : 0 };
}

function Summary({ d, month }: { d: Data; month: string }) {
  const m = monthStats(d, month);
  const trend = Array.from({ length: 6 }, (_, i) => addM(month, i - 5)).map(ym => ({ ym, ...monthStats(d, ym) }));
  const avg = m.subs.length ? m.income / m.subs.length : 0;
  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
        <Kpi label="Alumnas activas al cierre" value={m.active.length} sub={`${m.withPlan} con plan · ${m.active.length - m.withPlan} sin plan`} />
        <Kpi label="Altas del mes" value={m.altas.length} tone="green" />
        <Kpi label="Bajas del mes" value={m.bajas.length} tone={m.bajas.length ? 'red' : undefined} />
        <Kpi label="Retención" value={m.startActive ? `${(m.retention * 100).toFixed(1)} %` : '—'} sub={`de ${m.startActive} activas al iniciar el mes`} />
        <Kpi label="Planes activos" value={m.subs.length} sub={`venta del mes ${money(m.income)} · promedio ${money(avg)}`} />
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <div className="rounded-2xl bg-white p-4 shadow-sm"><h4 className="mb-3 text-sm font-semibold">Alumnas activas · últimos 6 meses</h4>
          <Bars rows={trend.map(t => ({ label: ml(t.ym), value: t.active.length, hint: `+${t.altas.length} −${t.bajas.length}` }))} /></div>
        <div className="rounded-2xl bg-white p-4 shadow-sm"><h4 className="mb-3 text-sm font-semibold">Venta de planes · últimos 6 meses</h4>
          <Bars rows={trend.map(t => ({ label: ml(t.ym), value: t.income, hint: `${t.subs.length} planes` }))} fmt={money} /></div>
      </div>
      <p className="text-xs text-slate-500">"Activas" son alumnas inscritas al último día del mes que no se han dado de baja. "Venta de planes" cuenta las mensualidades que corresponden al mes (cobradas en Caja o pagadas por adelantado), sin importar cuándo se pagaron. Retención = activas al iniciar el mes que no se dieron de baja en el mes.</p>
    </div>
  );
}

function Moves({ d, month }: { d: Data; month: string }) {
  const m = monthStats(d, month);
  const reasons = new Map<string, number>(); for (const s of m.bajas) reasons.set(s.withdrawal_reason ?? 'Sin motivo', (reasons.get(s.withdrawal_reason ?? 'Sin motivo') ?? 0) + 1);
  const list = (rows: Stu[], date: (s: Stu) => string, extra?: (s: Stu) => string) => <div className="max-h-96 overflow-y-auto">{rows.sort((a, b) => date(a).localeCompare(date(b))).map(s =>
    <p key={s.id} className="flex justify-between border-b py-1 text-sm last:border-0"><span><PersonLink kind="student" id={s.id}>{s.full_name}</PersonLink>{extra && <span className="ml-1 text-xs text-slate-500">{extra(s)}</span>}</span><span className="text-xs text-slate-500">{date(s)}</span></p>)}
    {!rows.length && <p className="text-sm text-slate-400">Ninguna.</p>}</div>;
  return (
    <div className="grid gap-4 lg:grid-cols-3">
      <div className="rounded-2xl bg-white p-4 shadow-sm"><h4 className="mb-2 text-sm font-semibold text-green-700">Altas · {m.altas.length}</h4>{list(m.altas, startOf)}</div>
      <div className="rounded-2xl bg-white p-4 shadow-sm"><h4 className="mb-2 text-sm font-semibold text-red-700">Bajas · {m.bajas.length}</h4>{list(m.bajas, s => s.withdrawn_on!, s => s.withdrawal_reason ?? '')}</div>
      <div className="rounded-2xl bg-white p-4 shadow-sm"><h4 className="mb-3 text-sm font-semibold">Motivos de baja</h4>
        <Bars rows={[...reasons.entries()].sort((a, b) => b[1] - a[1]).map(([label, value]) => ({ label, value, hint: pct(value, m.bajas.length) }))} />
        {!m.bajas.length && <p className="text-sm text-slate-400">Sin bajas en el mes.</p>}</div>
    </div>
  );
}

// ---------------------------------------------------------------- Retención
const DAY = 86400000;
const monthsBetween = (a: string, b: string) => Math.max(0, (new Date(`${b}T12:00:00Z`).getTime() - new Date(`${a}T12:00:00Z`).getTime()) / DAY / 30.44);
const addDays = (s: string, n: number) => new Date(new Date(`${s}T12:00:00Z`).getTime() + n * DAY).toISOString().slice(0, 10);
const median = (xs: number[]) => { if (!xs.length) return 0; const a = [...xs].sort((x, y) => x - y); const m = Math.floor(a.length / 2); return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2; };
const fm = (n: number) => `${n.toFixed(1)} meses`;

function Retention({ d, ids, month, names }: { d: Data; ids: string[]; month: string; names: Record<string, string> }) {
  const cut = month === todayMx().slice(0, 7) ? todayMx() : lastDay(month);   // fecha de corte del reporte
  const alumnas = d.stu.filter(s => s.kind === 'alumna' && startOf(s) <= cut);
  const end = (s: Stu) => (s.withdrawn_on && s.withdrawn_on <= cut ? s.withdrawn_on : cut);
  const active = alumnas.filter(s => activeAt(s, cut));
  const gone = alumnas.filter(s => s.withdrawn_on && s.withdrawn_on <= cut);
  const tenActive = active.map(s => monthsBetween(startOf(s), cut));
  const tenGone = gone.map(s => monthsBetween(startOf(s), s.withdrawn_on!));
  const avgLife = tenGone.length ? tenGone.reduce((a, b) => a + b, 0) / tenGone.length : 0;
  // Supervivencia: de las que entraron hace al menos N meses, cuántas seguían N meses después
  const surv = [1, 3, 6, 12].map(n => {
    const base = alumnas.filter(s => addDays(startOf(s), Math.round(n * 30.44)) <= cut);
    const stay = base.filter(s => !s.withdrawn_on || s.withdrawn_on > addDays(startOf(s), Math.round(n * 30.44)));
    return { n, base: base.length, stay: stay.length };
  });
  // Bajas y tasa de bajas de los últimos 12 meses
  const months = Array.from({ length: 12 }, (_, i) => addM(month, i - 11)).map(ym => {
    const first = `${ym}-01`, last = lastDay(ym), prevLast = lastDay(addM(ym, -1));
    const start = d.stu.filter(s => activeAt(s, prevLast)).length;
    const b = d.stu.filter(s => s.kind === 'alumna' && s.withdrawn_on && s.withdrawn_on >= first && s.withdrawn_on <= last).length;
    return { ym, start, b, rate: start ? b / start : 0 };
  });
  const avgRate = months.filter(m => m.start).reduce((a, m) => a + m.rate, 0) / Math.max(1, months.filter(m => m.start).length);
  // ¿Cuándo se van? (antigüedad al darse de baja)
  const buckets: [string, number, number][] = [['Menos de 1 mes', 0, 1], ['1 a 3 meses', 1, 3], ['3 a 6 meses', 3, 6], ['6 a 12 meses', 6, 12], ['1 a 2 años', 12, 24], ['Más de 2 años', 24, 1e9]];
  const byTenure = buckets.map(([label, a, b]) => ({ label, value: tenGone.filter(t => t >= a && t < b).length }));
  const yearAgo = addDays(cut, -365);
  const recentGone = gone.filter(s => s.withdrawn_on! > yearAgo);

  // Por grupo y por maestro (últimos 12 meses)
  interface GInfo { groups: { id: string; company_id: string; activity: string; start_time: string; discipline: string | null }[]; members: { student_id: string; class_id: string | null }[];
    teachers: { class_id: string; employee_id: string; from_date: string; to_date: string | null; role: string }[]; emps: { id: string; full_name: string }[] }
  const { data: g } = useCached<GInfo>(`retencion-grupos|${ids.join(',')}`, async () => {
    const all = async <T,>(q: () => any): Promise<T[]> => { const out: T[] = []; for (let p = 0; ; p++) { const r = await q().range(p * 1000, p * 1000 + 999); if (r.error) throw r.error; out.push(...(r.data as T[])); if ((r.data as T[]).length < 1000) break; } return out; };   // eslint-disable-line @typescript-eslint/no-explicit-any
    const groups = await all<GInfo['groups'][number]>(() => supabase.from('class_groups').select('id,company_id,activity,start_time,discipline').in('company_id', ids).order('id'));
    const gids = groups.map(x => x.id);
    const [members, teachers, emps] = await Promise.all([
      all<GInfo['members'][number]>(() => supabase.from('subscription_members').select('student_id,class_id,subscriptions!inner(company_id,cancelled_at)').in('subscriptions.company_id', ids).is('subscriptions.cancelled_at', null).not('class_id', 'is', null).order('id')),
      gids.length ? all<GInfo['teachers'][number]>(() => supabase.from('class_teachers').select('class_id,employee_id,from_date,to_date,role').in('class_id', gids).order('id')) : Promise.resolve([]),
      all<GInfo['emps'][number]>(() => supabase.from('employees').select('id,full_name').in('company_id', ids).order('id')),
    ]);
    return { groups, members, teachers, emps };
  });
  const groupRows = useMemo(() => {
    if (!g) return [];
    const stuById = new Map(d.stu.map(s => [s.id, s]));
    const inGroup = new Map<string, Set<string>>();
    for (const m of g.members) if (m.class_id) { const set = inGroup.get(m.class_id) ?? new Set(); set.add(m.student_id); inGroup.set(m.class_id, set); }
    return g.groups.map(gr => {
      const st = [...(inGroup.get(gr.id) ?? [])].map(id => stuById.get(id)).filter((s): s is Stu => !!s && s.kind === 'alumna');
      const served = st.filter(s => startOf(s) <= cut && (!s.withdrawn_on || s.withdrawn_on > yearAgo));   // estuvieron en el último año
      const left = served.filter(s => s.withdrawn_on && s.withdrawn_on > yearAgo && s.withdrawn_on <= cut);
      const life = st.filter(s => startOf(s) <= cut).map(s => monthsBetween(startOf(s), end(s)));
      return { gr, served: served.length, left: left.length, rate: served.length ? left.length / served.length : 0, avg: life.length ? life.reduce((a, b) => a + b, 0) / life.length : 0, students: served };
    }).filter(r => r.served > 0).sort((a, b) => b.rate - a.rate);
  }, [g, d.stu, cut, yearAgo]);
  const teacherRows = useMemo(() => {
    if (!g) return [];
    const out = new Map<string, { served: Set<string>; left: Set<string> }>();
    for (const r of groupRows) {
      const ts = g.teachers.filter(t => t.class_id === r.gr.id && t.role === 'titular' && t.from_date <= cut && (!t.to_date || t.to_date >= yearAgo));
      for (const t of ts) {
        const o = out.get(t.employee_id) ?? { served: new Set(), left: new Set() };
        for (const s of r.students) { o.served.add(s.id); if (s.withdrawn_on && s.withdrawn_on > yearAgo && s.withdrawn_on <= cut) o.left.add(s.id); }
        out.set(t.employee_id, o);
      }
    }
    return [...out.entries()].map(([id, o]) => ({ id, name: g.emps.find(e => e.id === id)?.full_name ?? '—', served: o.served.size, left: o.left.size, rate: o.served.size ? o.left.size / o.served.size : 0 }))
      .filter(r => r.served >= 3).sort((a, b) => a.rate - b.rate);
  }, [g, groupRows, cut, yearAgo]);

  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Kpi label="Permanencia de las activas" value={fm(tenActive.length ? tenActive.reduce((a, b) => a + b, 0) / tenActive.length : 0)} sub={`mediana ${fm(median(tenActive))} · ${active.length} activas`} />
        <Kpi label="Cuánto duran las que se van" value={fm(avgLife)} sub={`mediana ${fm(median(tenGone))} · ${gone.length} bajas en total`} />
        <Kpi label="Tasa de bajas mensual" value={`${(avgRate * 100).toFixed(1)} %`} sub="promedio de los últimos 12 meses" tone={avgRate > 0.05 ? 'red' : undefined} />
        <Kpi label="Vida esperada de una alumna" value={avgRate > 0 ? fm(1 / avgRate) : '—'} sub="1 ÷ tasa de bajas mensual (estimado)" />
      </div>
      <div className="grid gap-4 lg:grid-cols-3">
        <div className="rounded-2xl bg-white p-4 shadow-sm"><h4 className="mb-3 text-sm font-semibold">¿Cuántas siguen después de…?</h4>
          <Bars rows={surv.map(x => ({ label: `${x.n} ${x.n === 1 ? 'mes' : 'meses'}`, value: x.base ? Math.round((x.stay / x.base) * 1000) / 10 : 0, hint: `${x.stay}/${x.base}` }))} fmt={n => `${n} %`} />
          <p className="mt-2 text-xs text-slate-500">De las alumnas que entraron hace al menos ese tiempo, qué porcentaje seguía inscrita.</p></div>
        <div className="rounded-2xl bg-white p-4 shadow-sm"><h4 className="mb-3 text-sm font-semibold">¿Cuándo se van? (antigüedad al darse de baja)</h4>
          <Bars rows={byTenure.map(b => ({ ...b, hint: pct(b.value, gone.length) }))} /></div>
        <div className="rounded-2xl bg-white p-4 shadow-sm"><h4 className="mb-3 text-sm font-semibold">Bajas por mes · últimos 12 meses</h4>
          <Bars rows={months.map(m => ({ label: ml(m.ym), value: m.b, hint: m.start ? `${(m.rate * 100).toFixed(1)} %` : '' }))} /></div>
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <div className="overflow-x-auto rounded-2xl bg-white shadow-sm">
          <h4 className="px-4 pt-4 text-sm font-semibold">Bajas por grupo · último año</h4>
          {!g ? <p className="p-4 text-sm text-slate-400">Calculando…</p> : <table className="mt-2 w-full text-sm">
            <thead className="bg-slate-50 text-left text-xs uppercase text-slate-500"><tr><th className="px-3 py-2">Grupo</th>{ids.length > 1 && <th className="px-3 py-2">Sucursal</th>}<th className="px-3 py-2 text-right">Alumnas</th><th className="px-3 py-2 text-right">Bajas</th><th className="px-3 py-2 text-right">% bajas</th><th className="px-3 py-2 text-right">Permanencia</th></tr></thead>
            <tbody>{groupRows.map(r => <tr key={r.gr.id} className="border-t"><td className="px-3 py-1.5">{r.gr.activity} <span className="text-xs text-slate-500">{r.gr.start_time?.slice(0, 5)}</span></td>{ids.length > 1 && <td className="px-3 py-1.5 text-xs">{names[r.gr.company_id]}</td>}
              <td className="px-3 py-1.5 text-right">{r.served}</td><td className="px-3 py-1.5 text-right">{r.left}</td>
              <td className={`px-3 py-1.5 text-right font-medium ${r.rate >= 0.3 ? 'text-red-700' : r.rate >= 0.15 ? 'text-amber-700' : 'text-green-700'}`}>{(r.rate * 100).toFixed(0)} %</td><td className="px-3 py-1.5 text-right text-xs">{fm(r.avg)}</td></tr>)}
              {!groupRows.length && <tr><td colSpan={6} className="px-3 py-6 text-center text-slate-400">Sin alumnas asignadas a grupos.</td></tr>}</tbody></table>}
        </div>
        <div className="overflow-x-auto rounded-2xl bg-white shadow-sm">
          <h4 className="px-4 pt-4 text-sm font-semibold">Retención por maestro (titular) · último año</h4>
          {!g ? <p className="p-4 text-sm text-slate-400">Calculando…</p> : <table className="mt-2 w-full text-sm">
            <thead className="bg-slate-50 text-left text-xs uppercase text-slate-500"><tr><th className="px-3 py-2">Maestro</th><th className="px-3 py-2 text-right">Alumnas en sus grupos</th><th className="px-3 py-2 text-right">Bajas</th><th className="px-3 py-2 text-right">Retención</th></tr></thead>
            <tbody>{teacherRows.map(r => <tr key={r.id} className="border-t"><td className="px-3 py-1.5"><PersonLink kind="employee" id={r.id}>{r.name}</PersonLink></td><td className="px-3 py-1.5 text-right">{r.served}</td><td className="px-3 py-1.5 text-right">{r.left}</td>
              <td className={`px-3 py-1.5 text-right font-medium ${r.rate >= 0.3 ? 'text-red-700' : r.rate >= 0.15 ? 'text-amber-700' : 'text-green-700'}`}>{((1 - r.rate) * 100).toFixed(0)} %</td></tr>)}
              {!teacherRows.length && <tr><td colSpan={4} className="px-3 py-6 text-center text-slate-400">Sin maestros titulares asignados (Asistencia → Clases de maestros).</td></tr>}</tbody></table>}
          <p className="px-4 pb-3 pt-2 text-xs text-slate-500">Solo maestros con 3 o más alumnas. Cuenta a las alumnas de los grupos donde fue titular en el último año; si un grupo tuvo dos titulares, cuenta para ambos. Es una referencia: las bajas tienen muchas causas (revisa los motivos en Altas y bajas).</p>
        </div>
      </div>
      <DebtAging ids={ids} names={names} />
      <p className="text-xs text-slate-500">Corte al {cut}. Permanencia = tiempo desde que se inscribió hasta hoy (activas) o hasta su baja. Tasa de bajas del mes = bajas ÷ activas al iniciar el mes. Los grupos salen de los planes con grupo asignado. Últimas bajas del año: {recentGone.length}.</p>
    </div>
  );
}

function DebtAging({ ids, names }: { ids: string[]; names: Record<string, string> }) {
  interface Row { company: string; student: string; age: number; amount: number }
  const { data: rows, err } = useCached<Row[]>(`antiguedad-adeudo|${ids.join(',')}`, async () => {
    const today = todayMx(); const out: Row[] = [];
    for (const co of ids) {
      const subs = await supabase.from('subscriptions').select('student_id').eq('company_id', co).is('cancelled_at', null).not('student_id', 'is', null);
      const sids = [...new Set((subs.data ?? []).map(x => x.student_id as string))];
      const r = await computeOwed({ company: co, studentIds: sids });
      for (const i of r.items) if (!i.future && i.month) out.push({ company: co, student: i.studentId, age: Math.max(0, (new Date(`${today}T12:00:00Z`).getTime() - new Date(`${i.month.slice(0, 7)}-01T12:00:00Z`).getTime()) / DAY), amount: i.amount });
      const b = await supabase.from('sale_balances').select('student_id,sold_on,balance_cents').eq('company_id', co).gt('balance_cents', 0);
      for (const x of (b.data ?? []) as { student_id: string | null; sold_on: string; balance_cents: number }[])
        out.push({ company: co, student: x.student_id ?? '', age: x.sold_on ? Math.max(0, (new Date(`${today}T12:00:00Z`).getTime() - new Date(`${x.sold_on}T12:00:00Z`).getTime()) / DAY) : 0, amount: Number(x.balance_cents) });
    }
    return out;
  });
  if (err) return <p className="rounded bg-red-50 p-2 text-sm text-red-700">{err}</p>;
  if (!rows) return <div className="rounded-2xl bg-white p-4 text-sm text-slate-400 shadow-sm">Calculando antigüedad del adeudo…</div>;
  const B: [string, number, number, string][] = [['0 a 30 días', 0, 31, 'text-green-700'], ['31 a 60 días', 31, 61, 'text-amber-700'], ['61 a 90 días', 61, 91, 'text-orange-700'], ['Más de 90 días', 91, 1e9, 'text-red-700']];
  const total = rows.reduce((a, r) => a + r.amount, 0);
  const per = (list: Row[]) => B.map(([, a, b]) => list.filter(r => r.age >= a && r.age < b));
  return (
    <div className="rounded-2xl bg-white p-4 shadow-sm">
      <h4 className="mb-3 text-sm font-semibold">Antigüedad del adeudo · hoy</h4>
      <div className="grid gap-3 sm:grid-cols-4">{per(rows).map((list, k) => <div key={k} className="rounded-xl border p-3"><p className="text-xs text-slate-500">{B[k][0]}</p>
        <p className={`text-xl font-semibold ${B[k][3]}`}>{money(list.reduce((a, r) => a + r.amount, 0))}</p>
        <p className="text-xs text-slate-500">{new Set(list.map(r => r.student)).size} alumnas · {pct(list.reduce((a, r) => a + r.amount, 0), total)}</p></div>)}</div>
      {ids.length > 1 && <table className="mt-3 w-full text-sm"><tbody>{ids.map(co => { const l = per(rows.filter(r => r.company === co)); return <tr key={co} className="border-t"><td className="py-1 text-xs">{names[co]}</td>
        {l.map((x, k) => <td key={k} className={`py-1 text-right text-xs ${B[k][3]}`}>{money(x.reduce((a, r) => a + r.amount, 0))}</td>)}</tr>; })}</tbody></table>}
      <p className="mt-2 text-xs text-slate-500">Total por cobrar {money(total)}: mensualidades vencidas sin pagar (contadas desde el día 1 del mes que deben) y saldos pendientes de recibos (desde el día de la venta). Lo de más de 90 días es lo más difícil de recuperar. El detalle por alumna está en Caja → Adeudos.</p>
    </div>
  );
}

function Plans({ d, month, names, multi }: { d: Data; month: string; names: Record<string, string>; multi: boolean }) {
  const first = `${month}-01`;
  const subs = d.subs.filter(x => subIn(x, first));
  const plan = (id: string) => d.plans.find(p => p.id === id);
  const incBySub = new Map<string, number>(); for (const l of d.lines) if (l.month === first && l.subscription_id) incBySub.set(l.subscription_id, (incBySub.get(l.subscription_id) ?? 0) + Number(l.amount_cents));
  const rows = new Map<string, { disc: string; name: string; co: string; n: number; inc: number; paid: number }>();
  for (const x of subs) {
    const p = plan(x.plan_id); const k = `${x.company_id}|${x.plan_id}`;
    const r = rows.get(k) ?? { disc: p?.discipline ?? '—', name: p?.name ?? '—', co: names[x.company_id] ?? '', n: 0, inc: 0, paid: 0 };
    r.n++; const inc = incBySub.get(x.id) ?? 0; r.inc += inc; if (inc > 0) r.paid++; rows.set(k, r);
  }
  const list = [...rows.values()].sort((a, b) => a.disc.localeCompare(b.disc) || b.n - a.n);
  const byDisc = new Map<string, { n: number; inc: number }>(); for (const r of list) { const x = byDisc.get(r.disc) ?? { n: 0, inc: 0 }; x.n += r.n; x.inc += r.inc; byDisc.set(r.disc, x); }
  const hours = new Map<string, number>(); for (const x of subs) { const h = plan(x.plan_id)?.hours_per_week; const k = h ? `${h} h` : 'Otro'; hours.set(k, (hours.get(k) ?? 0) + 1); }
  const tot = list.reduce((n, r) => n + r.inc, 0);
  return (
    <div className="space-y-4">
      <div className="grid gap-4 lg:grid-cols-2">
        <div className="rounded-2xl bg-white p-4 shadow-sm"><h4 className="mb-3 text-sm font-semibold">Planes por disciplina</h4>
          <Bars rows={[...byDisc.entries()].sort((a, b) => b[1].n - a[1].n).map(([label, x]) => ({ label, value: x.n, hint: money(x.inc) }))} /></div>
        <div className="rounded-2xl bg-white p-4 shadow-sm"><h4 className="mb-3 text-sm font-semibold">Planes por horas a la semana</h4>
          <Bars rows={[...hours.entries()].sort((a, b) => parseFloat(a[0]) - parseFloat(b[0])).map(([label, value]) => ({ label, value, hint: pct(value, subs.length) }))} /></div>
      </div>
      <div className="overflow-x-auto rounded-2xl bg-white shadow-sm"><table className="w-full text-sm">
        <thead className="bg-slate-50 text-left text-xs uppercase text-slate-500"><tr><th className="px-3 py-2">Disciplina</th><th className="px-3 py-2">Plan</th>{multi && <th className="px-3 py-2">Sucursal</th>}
          <th className="px-3 py-2 text-right">Activos</th><th className="px-3 py-2 text-right">Pagados del mes</th><th className="px-3 py-2 text-right">Venta del mes</th><th className="px-3 py-2 text-right">% de la venta</th></tr></thead>
        <tbody>{list.map(r => <tr key={`${r.co}${r.disc}${r.name}`} className="border-t"><td className="px-3 py-1.5">{r.disc}</td><td className="px-3 py-1.5 font-medium">{r.name}</td>{multi && <td className="px-3 py-1.5 text-xs">{r.co}</td>}
          <td className="px-3 py-1.5 text-right">{r.n}</td><td className="px-3 py-1.5 text-right">{r.paid}<span className="ml-1 text-xs text-slate-400">{pct(r.paid, r.n)}</span></td>
          <td className="px-3 py-1.5 text-right">{money(r.inc)}</td><td className="px-3 py-1.5 text-right text-xs">{pct(r.inc, tot)}</td></tr>)}
          {!list.length && <tr><td colSpan={7} className="px-3 py-6 text-center text-slate-400">No hay planes activos en el mes.</td></tr>}
          {list.length > 0 && <tr className="border-t bg-slate-50 font-semibold"><td className="px-3 py-1.5" colSpan={multi ? 3 : 2}>Total</td><td className="px-3 py-1.5 text-right">{subs.length}</td>
            <td className="px-3 py-1.5 text-right">{list.reduce((n, r) => n + r.paid, 0)}</td><td className="px-3 py-1.5 text-right">{money(tot)}</td><td /></tr>}</tbody></table></div>
      <p className="text-xs text-slate-500">"Pagados del mes" son los planes con la mensualidad de este mes ya cobrada (completa o en parte). Los que faltan se ven en Caja → Adeudos.</p>
    </div>
  );
}

function Groups({ ids, month, names }: { ids: string[]; month: string; names: Record<string, string> }) {
  interface G { id: string; company_id: string; activity: string; start_time: string; end_time: string; capacity: number | null; discipline: string | null }
  const { data: rows } = useCached<{ g: G; load: Record<number, number> }[]>(`grupos|${ids.join(',')}|${month}`, async () => {
      const r = await supabase.from('class_groups').select('id,company_id,activity,start_time,end_time,capacity,discipline').in('company_id', ids).eq('is_active', true).is('deleted_at', null).order('activity').order('start_time');
      const gs = (r.data as G[]) ?? [];
      const loads = await Promise.all(gs.map(g => supabase.rpc('group_load', { p_class: g.id, p_month: `${month}-01` })));
      return gs.map((g, i) => ({ g, load: Object.fromEntries(((loads[i].data ?? []) as { weekday: number; taken: number }[]).map(x => [x.weekday, x.taken])) }));
  });
  if (!rows) return <p className="text-sm text-slate-400">Calculando…</p>;
  const days = [1, 2, 3, 4, 5, 6];
  const cell = (n: number | undefined, cap: number | null) => {
    if (!n) return <span className="text-slate-300">·</span>;
    if (!cap) return <span>{n}</span>;
    const r = n / cap;
    return <span className={`rounded px-1.5 py-0.5 text-xs font-medium ${r >= 1 ? 'bg-red-100 text-red-700' : r >= 0.8 ? 'bg-amber-100 text-amber-800' : 'bg-green-100 text-green-700'}`}>{n}/{cap}</span>;
  };
  let used = 0, cap = 0; for (const { g, load } of rows) if (g.capacity) for (const d of days) if (load[d]) { used += load[d]; cap += g.capacity; }
  return (
    <div className="space-y-3">
      <div className="grid gap-3 sm:grid-cols-3">
        <Kpi label="Ocupación general" value={cap ? pct(used, cap) : '—'} sub={`${used} lugares ocupados de ${cap} (días con clase y cupo definido)`} />
        <Kpi label="Grupos llenos" value={rows.filter(({ g, load }) => g.capacity && days.some(d => (load[d] ?? 0) >= g.capacity!)).length} tone="red" />
        <Kpi label="Grupos sin cupo definido" value={rows.filter(r => !r.g.capacity).length} sub="defínelo en Cobranza → Grupos y cupo" />
      </div>
      <div className="overflow-x-auto rounded-2xl bg-white shadow-sm"><table className="w-full text-sm">
        <thead className="bg-slate-50 text-left text-xs uppercase text-slate-500"><tr><th className="px-3 py-2">Clase</th><th className="px-3 py-2">Horario</th>{ids.length > 1 && <th className="px-3 py-2">Sucursal</th>}
          {days.map(d => <th key={d} className="px-2 py-2 text-center">{WD[d]}</th>)}</tr></thead>
        <tbody>{rows.map(({ g, load }) => <tr key={g.id} className="border-t"><td className="px-3 py-1.5 font-medium">{g.activity}</td><td className="px-3 py-1.5 text-xs">{g.start_time}–{g.end_time}</td>
          {ids.length > 1 && <td className="px-3 py-1.5 text-xs">{names[g.company_id]}</td>}{days.map(d => <td key={d} className="px-2 py-1.5 text-center">{cell(load[d], g.capacity)}</td>)}</tr>)}</tbody></table></div>
      <p className="text-xs text-slate-500">Cuenta las alumnas con plan en ese grupo y día, más las de la última lista de EVO. Verde: hay lugar · amarillo: 80 % o más · rojo: lleno.</p>
    </div>
  );
}

function Attendance({ ids, month }: { ids: string[]; month: string }) {
  interface A { student_id: string; class_id: string; date: string; arrival: string | null; extra: boolean; annulled: boolean }
  const { data: d } = useCached<{ att: A[]; cls: Record<string, string>; stu: Record<string, string> }>(`asistencia|${ids.join(',')}|${month}`, async () => {
      const out: A[] = [];
      for (let p = 0; ; p++) {
        const r = await supabase.from('student_attendance_latest').select('student_id,class_id,date,arrival,extra,annulled').in('company_id', ids).gte('date', `${month}-01`).lte('date', lastDay(month)).order('date').range(p * 1000, p * 1000 + 999);
        out.push(...((r.data as A[]) ?? [])); if ((r.data ?? []).length < 1000) break;
      }
      const [c, s] = await Promise.all([supabase.from('class_groups').select('id,activity,start_time').in('company_id', ids),
        supabase.from('students').select('id,full_name').in('id', [...new Set(out.map(a => a.student_id))].slice(0, 900))]);
      return { att: out.filter(a => !a.annulled), cls: Object.fromEntries(((c.data ?? []) as { id: string; activity: string; start_time: string }[]).map(x => [x.id, `${x.activity} ${x.start_time}`])),
        stu: Object.fromEntries(((s.data ?? []) as { id: string; full_name: string }[]).map(x => [x.id, x.full_name])) };
  });
  if (!d) return <p className="text-sm text-slate-400">Calculando…</p>;
  const came = d.att.filter(a => a.arrival), missed = d.att.filter(a => !a.arrival);
  const byClass = new Map<string, { c: number; t: number }>(); for (const a of d.att.filter(a => !a.extra)) { const x = byClass.get(a.class_id) ?? { c: 0, t: 0 }; x.t++; if (a.arrival) x.c++; byClass.set(a.class_id, x); }
  const byStu = new Map<string, number>(); for (const a of missed) byStu.set(a.student_id, (byStu.get(a.student_id) ?? 0) + 1);
  const regular = d.att.filter(a => !a.extra);
  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-4">
        <Kpi label="Asistencia del mes" value={pct(regular.filter(a => a.arrival).length, regular.length)} sub={`${regular.length} lugares en lista`} />
        <Kpi label="Asistencias" value={came.length} tone="green" />
        <Kpi label="Faltas" value={missed.length} tone={missed.length ? 'red' : undefined} />
        <Kpi label="Vinieron un día que no les tocaba" value={d.att.filter(a => a.extra).length} />
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <div className="rounded-2xl bg-white p-4 shadow-sm"><h4 className="mb-3 text-sm font-semibold">Asistencia por clase</h4>
          <Bars rows={[...byClass.entries()].map(([id, x]) => ({ label: d.cls[id] ?? '—', value: x.t ? Math.round((x.c / x.t) * 1000) / 10 : 0, hint: `${x.c}/${x.t}` })).sort((a, b) => a.value - b.value)} fmt={n => `${n} %`} /></div>
        <div className="rounded-2xl bg-white p-4 shadow-sm"><h4 className="mb-3 text-sm font-semibold">Más faltas en el mes</h4>
          <Bars rows={[...byStu.entries()].sort((a, b) => b[1] - a[1]).slice(0, 15).map(([id, value]) => ({ label: d.stu[id] ?? '—', value }))} />
          {!byStu.size && <p className="text-sm text-slate-400">Sin faltas.</p>}</div>
      </div>
      <p className="text-xs text-slate-500">Sale de las listas que se pasan en Alumnas. Si un día no se pasó lista, ese día no cuenta.</p>
    </div>
  );
}

function Prospects({ ids, month }: { ids: string[]; month: string }) {
  interface T { id: string; student_id: string; date: string; attended: boolean | null; students: { full_name: string; kind: string; became_student_on: string | null; source: string | null } }
  const { data: rows } = useCached<T[]>(`prospectos|${ids.join(',')}|${month}`, async () => {
    const r = await supabase.from('trial_classes').select('id,student_id,date,attended,students!inner(full_name,kind,became_student_on,source)').in('company_id', ids).is('cancelled_at', null)
      .gte('date', `${month}-01`).lte('date', lastDay(month)).order('date');
    return (r.data as unknown as T[]) ?? [];
  });
  if (!rows) return <p className="text-sm text-slate-400">Calculando…</p>;
  const went = rows.filter(r => r.attended), signed = rows.filter(r => r.students.kind === 'alumna');
  const src = new Map<string, number>(); for (const r of rows) src.set(r.students.source || 'Sin dato', (src.get(r.students.source || 'Sin dato') ?? 0) + 1);
  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-4">
        <Kpi label="Clases muestra agendadas" value={rows.length} />
        <Kpi label="Vinieron" value={went.length} sub={pct(went.length, rows.length)} />
        <Kpi label="Se inscribieron" value={signed.length} tone="green" sub={`conversión ${pct(signed.length, rows.length)}`} />
        <Kpi label="Pendientes de inscribir" value={went.length - went.filter(r => r.students.kind === 'alumna').length} sub="vinieron y no se han inscrito" />
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <div className="rounded-2xl bg-white p-4 shadow-sm"><h4 className="mb-2 text-sm font-semibold">Clases muestra del mes</h4>
          <div className="max-h-96 overflow-y-auto">{rows.map(r => <p key={r.id} className="flex justify-between border-b py-1 text-sm last:border-0"><span><PersonLink kind="student" id={r.student_id}>{r.students.full_name}</PersonLink></span>
            <span className="text-xs">{r.date} · {r.attended === null ? 'sin registrar' : r.attended ? 'vino' : 'no vino'}{r.students.kind === 'alumna' ? ' · ✅ inscrita' : ''}</span></p>)}
            {!rows.length && <p className="text-sm text-slate-400">Sin clases muestra.</p>}</div></div>
        <div className="rounded-2xl bg-white p-4 shadow-sm"><h4 className="mb-3 text-sm font-semibold">¿Cómo se enteraron?</h4>
          <Bars rows={[...src.entries()].sort((a, b) => b[1] - a[1]).map(([label, value]) => ({ label, value }))} /></div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- Junta mensual (imprimible)
interface Fin { flow: number; other: number; exAdmin: number; exCost: number; exInv: number; payAdmin: number; payCost: number; owedNow: number;
  fb: { kind: string; status: string }[]; trials: { attended: boolean | null; kind: string }[]; events: { name: string; inc: number; exp: number }[]; attPct: number | null }
async function loadFin(ids: string[], ym: string): Promise<Fin> {
  const from = `${ym}-01`, to = lastDay(ym);
  const [pays, pre, lines, ex, cats, fb, tr, evs, att, bal, ...pay] = await Promise.all([
    supabase.from('sale_payments').select('amount_cents,sales!inner(company_id,cancelled_at)').in('sales.company_id', ids).is('sales.cancelled_at', null).gte('paid_on', from).lte('paid_on', to),
    supabase.from('plan_prepayments').select('total_cents').in('company_id', ids).is('cancelled_at', null).gte('paid_on', from).lte('paid_on', to),
    supabase.from('sale_lines').select('kind,amount_cents,sales!inner(company_id,cancelled_at,sold_on)').in('sales.company_id', ids).is('sales.cancelled_at', null)
      .not('kind', 'in', '(mensualidad,cambio_plan,saldo_favor)').gte('sales.sold_on', from).lte('sales.sold_on', to),
    supabase.rpc('expense_shares', { p_companies: ids, p_from: from, p_to: from }),
    supabase.from('expense_categories').select('id,kind').in('company_id', ids),
    supabase.from('parent_feedback').select('kind,status').in('company_id', ids).gte('received_on', from).lte('received_on', to),
    supabase.from('trial_classes').select('attended,students!inner(kind)').in('company_id', ids).is('cancelled_at', null).gte('date', from).lte('date', to),
    supabase.from('events').select('id,name').in('company_id', ids).gte('date', from).lte('date', to),
    supabase.from('student_attendance_latest').select('arrival,extra,annulled').in('company_id', ids).gte('date', from).lte('date', to).eq('annulled', false).eq('extra', false).limit(20000),
    supabase.from('sale_balances').select('balance_cents').in('company_id', ids).gt('balance_cents', 0),
    ...ids.map(c => supabase.rpc('payroll_expense', { p_company: c, p_month: from }))]);
  const sum = (r: { data: unknown }, k = 'amount_cents') => ((r.data ?? []) as Record<string, number>[]).reduce((n, x) => n + Number(x[k]), 0);
  void cats;
  const exr = (ex.data ?? []) as { amount_cents: number; kind: string }[];   // incluye la parte de gastos compartidos
  const exk = (k: string) => exr.filter(e => (e.kind ?? 'administrativo') === k).reduce((n, e) => n + Number(e.amount_cents), 0);
  const prow = pay.flatMap(r => (r.data ?? []) as { kind: string; gross_cents: number }[]);
  const evList = (evs.data ?? []) as { id: string; name: string }[];
  let events: Fin['events'] = [];
  if (evList.length) {
    const evIds = evList.map(e => e.id);
    const [si, se] = await Promise.all([supabase.from('sale_lines').select('event_id,amount_cents,sales!inner(cancelled_at)').in('event_id', evIds).is('sales.cancelled_at', null),
      supabase.from('expenses').select('event_id,amount_cents').in('event_id', evIds).is('cancelled_at', null).eq('status', 'aprobado')]);
    events = evList.map(e => ({ name: e.name, inc: ((si.data ?? []) as { event_id: string; amount_cents: number }[]).filter(x => x.event_id === e.id).reduce((n, x) => n + Number(x.amount_cents), 0),
      exp: ((se.data ?? []) as { event_id: string; amount_cents: number }[]).filter(x => x.event_id === e.id).reduce((n, x) => n + Number(x.amount_cents), 0) }));
  }
  const a = (att.data ?? []) as { arrival: string | null }[];
  return { flow: sum(pays) + sum(pre, 'total_cents'), other: sum(lines), exAdmin: exk('administrativo'), exCost: exk('costo'), exInv: exk('inversion'),
    payAdmin: prow.filter(r => r.kind === 'administrativo').reduce((n, r) => n + Number(r.gross_cents), 0), payCost: prow.filter(r => r.kind === 'costo').reduce((n, r) => n + Number(r.gross_cents), 0),
    owedNow: sum(bal, 'balance_cents'), fb: (fb.data ?? []) as Fin['fb'], trials: ((tr.data ?? []) as unknown as { attended: boolean | null; students: { kind: string } }[]).map(t => ({ attended: t.attended, kind: t.students.kind })),
    events, attPct: a.length ? a.filter(x => x.arrival).length / a.length : null };
}
function Meeting({ d, ids, month, names }: { d: Data; ids: string[]; month: string; names: Record<string, string> }) {
  const { data: f, err } = useCached<[Fin, Fin]>(`junta|${ids.join(',')}|${month}`, () => Promise.all([loadFin(ids, month), loadFin(ids, addM(month, -1))]));
  if (err) return <p className="rounded bg-red-50 p-2 text-sm text-red-700">{err}</p>;
  if (!f) return <p className="text-sm text-slate-400">Armando el reporte…</p>;
  const [c, p] = f; const m = monthStats(d, month), pm = monthStats(d, addM(month, -1));
  const inc = (x: Fin, st: ReturnType<typeof monthStats>) => st.income + x.other;
  const costs = (x: Fin) => x.exCost + x.payCost, admin = (x: Fin) => x.exAdmin + x.payAdmin;
  const profit = (x: Fin, st: ReturnType<typeof monthStats>) => inc(x, st) - costs(x) - admin(x);
  const avg = m.subs.length ? m.income / m.subs.length : 0; const be = avg ? Math.ceil((costs(c) + admin(c)) / avg) : 0;
  const reasons = new Map<string, number>(); for (const s of m.bajas) reasons.set(s.withdrawal_reason ?? 'Sin motivo', (reasons.get(s.withdrawal_reason ?? 'Sin motivo') ?? 0) + 1);
  const Row = ({ l, a, b, fmt = String, good = 'up' }: { l: string; a: number; b: number; fmt?: (n: number) => string; good?: 'up' | 'down' }) => {
    const dlt = a - b; const ok = good === 'up' ? dlt >= 0 : dlt <= 0;
    return <tr className="border-t"><td className="py-1.5">{l}</td><td className="py-1.5 text-right font-semibold">{fmt(a)}</td><td className="py-1.5 text-right text-slate-500">{fmt(b)}</td>
      <td className={`py-1.5 text-right text-xs ${dlt === 0 ? 'text-slate-400' : ok ? 'text-green-700' : 'text-red-700'}`}>{dlt === 0 ? '=' : `${dlt > 0 ? '▲' : '▼'} ${fmt(Math.abs(dlt))}`}</td></tr>;
  };
  const Sec = ({ t, children }: { t: string; children: React.ReactNode }) => <div className="break-inside-avoid rounded-2xl bg-white p-4 shadow-sm print:border print:shadow-none">
    <h4 className="mb-1 font-semibold">{t}</h4><table className="w-full text-sm"><thead className="text-xs text-slate-500"><tr><th className="text-left font-normal"></th><th className="text-right font-normal">{ml(month)}</th>
      <th className="text-right font-normal">{ml(addM(month, -1))}</th><th className="text-right font-normal">cambio</th></tr></thead><tbody>{children}</tbody></table></div>;
  const pct = (n: number) => `${(n * 100).toFixed(1)} %`;
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2 print:hidden"><p className="text-sm text-slate-600">Reporte para la junta de {ml(month)} · {ids.map(i => names[i]).join(' + ')}</p>
        <button className="ml-auto rounded-xl border px-3 py-2 text-sm" onClick={() => window.print()}>🖨️ Imprimir / guardar PDF</button></div>
      <h2 className="hidden text-xl font-bold print:block">Junta mensual · {ml(month)} · {ids.map(i => names[i]).join(' + ')}</h2>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Kpi label="Utilidad del mes" value={money(profit(c, m))} sub={`margen ${inc(c, m) ? pct(profit(c, m) / inc(c, m)) : '—'}`} tone={profit(c, m) >= 0 ? 'green' : 'red'} />
        <Kpi label="Alumnas activas" value={m.active.length} sub={`+${m.altas.length} altas · −${m.bajas.length} bajas`} />
        <Kpi label="Punto de equilibrio" value={be ? `${be} planes` : '—'} sub={be ? (m.subs.length >= be ? `sobran ${m.subs.length - be}` : `faltan ${be - m.subs.length}`) : ''} tone={be ? (m.subs.length >= be ? 'green' : 'red') : undefined} />
        <Kpi label="Adeudo por cobrar (hoy)" value={money(c.owedNow)} sub="recibos con saldo" tone={c.owedNow ? 'red' : undefined} />
      </div>
      <div className="grid gap-4 lg:grid-cols-2 print:grid-cols-2">
        <Sec t="Alumnas"><Row l="Activas al cierre" a={m.active.length} b={pm.active.length} /><Row l="Altas" a={m.altas.length} b={pm.altas.length} />
          <Row l="Bajas" a={m.bajas.length} b={pm.bajas.length} good="down" /><Row l="Retención %" a={Math.round(m.retention * 1000) / 10} b={Math.round(pm.retention * 1000) / 10} fmt={n => `${n} %`} />
          <Row l="Con plan" a={m.withPlan} b={pm.withPlan} />{c.attPct !== null && <Row l="Asistencia a clases %" a={Math.round((c.attPct ?? 0) * 1000) / 10} b={Math.round((p.attPct ?? 0) * 1000) / 10} fmt={n => `${n} %`} />}</Sec>
        <Sec t="Dinero"><Row l="Venta de planes" a={m.income} b={pm.income} fmt={money} /><Row l="Otras ventas (productos, eventos, anualidad)" a={c.other} b={p.other} fmt={money} />
          <Row l="Costos (maestros y directos)" a={costs(c)} b={costs(p)} fmt={money} good="down" /><Row l="Gastos administrativos" a={admin(c)} b={admin(p)} fmt={money} good="down" />
          <Row l="Utilidad" a={profit(c, m)} b={profit(p, pm)} fmt={money} /><Row l="Flujo de caja (lo que entró)" a={c.flow} b={p.flow} fmt={money} />
          {(c.exInv > 0 || p.exInv > 0) && <Row l="Inversión" a={c.exInv} b={p.exInv} fmt={money} good="down" />}</Sec>
        <Sec t="Planes"><Row l="Planes activos" a={m.subs.length} b={pm.subs.length} /><Row l="Precio promedio por plan" a={avg} b={pm.subs.length ? pm.income / pm.subs.length : 0} fmt={money} />
          <Row l="Planes para punto de equilibrio" a={be} b={0} good="down" /></Sec>
        <Sec t="Prospectos y quejas"><Row l="Clases muestra" a={c.trials.length} b={p.trials.length} /><Row l="Se inscribieron" a={c.trials.filter(t => t.kind === 'alumna').length} b={p.trials.filter(t => t.kind === 'alumna').length} />
          <Row l="Quejas" a={c.fb.filter(x => x.kind === 'queja').length} b={p.fb.filter(x => x.kind === 'queja').length} good="down" />
          <Row l="Quejas sin cerrar" a={c.fb.filter(x => x.kind === 'queja' && !['atendida', 'cerrada'].includes(x.status)).length} b={p.fb.filter(x => x.kind === 'queja' && !['atendida', 'cerrada'].includes(x.status)).length} good="down" />
          <Row l="Sugerencias y felicitaciones" a={c.fb.filter(x => x.kind !== 'queja').length} b={p.fb.filter(x => x.kind !== 'queja').length} /></Sec>
      </div>
      <div className="grid gap-4 lg:grid-cols-2 print:grid-cols-2">
        <div className="break-inside-avoid rounded-2xl bg-white p-4 text-sm shadow-sm print:border print:shadow-none"><h4 className="mb-1 font-semibold">Motivos de baja</h4>
          {[...reasons.entries()].sort((a, b) => b[1] - a[1]).map(([r, n]) => <p key={r} className="flex justify-between"><span>{r}</span><b>{n}</b></p>)}{!m.bajas.length && <p className="text-slate-400">Sin bajas.</p>}</div>
        <div className="break-inside-avoid rounded-2xl bg-white p-4 text-sm shadow-sm print:border print:shadow-none"><h4 className="mb-1 font-semibold">Eventos del mes</h4>
          {c.events.map(e => <p key={e.name} className="flex justify-between"><span>{e.name}</span><span>{money(e.inc)} − {money(e.exp)} = <b className={e.inc - e.exp >= 0 ? 'text-green-700' : 'text-red-700'}>{money(e.inc - e.exp)}</b></span></p>)}
          {!c.events.length && <p className="text-slate-400">Sin eventos con fecha en este mes.</p>}</div>
      </div>
      <p className="text-xs text-slate-500 print:hidden">Compara contra el mes anterior. La utilidad usa la venta de planes del mes (aunque se haya pagado antes), otras ventas, la nómina autorizada (maestros como costo, staff como gasto) y los gastos registrados; la inversión va aparte.</p>
    </div>
  );
}
