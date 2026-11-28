// Quién participa en el calentamiento activo: lo que diga su ficha (in_warmup) o, si no se ha definido, su departamento (Coach sí, Staff no).
export const isCoachName = (name: string | null | undefined) => (name ?? '').trim().toLowerCase() === 'coach';
export function inWarmup(emp: { in_warmup?: boolean | null; department_id?: string | null }, coachDeptIds: Set<string>) {
  return emp.in_warmup ?? coachDeptIds.has(emp.department_id ?? '');
}
