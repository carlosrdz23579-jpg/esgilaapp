import { useCallback, useEffect, useState } from 'react';
import { supabase } from '../lib/supabase';
import { useAuth } from '../lib/auth';
import { refreshUnread } from '../lib/unread';
import { Modal } from './ui';

// Pendientes: todo lo que te falta hacer o autorizar en la app (ligado a cada apartado) + tareas propias y asignadas.
const go = (k: string, tab?: [string, string]) => { if (tab) try { localStorage.setItem(`esgila:${tab[0]}`, JSON.stringify(tab[1])); } catch { /* */ } window.dispatchEvent(new CustomEvent('esgila:go', { detail: k })); };
const todayMx = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Mexico_City' });
const field = 'w-full rounded-xl border border-slate-200 px-3 py-2 text-sm';
interface Task { id: string; company_id: string | null; title: string; notes: string | null; due_on: string | null; assigned_to: string; created_by: string; author_name: string | null; assignee_name: string | null;
  created_at: string; done_at: string | null; done_note: string | null; cancelled_at: string | null; cancel_reason: string | null }
interface Item { key: string; label: string; count: number; hint?: string; tone: 'red' | 'amber' | 'blue'; act: () => void }

export default function Tasks() {
  const { user, can, companies, companyId } = useAuth();
  const isDir = user?.role === 'director';
  const [items, setItems] = useState<Item[] | null>(null);
  const [tasks, setTasks] = useState<Task[]>([]); const [view, setView] = useState<'mias' | 'asignadas' | 'todas'>('mias'); const [showDone, setShowDone] = useState(false);
  const [form, setForm] = useState(false); const [open, setOpen] = useState<Task | null>(null); const [msg, setMsg] = useState<string | null>(null);
  const ids = companyId === 'all' ? companies.map(c => c.id) : [companyId];

  const loadTasks = useCallback(async () => {
    const r = await supabase.from('tasks').select('*').order('done_at', { ascending: true, nullsFirst: true }).order('due_on', { ascending: true, nullsFirst: false }).limit(500);
    if (r.error) setMsg(r.error.message); else setTasks((r.data as Task[]) ?? []);
  }, []);
  // Lo que falta hacer o autorizar, según los permisos de cada quien
  const loadItems = useCallback(async () => {
    if (!ids.length) return;
    const out: Item[] = []; const cnt = async (q: PromiseLike<{ count: number | null }>) => (await q).count ?? 0;
    const jobs: Promise<void>[] = [];
    const add = (i: Item) => { if (i.count > 0) out.push(i); };
    if (isDir || can('expenses', 'authorize')) jobs.push((async () => {
      add({ key: 'gastos', label: 'Gastos por autorizar', count: await cnt(supabase.from('expenses').select('id', { count: 'exact', head: true }).in('company_id', ids).eq('status', 'pendiente').is('cancelled_at', null)), tone: 'red', act: () => go('reportes:gastos', ['gastos.tab', 'gastos']) });
      add({ key: 'entradas', label: 'Inventario por autorizar (entradas y ajustes)', count: await cnt(supabase.from('stock_moves').select('id', { count: 'exact', head: true }).in('company_id', ids).eq('status', 'pendiente')), tone: 'red', act: () => go('productos:inventario', ['inv.tab', 'movimientos']) });
    })());
    if (isDir || can('payroll', 'authorize')) jobs.push((async () => {
      add({ key: 'prestamos', label: 'Préstamos y adelantos por autorizar', count: await cnt(supabase.from('loans').select('id', { count: 'exact', head: true }).in('company_id', ids).eq('status', 'pendiente')), tone: 'red', act: () => go('empleados') });
      add({ key: 'descuentos', label: 'Descuentos por autorizar', count: await cnt(supabase.from('deductions').select('id', { count: 'exact', head: true }).in('company_id', ids).eq('status', 'pendiente')), tone: 'red', act: () => go('empleados') });
      add({ key: 'extras', label: 'Ingresos extra por autorizar', count: await cnt(supabase.from('extra_earnings').select('id', { count: 'exact', head: true }).in('company_id', ids).eq('status', 'pendiente')), tone: 'red', act: () => go('empleados') });
      add({ key: 'nominas', label: 'Nóminas publicadas por autorizar', count: await cnt(supabase.from('payroll_runs').select('id', { count: 'exact', head: true }).in('company_id', ids).eq('status', 'en_revision')), tone: 'amber', act: () => go('nomina:nomina') });
    })());
    if (isDir || can('cashbox', 'configure')) jobs.push((async () => {
      add({ key: 'cancel', label: 'Cancelaciones de recibos por autorizar', count: await cnt(supabase.from('sales').select('id', { count: 'exact', head: true }).in('company_id', ids).not('cancel_requested_at', 'is', null).is('cancelled_at', null)), tone: 'red', act: () => go('caja', ['caja.tab', 'hoy']) });
      add({ key: 'proofs', label: 'Transferencias de papás por verificar', count: await cnt(supabase.from('proofs').select('id', { count: 'exact', head: true }).in('company_id', ids).eq('kind', 'transferencia').is('verified_at', null).is('voided_at', null)), tone: 'amber', act: () => go('caja', ['caja.tab', 'hoy']) });
      add({ key: 'recibos', label: 'Recibos pendientes de mandar por correo', count: await cnt(supabase.from('sales').select('id', { count: 'exact', head: true }).in('company_id', ids).eq('receipt_hold', true).is('cancelled_at', null)), tone: 'amber', act: () => go('caja', ['caja.tab', 'hoy']) });
      add({ key: 'bank', label: 'Depósitos del banco por conciliar', count: await cnt(supabase.from('bank_movements').select('id', { count: 'exact', head: true }).in('company_id', ids).eq('status', 'pendiente')), tone: 'amber', act: () => go('caja', ['caja.tab', 'conciliacion']) });
    })());
    if (['view', 'edit', 'create', 'configure'].some(x => can('students', x))) jobs.push((async () => {
      add({ key: 'llamar', label: 'Prospectos por llamar hoy', count: await cnt(supabase.from('students').select('id', { count: 'exact', head: true }).in('company_id', ids).eq('kind', 'prospecto').lte('next_contact_on', todayMx())), tone: 'blue', act: () => go('alumnas', ['alumnas.tab', 'embudo']) });
    })());
    jobs.push((async () => {
      const c = await supabase.rpc('chat_inbox'); const n = ((c.data ?? []) as { unread: number }[]).reduce((s, x) => s + (x.unread || 0), 0);
      add({ key: 'chats', label: 'Mensajes sin leer', count: n, tone: 'blue', act: () => go('comunicacion:chats') });
    })());
    jobs.push((async () => {   // mi nómina por revisar
      const me = await supabase.from('employees').select('id').eq('user_id', user!.id).limit(1); const emp = (me.data ?? [])[0] as { id: string } | undefined; if (!emp) return;
      const runs = await supabase.from('payroll_runs').select('id,current_version,review_deadline').eq('status', 'en_revision');
      let n = 0;
      for (const r of (runs.data ?? []) as { id: string; current_version: number; review_deadline: string | null }[]) {
        if (r.review_deadline && new Date(r.review_deadline) < new Date()) continue;
        const [l, c] = await Promise.all([supabase.from('payroll_lines').select('employee_id', { count: 'exact', head: true }).eq('run_id', r.id).eq('version', r.current_version).eq('employee_id', emp.id),
          supabase.from('payroll_confirmations').select('employee_id', { count: 'exact', head: true }).eq('run_id', r.id).eq('version', r.current_version).eq('employee_id', emp.id)]);
        if ((l.count ?? 0) > 0 && !(c.count ?? 0)) n++;
      }
      add({ key: 'minomina', label: 'Revisar y confirmar mi nómina', count: n, tone: 'red', act: () => go('nomina:nomina', ['nomina.tab', 'mia']) });
    })());
    await Promise.allSettled(jobs);
    setItems(out.sort((a, b) => ['red', 'amber', 'blue'].indexOf(a.tone) - ['red', 'amber', 'blue'].indexOf(b.tone)));
  }, [ids.join(','), isDir]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { loadTasks(); loadItems(); }, [loadTasks, loadItems]);

  const t = todayMx();
  const live = (x: Task) => !x.cancelled_at && (showDone || !x.done_at);
  const list = tasks.filter(live).filter(x => view === 'mias' ? x.assigned_to === user?.id : view === 'asignadas' ? x.created_by === user?.id && x.assigned_to !== user?.id : true);
  const mineOpen = tasks.filter(x => x.assigned_to === user?.id && !x.done_at && !x.cancelled_at);
  async function done(x: Task) {
    const note = prompt('¿Algún comentario al terminarla? (opcional)') ?? '';
    const { error } = await supabase.from('tasks').update({ done_at: new Date().toISOString(), done_note: note.trim() || null }).eq('id', x.id);
    if (error) setMsg(error.message); else { loadTasks(); refreshUnread(); }
  }
  async function reopen(x: Task) { const { error } = await supabase.from('tasks').update({ done_at: null, done_note: null }).eq('id', x.id); if (error) setMsg(error.message); else loadTasks(); }
  const tone = { red: 'border-red-200 bg-red-50 text-red-800', amber: 'border-amber-200 bg-amber-50 text-amber-900', blue: 'border-sky-200 bg-sky-50 text-sky-900' };
  const canAssign = isDir || can('tasks', 'create'); const canAll = isDir || can('tasks', 'view');
  return (
    <div className="space-y-4">
      <section className="space-y-2">
        <div className="flex items-center"><h3 className="flex-1 font-semibold">Lo que te falta hacer o autorizar</h3><button className="text-xs text-brand underline" onClick={loadItems}>Actualizar</button></div>
        {items === null && <p className="text-sm text-slate-400">Revisando…</p>}
        {items && !items.length && !mineOpen.length && <p className="rounded-xl border border-dashed bg-white p-4 text-sm text-green-700">✓ No tienes nada pendiente.</p>}
        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
          {(items ?? []).map(i => <button key={i.key} onClick={i.act} className={`flex items-center gap-3 rounded-xl border p-3 text-left text-sm transition hover:shadow-sm ${tone[i.tone]}`}>
            <span className="grid h-8 min-w-8 place-items-center rounded-full bg-white px-2 text-base font-bold">{i.count}</span><span className="flex-1 font-medium">{i.label}</span><span>→</span></button>)}
        </div>
      </section>

      <section className="space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="font-semibold">Tareas</h3>
          <div className="flex gap-1 rounded-xl bg-slate-100 p-1 text-sm">
            {([['mias', `Mis tareas (${mineOpen.length})`], ['asignadas', 'Las que asigné'], ...(canAll ? [['todas', 'Todas']] : [])] as [typeof view, string][]).map(([k, l]) =>
              <button key={k} onClick={() => setView(k)} className={`rounded-lg px-3 py-1 ${view === k ? 'bg-white font-semibold shadow-sm' : 'text-slate-600'}`}>{l}</button>)}</div>
          <label className="flex items-center gap-1 text-xs text-slate-500"><input type="checkbox" checked={showDone} onChange={e => setShowDone(e.target.checked)} />Ver terminadas</label>
          <button className="ml-auto rounded-xl bg-brand px-4 py-2 text-sm text-white" onClick={() => setForm(true)}>+ Nueva tarea</button>
        </div>
        {msg && <p className="rounded bg-red-50 p-2 text-sm text-red-700">{msg}</p>}
        <div className="divide-y divide-slate-100 overflow-hidden rounded-xl bg-white shadow-sm">
          {list.map(x => { const late = !x.done_at && x.due_on && x.due_on < t; const today = !x.done_at && x.due_on === t; return (
            <div key={x.id} className="flex flex-wrap items-center gap-3 px-3 py-2.5">
              <button title={x.done_at ? 'Reabrir' : 'Marcar como hecha'} disabled={x.assigned_to !== user?.id && x.created_by !== user?.id}
                className={`grid h-6 w-6 place-items-center rounded-full border-2 text-xs ${x.done_at ? 'border-green-600 bg-green-600 text-white' : 'border-slate-300 hover:border-green-600'}`}
                onClick={() => x.done_at ? reopen(x) : done(x)}>{x.done_at ? '✓' : ''}</button>
              <button className="min-w-0 flex-1 text-left" onClick={() => setOpen(x)}>
                <span className={`block text-sm font-medium ${x.done_at ? 'text-slate-400 line-through' : ''}`}>{x.title}</span>
                <span className="block text-xs text-slate-500">{x.assigned_to === user?.id ? (x.created_by === user?.id ? 'Tuya' : `Te la asignó ${x.author_name}`) : `Para ${x.assignee_name}`}{x.notes ? ` · ${x.notes.slice(0, 80)}` : ''}</span></button>
              {x.due_on && <span className={`rounded-full px-2 py-0.5 text-xs ${late ? 'bg-red-600 text-white' : today ? 'bg-amber-100 text-amber-800' : 'bg-slate-100 text-slate-600'}`}>{late ? 'vencida · ' : today ? 'hoy · ' : ''}{x.due_on}</span>}
            </div>); })}
          {!list.length && <p className="p-4 text-center text-sm text-slate-400">{view === 'mias' ? 'No tienes tareas. Agrega una con "+ Nueva tarea".' : 'Sin tareas.'}</p>}
        </div>
        <p className="text-xs text-slate-500">Cualquiera puede hacerse tareas a sí mismo. Para asignarlas a otras personas se necesita el permiso «Tareas → Crear».</p>
      </section>
      {form && <NewTask canAssign={canAssign} defCompany={companyId !== 'all' ? companyId : companies[0]?.id ?? null} onClose={() => setForm(false)} onDone={() => { setForm(false); loadTasks(); refreshUnread(); }} />}
      {open && <TaskDetail task={open} onClose={() => setOpen(null)} onChanged={() => { loadTasks(); refreshUnread(); }} />}
    </div>
  );
}

