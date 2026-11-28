// Pago de préstamos en un periodo. Centavos (bigint).
import type { Cents } from './payroll.ts';
import type { Period } from './deductions.ts';

export interface Loan {
  id: string; label: string; lender: 'empresa' | 'director';
  totalCents: Cents;            // capital + interés
  paidCents: Cents;             // abonos registrados (nómina autorizada + manuales − reversas)
  installmentCents: Cents;
  startDate: string;
  status: 'pendiente' | 'activo' | 'rechazado' | 'liquidado' | 'cancelado';
  kind?: 'prestamo' | 'adelanto';   // adelanto de nómina: se descuenta completo en la nómina que cubre la fecha en que se dio
}
/** Diferir un periodo: sin amountCents no se descuenta nada; con amountCents solo se descuenta esa parte (el resto pasa a la siguiente). */
export interface LoanSkip { loanId: string; date: string; status: 'pendiente' | 'autorizado' | 'rechazado'; amountCents?: Cents | null }
export interface LoanLine { loanId: string; label: string; amountCents: Cents; skipped: boolean; balanceAfterCents: Cents; kind?: 'prestamo' | 'adelanto'; carriedCents?: Cents }

/** Lo que se descuenta de cada préstamo en el periodo: min(parcialidad, saldo), salvo salto autorizado. */
export function loanLinesForPeriod(loans: readonly Loan[], skips: readonly LoanSkip[], p: Period): LoanLine[] {
  return loans
    .filter(l => l.status === 'activo' && l.startDate <= p.end)
    .map(l => {
      const balance = l.totalCents - l.paidCents;
      const skip = skips.find(s => s.loanId === l.id && s.status === 'autorizado' && s.date >= p.start && s.date <= p.end);
      let amount = balance <= 0n ? 0n : (l.installmentCents < balance ? l.installmentCents : balance);
      const partial = skip?.amountCents != null && skip.amountCents > 0n;
      if (skip) amount = partial ? (skip.amountCents! < amount ? skip.amountCents! : amount) : 0n;
      return { loanId: l.id, label: l.label, amountCents: amount, skipped: !!skip && !partial, balanceAfterCents: balance - amount, kind: l.kind ?? 'prestamo' };
    })
    .filter(x => x.amountCents > 0n || x.skipped)
    .sort((a, b) => (a.kind === 'adelanto' ? 0 : 1) - (b.kind === 'adelanto' ? 0 : 1));   // los adelantos se cobran primero
}

/** Si el pago no alcanza, se descuenta solo lo que alcanza (sin dejar el neto en negativo) y el resto pasa a la siguiente nómina. */
export function capLoanLines(lines: readonly LoanLine[], availableCents: Cents): LoanLine[] {
  let left = availableCents > 0n ? availableCents : 0n;
  return lines.map(l => {
    const take = l.amountCents <= left ? l.amountCents : left; left -= take;
    const carried = l.amountCents - take;
    return carried > 0n ? { ...l, amountCents: take, balanceAfterCents: l.balanceAfterCents + carried, carriedCents: carried } : l;
  });
}
