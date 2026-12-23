import { useCallback, useEffect, useMemo, useState } from 'react';
import { supabase } from '../lib/supabase';
import { useAuth } from '../lib/auth';
import { PersonLink } from '../lib/person';

// Asistencia del personal: registro manual de llegadas (para compararlo con el reloj) y días inhábiles / vacaciones.
const field = 'rounded-lg border border-slate-300 px-2 py-1.5 text-sm';
const todayMx = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Mexico_City' });
const nowHM = () => new Date().toLocaleTimeString('en-GB', { timeZone: 'America/Mexico_City', hour: '2-digit', minute: '2-digit' });
interface Emp { id: string; full_name: string; department_id: string | null; group_id: string | null }

// ---------------------------------------------------------------- Registro manual
export function ManualPunches({ companyId }: { companyId: string }) {
  const { can } = useAuth(); const canAdd = can('manual_punches', 'create');
  const [date, setDate] = useState(todayMx()); const [q, setQ] = useState('');
  const [emps, setEmps] = useState<Emp[]>([]); const [rows, setRows] = useState<{ id: string; employee_id: string; time: string; kind: string; author_name: string | null }[]>([]);
  const [times, setTimes] = useState<Record<string, string>>({}); const [msg, setMsg] = useState<string | null>(null);
  const load = useCallback(async () => {
    const [e, m] = await Promise.all([
      supabase.from('employees').select('id,full_name,department_id,group_id').eq('company_id', companyId).eq('state', 'activo').order('full_name'),
      supabase.from('manual_punches').select('id,employee_id,time,kind,author_name').eq('company_id', companyId).eq('date', date).is('cancelled_at', null).order('time'),
    ]);
    if (m.error) setMsg(m.error.message);
    setEmps((e.data as Emp[]) ?? []); setRows((m.data ?? []) as typeof rows);
  }, [companyId, date]);
  useEffect(() => { load(); }, [load]);
  async function add(emp: Emp, kind: 'entrada' | 'salida') {
    setMsg(null);
    const time = times[`${emp.id}|${kind}`] || (date === todayMx() ? nowHM() : '');
    if (!time) return setMsg('Escribe la hora.');
    const { error } = await supabase.from('manual_punches').insert({ company_id: companyId, employee_id: emp.id, date, time, kind });
    if (error) setMsg(error.message); else { setTimes(t => ({ ...t, [`${emp.id}|${kind}`]: '' })); load(); }
  }
  async function annul(id: string) {
    const r = prompt('¿Por qué se anula este registro?'); if (!r?.trim()) return;
    const { error } = await supabase.from('manual_punches').update({ cancelled_at: new Date().toISOString(), cancel_reason: r.trim() }).eq('id', id);
    if (error) setMsg(error.message); else load();
  }
  const list = emps.filter(e => !q || e.full_name.toLowerCase().includes(q.toLowerCase()));
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2 rounded-xl bg-white p-3 shadow-sm">
        <input type="date" className={field} value={date} onChange={e => setDate(e.target.value)} />
        <input className={`${field} w-56`} placeholder="Buscar persona" value={q} onChange={e => setQ(e.target.value)} />
        <span className="text-sm text-slate-500">{new Set(rows.filter(r => r.kind === 'entrada').map(r => r.employee_id)).size} de {emps.length} con llegada registrada</span>
      </div>
      {msg && <p className="rounded bg-red-50 p-2 text-sm text-red-700">{msg}</p>}
      <div className="divide-y divide-slate-100 overflow-hidden rounded-xl bg-white shadow-sm">
        {list.map(e => { const mine = rows.filter(r => r.employee_id === e.id); const arrived = mine.some(r => r.kind === 'entrada'); return (
          <div key={e.id} className={`flex flex-wrap items-center gap-2 px-3 py-2 ${arrived ? 'bg-green-50/50' : ''}`}>
            <span className="min-w-0 flex-1 text-sm font-medium"><PersonLink kind="employee" id={e.id}>{e.full_name}</PersonLink>
              <span className="ml-2 font-normal">{mine.map(r => <span key={r.id} className={`mr-1 inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs ${r.kind === 'entrada' ? 'bg-green-100 text-green-800' : 'bg-slate-100 text-slate-700'}`}>
                {r.kind === 'entrada' ? '↘' : '↗'} {r.time}{canAdd && <button className="text-slate-400 hover:text-red-600" title="Anular" onClick={() => annul(r.id)}>✕</button>}</span>)}</span></span>
            {canAdd && (['entrada', 'salida'] as const).map(k => <span key={k} className="flex items-center gap-1">
              <input type="time" className="w-24 rounded border px-1 py-1 text-xs" value={times[`${e.id}|${k}`] ?? ''} placeholder={date === todayMx() ? 'ahora' : ''}
                onChange={ev => setTimes(t => ({ ...t, [`${e.id}|${k}`]: ev.target.value }))} title={date === todayMx() ? 'Déjalo vacío para usar la hora actual' : 'Hora'} />
              <button className={`rounded-lg px-3 py-1.5 text-xs font-medium ${k === 'entrada' ? 'bg-green-600 text-white' : 'border'}`} onClick={() => add(e, k)}>{k === 'entrada' ? 'Llegó' : 'Salió'}</button></span>)}
          </div>); })}
        {!list.length && <p className="p-4 text-sm text-slate-400">Sin personal activo.</p>}
      </div>
      <p className="text-xs text-slate-500">Lo que se anote aquí se compara con el reloj checador en «Revisar excepciones»: ahí se ve cada hora con su origen (🕐 reloj o ✍️ quien la anotó) y, si no coinciden, se puede usar el registro manual. Para anotar se necesita el permiso «Registro manual de llegadas».</p>
    </div>
  );
}