function NewTask({ canAssign, defCompany, onClose, onDone }: { canAssign: boolean; defCompany: string | null; onClose: () => void; onDone: () => void }) {
  const { user, companies } = useAuth();
  const [people, setPeople] = useState<{ id: string; name: string }[]>([]);
  const [f, setF] = useState({ title: '', notes: '', due: '', to: user?.id ?? '', company: defCompany ?? '' }); const [msg, setMsg] = useState<string | null>(null); const [busy, setBusy] = useState(false);
  useEffect(() => { if (canAssign) supabase.rpc('task_people').then(r => setPeople((r.data as { id: string; name: string }[]) ?? [])); }, [canAssign]);
  async function save() {
    if (!f.title.trim()) return setMsg('Escribe qué hay que hacer.');
    setBusy(true);
    const { error } = await supabase.from('tasks').insert({ title: f.title.trim(), notes: f.notes.trim() || null, due_on: f.due || null, assigned_to: f.to, company_id: f.company || null, created_by: user!.id });
    setBusy(false); if (error) setMsg(error.message); else onDone();
  }
  return (
    <Modal title="Nueva tarea" onClose={onClose}>
      <input className={field} autoFocus placeholder="¿Qué hay que hacer?" value={f.title} onChange={e => setF({ ...f, title: e.target.value })} />
      <textarea className={`${field} min-h-[6rem]`} placeholder="Anotaciones (opcional)" value={f.notes} onChange={e => setF({ ...f, notes: e.target.value })} />
      <div className="grid gap-2 sm:grid-cols-3">
        <label className="text-xs">Fecha límite<input type="date" className={field} value={f.due} onChange={e => setF({ ...f, due: e.target.value })} /></label>
        <label className="text-xs">Para<select className={field} value={f.to} onChange={e => setF({ ...f, to: e.target.value })} disabled={!canAssign}>
          <option value={user?.id}>Para mí</option>{people.filter(p => p.id !== user?.id).map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
        <label className="text-xs">Sucursal<select className={field} value={f.company} onChange={e => setF({ ...f, company: e.target.value })}>{companies.map(c => <option key={c.id} value={c.id}>{c.trade_name}</option>)}</select></label>
      </div>
      {!canAssign && <p className="text-xs text-slate-500">Para asignar tareas a otras personas se necesita el permiso «Tareas → Crear».</p>}
      {msg && <p className="rounded bg-red-50 p-2 text-sm text-red-700">{msg}</p>}
      <button className="rounded-xl bg-brand px-4 py-2 text-sm text-white disabled:opacity-50" disabled={busy} onClick={save}>Guardar tarea</button>
    </Modal>
  );
}

function TaskDetail({ task, onClose, onChanged }: { task: Task; onClose: () => void; onChanged: () => void }) {
  const { user } = useAuth();
  const [notes, setNotes] = useState<{ id: string; body: string; author_name: string | null; created_at: string }[]>([]); const [text, setText] = useState(''); const [msg, setMsg] = useState<string | null>(null);
  const load = useCallback(() => supabase.from('task_notes').select('id,body,author_name,created_at').eq('task_id', task.id).order('created_at').then(r => setNotes(r.data ?? [])), [task.id]);
  useEffect(() => { load(); }, [load]);
  async function addNote() { if (!text.trim()) return; const { error } = await supabase.from('task_notes').insert({ task_id: task.id, body: text.trim(), created_by: user!.id }); if (error) setMsg(error.message); else { setText(''); load(); } }
  async function cancel() {
    const r = prompt('¿Por qué se cancela la tarea?'); if (!r?.trim()) return;
    const { error } = await supabase.from('tasks').update({ cancelled_at: new Date().toISOString(), cancel_reason: r.trim() }).eq('id', task.id);
    if (error) setMsg(error.message); else { onChanged(); onClose(); }
  }
  return (
    <Modal title={task.title} onClose={onClose}>
      <p className="text-sm text-slate-600">Para <b>{task.assignee_name}</b> · la creó {task.author_name} el {new Date(task.created_at).toLocaleDateString('es-MX')}{task.due_on ? ` · fecha límite ${task.due_on}` : ''}</p>
      {task.notes && <p className="whitespace-pre-wrap rounded-lg bg-slate-50 p-3 text-sm">{task.notes}</p>}
      {task.done_at && <p className="rounded-lg bg-green-50 p-2 text-sm text-green-800">✓ Terminada el {new Date(task.done_at).toLocaleString('es-MX')}{task.done_note ? `: ${task.done_note}` : ''}</p>}
      <div className="space-y-1">
        <p className="text-xs font-semibold text-slate-500">Seguimiento</p>
        {notes.map(n => <p key={n.id} className="rounded-lg border border-slate-100 p-2 text-sm"><span className="block text-[11px] text-slate-400">{n.author_name} · {new Date(n.created_at).toLocaleString('es-MX', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</span>{n.body}</p>)}
        {!notes.length && <p className="text-xs text-slate-400">Sin comentarios.</p>}
        <div className="flex gap-2"><input className={field} placeholder="Agregar un comentario o avance" value={text} onChange={e => setText(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') addNote(); }} />
          <button className="rounded-xl border px-3 text-sm" onClick={addNote}>Agregar</button></div>
      </div>
      {msg && <p className="rounded bg-red-50 p-2 text-sm text-red-700">{msg}</p>}
      {task.created_by === user?.id && !task.cancelled_at && <button className="text-xs text-red-600 underline" onClick={cancel}>Cancelar tarea</button>}
    </Modal>
  );
}
