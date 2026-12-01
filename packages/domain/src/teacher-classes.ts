// Llegada de maestros a sus clases contra el checador (checadas ya revisadas).
// Por cada día y clase que le toca: a tiempo, tarde (minutos), no llegó, justificada, suplida o no hubo clase.

export interface Assignment { classId: string; activity: string; start: string; end: string; weekdays: number[]; from: string; to: string | null; role: 'titular' | 'apoyo' }
export interface ClassChange { classId: string; date: string; kind: 'suplencia' | 'no_hubo'; employeeId: string | null; substituteId: string | null; reason: string }
export interface TeacherDay { date: string; punches: string[]; excused: boolean }
export type ClassStatus = 'a_tiempo' | 'tarde' | 'no_llego' | 'justificada' | 'suplida' | 'no_hubo';
export interface ClassResult { date: string; classId: string; activity: string; start: string; end: string; role: 'titular' | 'apoyo'; status: ClassStatus;
  arrival: string | null; lateMin: number; substitute: boolean; note?: string }
export interface TeacherSummary { scheduled: number; given: number; onTime: number; late: number; lateMin: number; missed: number; excused: number; covered: number; subsGiven: number; noClass: number }

const min = (t: string) => +t.slice(0, 2) * 60 + +t.slice(3, 5);
const weekday = (iso: string) => new Date(Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10))).getUTCDay();
const addDays = (iso: string, n: number) => new Date(Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10) + n)).toISOString().slice(0, 10);

/** Evalúa una clase contra las checadas del día: llegó antes de empezar (+ tolerancia), tarde, o no llegó (no checó o llegó cuando ya había terminado). */
export function evalClass(punches: readonly string[], start: string, end: string, toleranceMin: number): { status: 'a_tiempo' | 'tarde' | 'no_llego'; arrival: string | null; lateMin: number } {
  const ps = [...punches].sort();
  if (!ps.length) return { status: 'no_llego', arrival: null, lateMin: 0 };
  const arrival = ps[0], leave = ps.length > 1 ? ps[ps.length - 1] : null;
  if (min(arrival) >= min(end) || (leave && min(leave) <= min(start))) return { status: 'no_llego', arrival, lateMin: 0 };
  const late = min(arrival) - min(start);
  return late > toleranceMin ? { status: 'tarde', arrival, lateMin: late } : { status: 'a_tiempo', arrival, lateMin: 0 };
}

export function teacherReport(o: { employeeId: string; from: string; to: string; today: string; assignments: Assignment[]; covers: (Assignment & { date: string })[];
  changes: ClassChange[]; days: TeacherDay[]; toleranceMin: number }): { classes: ClassResult[]; summary: TeacherSummary } {
  const out: ClassResult[] = [];
  const dayOf = (d: string) => o.days.find(x => x.date === d);
  const last = o.to < o.today ? o.to : o.today;   // los días que no han pasado no cuentan
  for (let d = o.from; d <= last; d = addDays(d, 1)) {
    const wd = weekday(d); const day = dayOf(d);
    const mine = o.assignments.filter(a => a.weekdays.includes(wd) && a.from <= d && (!a.to || a.to >= d)).map(a => ({ ...a, substitute: false }));
    const extra = o.covers.filter(c => c.date === d).map(c => ({ ...c, substitute: true }));
    for (const a of [...mine, ...extra].sort((x, y) => x.start.localeCompare(y.start))) {
      const ch = o.changes.find(c => c.classId === a.classId && c.date === d);
      const base = { date: d, classId: a.classId, activity: a.activity, start: a.start, end: a.end, role: a.role, substitute: a.substitute };
      if (ch?.kind === 'no_hubo') { out.push({ ...base, status: 'no_hubo', arrival: null, lateMin: 0, note: ch.reason }); continue; }
      if (!a.substitute && ch?.kind === 'suplencia' && ch.substituteId !== o.employeeId) { out.push({ ...base, status: 'suplida', arrival: null, lateMin: 0, note: ch.reason }); continue; }
      const e = evalClass(day?.punches ?? [], a.start, a.end, o.toleranceMin);
      if (e.status !== 'a_tiempo' && day?.excused) { out.push({ ...base, status: 'justificada', arrival: e.arrival, lateMin: 0 }); continue; }
      out.push({ ...base, ...e, note: a.substitute ? ch?.reason : undefined });
    }
  }
  const s: TeacherSummary = { scheduled: 0, given: 0, onTime: 0, late: 0, lateMin: 0, missed: 0, excused: 0, covered: 0, subsGiven: 0, noClass: 0 };
  for (const c of out) {
    if (c.status === 'no_hubo') { s.noClass++; continue; }
    if (!c.substitute) s.scheduled++;
    if (c.status === 'a_tiempo' || c.status === 'tarde') { s.given++; if (c.substitute) s.subsGiven++; }
    if (c.status === 'a_tiempo') s.onTime++;
    if (c.status === 'tarde') { s.late++; s.lateMin += c.lateMin; }
    if (c.status === 'no_llego') s.missed++;
    if (c.status === 'justificada') s.excused++;
    if (c.status === 'suplida') s.covered++;
  }
  return { classes: out, summary: s };
}
