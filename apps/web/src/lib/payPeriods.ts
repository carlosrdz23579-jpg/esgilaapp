import { useEffect, useState } from 'react';
import { supabase } from './supabase';
import { effectiveFor, toConfig, type Schedule } from '../components/Companies';
import { periodsBetween, periodNumber, addDays } from '@domain/pay-calendar';

export interface NumberedPeriod { start: string; end: string; nominal: string; payDate: string; label: string; short: string; text: string }
const dm = (iso: string) => `${+iso.slice(8)}/${+iso.slice(5, 7)}`;

/** Nóminas de una persona entre dos fechas, con su número (Quincena 23 · 2026, Semana 48 · 2026). */
export function numberedPeriods(scheds: Schedule[], emp: { id: string; department_id?: string | null; group_id?: string | null; work_days?: number[] | null }, from: string, to: string): NumberedPeriod[] {
  const e = { id: emp.id, department_id: emp.department_id ?? '', group_id: emp.group_id ?? null };
  const out: NumberedPeriod[] = [];
  for (const sch of new Set([effectiveFor(scheds, e, from), effectiveFor(scheds, e, to)].filter(Boolean) as Schedule[])) {
    const cfg = toConfig(sch, emp.work_days ?? undefined);
    for (const p of periodsBetween(cfg, from, addDays(to, 45))) {
      if (p.end < from || p.start > to) continue;
      if (effectiveFor(scheds, e, p.end)?.id !== sch.id || out.some(x => x.start === p.start)) continue;
      const n = periodNumber(cfg, p.nominal);
      out.push({ ...p, label: n.label, short: n.short, text: `${n.label} · del ${dm(p.start)} al ${dm(p.end)} · pago ${dm(p.payDate)}` });
    }
  }
  return out.sort((a, b) => a.start.localeCompare(b.start));
}

export function useSchedules(companyId: string | undefined) {
  const [s, setS] = useState<Schedule[]>([]);
  useEffect(() => { if (companyId) supabase.from('pay_schedules').select('*').eq('company_id', companyId).then(r => setS((r.data as Schedule[]) ?? [])); }, [companyId]);
  return s;
}