// ---------------------------------------------------------------- Días inhábiles y vacaciones
const KINDS: [string, string][] = [['inhabil', 'Día inhábil'], ['vacaciones', 'Vacaciones'], ['permiso', 'Permiso'], ['incapacidad', 'Incapacidad']];
interface Off { id: string; kind: string; title: string; date_from: string; date_to: string; paid: boolean; all_employees: boolean; employee_ids: string[]; department_ids: string[]; group_ids: string[];
  note: string | null; author_name: string | null; cancelled_at: string | null; cancel_reason: string | null }
export function DayOffs({ companyId }: { companyId: string }) {
  const { can } = useAuth(); const canEdit = can('payroll_hours', 'edit') || can('payroll', 'edit');
  const [rows, setRows] = useState<Off[]>([]); const [emps, setEmps] = useState<Emp[]>([]);
  const [deps, setDeps] = useState<{ id: string; name: string }[]>([]); const [grps, setGrps] = useState<{ id: string; name: string }[]>([]);
  const [msg, setMsg] = useState<string | null>(null); const [form, setForm] = useState(false); const [old, setOld] = useState(false);
  const load = useCallback(async () => {
    const [o, e, d, g] = await Promise.all([
      supabase.from('day_offs').select('*').eq('company_id', companyId).order('date_from', { ascending: false }).limit(300),
      supabase.from('employees').select('id,full_name,department_id,group_id').eq('company_id', companyId).eq('state', 'activo').order('full_name'),
      supabase.from('departments').select('id,name').eq('company_id', companyId).eq('is_active', true).order('name'),
      supabase.from('groups').select('id,name').eq('company_id', companyId).eq('is_active', true).order('name'),
    ]);
    if (o.error) setMsg(o.error.message);
    setRows((o.data as Off[]) ?? []); setEmps((e.data as Emp[]) ?? []); setDeps(d.data ?? []); setGrps(g.data ?? []);
  }, [companyId]);
  useEffect(() => { load(); }, [load]);
  const t = todayMx();
  const who = (o: Off) => o.all_employees ? 'Todo el personal' : [...o.department_ids.map(id => deps.find(x => x.id === id)?.name ?? 'depto.'), ...o.group_ids.map(id => grps.find(x => x.id === id)?.name ?? 'grupo'),
    ...o.employee_ids.map(id => emps.find(x => x.id === id)?.full_name ?? 'empleado')].join(', ');
  async function cancel(o: Off) {
    const r = prompt('¿Por qué se cancela?'); if (!r?.trim()) return;
    const { error } = await supabase.from('day_offs').update({ cancelled_at: new Date().toISOString(), cancel_reason: r.trim() }).eq('id', o.id);
    if (error) setMsg(error.message); else load();
  }
  const live = rows.filter(o => !o.cancelled_at && o.date_to >= addD(t, -45)); const past = rows.filter(o => !live.includes(o));
  const card = (o: Off) => <div key={o.id} className={`flex flex-wrap items-start gap-2 rounded-xl bg-white p-3 text-sm shadow-sm ${o.cancelled_at ? 'opacity-50' : ''}`}>
    <span className={`rounded-full px-2 py-0.5 text-xs ${o.kind === 'vacaciones' ? 'bg-teal-100 text-teal-800' : o.kind === 'inhabil' ? 'bg-violet-100 text-violet-800' : 'bg-sky-100 text-sky-800'}`}>{KINDS.find(k => k[0] === o.kind)?.[1]}</span>
    <div className="min-w-0 flex-1"><p className="font-medium">{o.title} <span className="font-normal text-slate-500">· {o.date_from === o.date_to ? o.date_from : `${o.date_from} al ${o.date_to}`}</span></p>
      <p className="text-xs text-slate-600">{who(o)} · {o.paid ? <b className="text-green-700">se paga</b> : <b className="text-amber-700">no se paga</b>}{o.note ? ` · ${o.note}` : ''}</p>
      <p className="text-[11px] text-slate-400">{o.author_name}{o.cancelled_at ? ` · cancelado: ${o.cancel_reason}` : ''}</p></div>
    {canEdit && !o.cancelled_at && <button className="text-xs text-red-600 underline" onClick={() => cancel(o)}>Cancelar</button>}
  </div>;
  return (
    <div className="space-y-3">
      {canEdit && <button className="rounded-xl bg-brand px-4 py-2 text-sm text-white" onClick={() => setForm(true)}>+ Día inhábil, vacaciones o permiso</button>}
      {form && <OffForm companyId={companyId} emps={emps} deps={deps} grps={grps} onClose={() => setForm(false)} onDone={() => { setForm(false); load(); }} />}
      {msg && <p className="rounded bg-red-50 p-2 text-sm text-red-700">{msg}</p>}
      {live.map(card)}
      {!live.length && <p className="rounded-xl border border-dashed bg-white p-4 text-sm text-slate-500">No hay días inhábiles ni vacaciones próximos.</p>}
      {past.length > 0 && <button className="text-sm text-slate-500 underline" onClick={() => setOld(!old)}>{old ? 'Ocultar' : 'Ver'} anteriores y cancelados ({past.length})</button>}
      {old && past.map(card)}
      <p className="text-xs text-slate-500">En la nómina: «se paga» = ese día se paga según su horario aunque no cheque; «no se paga» = no se pagan horas ese día (si trabajó, se paga lo trabajado). En ningún caso cuenta como falta. Se ven en el calendario de la nómina de cada quien. Se aplican al recalcular la nómina.</p>
    </div>
  );
}
const addD = (s: string, n: number) => new Date(new Date(`${s}T12:00:00Z`).getTime() + n * 86400000).toISOString().slice(0, 10);

export function OffForm({ companyId, emps, deps, grps, onClose, onDone, defDate }: { companyId: string; emps: Emp[]; deps: { id: string; name: string }[]; grps: { id: string; name: string }[]; onClose: () => void; onDone: () => void; defDate?: string }) {
  const [f, setF] = useState({ kind: 'inhabil', title: '', from: defDate ?? todayMx(), to: defDate ?? todayMx(), paid: true, all: true, note: '' });
  const [sel, setSel] = useState<{ e: Set<string>; d: Set<string>; g: Set<string> }>({ e: new Set(), d: new Set(), g: new Set() });
  const [q, setQ] = useState(''); const [msg, setMsg] = useState<string | null>(null); const [busy, setBusy] = useState(false);
  const tog = (k: 'e' | 'd' | 'g', id: string) => setSel(s => { const n = new Set(s[k]); if (n.has(id)) n.delete(id); else n.add(id); return { ...s, [k]: n }; });
  const count = useMemo(() => f.all ? emps.length : emps.filter(e => sel.e.has(e.id) || (e.department_id && sel.d.has(e.department_id)) || (e.group_id && sel.g.has(e.group_id))).length, [f.all, sel, emps]);
  async function save() {
    setMsg(null); if (!f.title.trim()) return setMsg('Ponle un nombre (ej. Navidad, Vacaciones de Ana).');
    if (!f.all && !sel.e.size && !sel.d.size && !sel.g.size) return setMsg('Elige a quién aplica.');
    setBusy(true);
    const { error } = await supabase.from('day_offs').insert({ company_id: companyId, kind: f.kind, title: f.title.trim(), date_from: f.from, date_to: f.to < f.from ? f.from : f.to, paid: f.paid,
      all_employees: f.all, employee_ids: f.all ? [] : [...sel.e], department_ids: f.all ? [] : [...sel.d], group_ids: f.all ? [] : [...sel.g], note: f.note.trim() || null });
    setBusy(false); if (error) setMsg(error.message); else onDone();
  }
  const chip = (k: 'e' | 'd' | 'g', id: string, name: string) => <label key={id} className={`cursor-pointer rounded-full border px-2.5 py-1 text-xs ${sel[k].has(id) ? 'border-brand bg-brand/10 text-brand' : 'border-slate-200'}`}>
    <input type="checkbox" className="hidden" checked={sel[k].has(id)} onChange={() => tog(k, id)} />{name}</label>;
  return (
    <div className="space-y-3 rounded-xl border border-brand/30 bg-white p-4 shadow-sm">
      <div className="flex flex-wrap items-end gap-2">
        <label className="text-xs">Tipo<select className={`${field} block`} value={f.kind} onChange={e => setF({ ...f, kind: e.target.value, paid: e.target.value !== 'permiso' })}>{KINDS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
        <label className="text-xs">Nombre<input className={`${field} block w-56`} placeholder="Navidad / Vacaciones de diciembre" value={f.title} onChange={e => setF({ ...f, title: e.target.value })} /></label>
        <label className="text-xs">Desde<input type="date" className={`${field} block`} value={f.from} onChange={e => setF({ ...f, from: e.target.value, to: f.to < e.target.value ? e.target.value : f.to })} /></label>
        <label className="text-xs">Hasta<input type="date" className={`${field} block`} value={f.to} onChange={e => setF({ ...f, to: e.target.value })} /></label>
        <label className="text-xs">En la nómina<select className={`${field} block`} value={f.paid ? 'si' : 'no'} onChange={e => setF({ ...f, paid: e.target.value === 'si' })}><option value="si">Se paga</option><option value="no">No se paga</option></select></label>
      </div>
      <div className="space-y-2">
        <p className="text-sm font-medium">¿A quién aplica? <span className="font-normal text-slate-500">({count} persona{count === 1 ? '' : 's'})</span></p>
        <div className="flex gap-2 text-sm"><label className="flex items-center gap-1"><input type="radio" checked={f.all} onChange={() => setF({ ...f, all: true })} />Todo el personal</label>
          <label className="flex items-center gap-1"><input type="radio" checked={!f.all} onChange={() => setF({ ...f, all: false })} />Elegir departamentos, grupos o personas</label></div>
        {!f.all && <div className="space-y-2 rounded-lg bg-slate-50 p-2">
          {deps.length > 0 && <div className="flex flex-wrap gap-1"><span className="text-[11px] text-slate-500">Departamentos:</span>{deps.map(d => chip('d', d.id, d.name))}</div>}
          {grps.length > 0 && <div className="flex flex-wrap gap-1"><span className="text-[11px] text-slate-500">Grupos:</span>{grps.map(g => chip('g', g.id, g.name))}</div>}
          <input className={`${field} w-full`} placeholder="Buscar persona" value={q} onChange={e => setQ(e.target.value)} />
          <div className="flex max-h-40 flex-wrap gap-1 overflow-y-auto">{emps.filter(e => !q || e.full_name.toLowerCase().includes(q.toLowerCase())).map(e => chip('e', e.id, e.full_name))}</div>
        </div>}
      </div>
      <input className={`${field} w-full`} placeholder="Nota (opcional)" value={f.note} onChange={e => setF({ ...f, note: e.target.value })} />
      {msg && <p className="rounded bg-red-50 p-2 text-sm text-red-700">{msg}</p>}
      <div className="flex gap-2"><button className="rounded-lg bg-brand px-4 py-2 text-sm text-white disabled:opacity-50" disabled={busy} onClick={save}>Guardar</button><button className="rounded-lg border px-4 py-2 text-sm" onClick={onClose}>Cancelar</button></div>
    </div>
  );
}
