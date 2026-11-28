import test from 'node:test';
import assert from 'node:assert/strict';
import { loanLinesForPeriod, type Loan } from './loans.ts';

const p = { start: '2026-11-15', end: '2026-11-29' };
const base: Loan = { id: 'a', label: 'Préstamo', lender: 'empresa', totalCents: 100000n, paidCents: 0n, installmentCents: 30000n, startDate: '2026-11-01', status: 'activo' };

test('parcialidad normal y última parcialidad = saldo', () => {
  assert.equal(loanLinesForPeriod([base], [], p)[0].amountCents, 30000n);
  const ultimo = loanLinesForPeriod([{ ...base, paidCents: 90000n }], [], p)[0];
  assert.equal(ultimo.amountCents, 10000n); assert.equal(ultimo.balanceAfterCents, 0n);
});
test('salto autorizado por el director: no se descuenta; pendiente sí se descuenta', () => {
  const s = loanLinesForPeriod([base], [{ loanId: 'a', date: '2026-11-20', status: 'autorizado' }], p)[0];
  assert.equal(s.amountCents, 0n); assert.equal(s.skipped, true);
  assert.equal(loanLinesForPeriod([base], [{ loanId: 'a', date: '2026-11-20', status: 'pendiente' }], p)[0].amountCents, 30000n);
});
test('no aplica: pendiente de autorizar, liquidado o empieza después', () => {
  assert.equal(loanLinesForPeriod([{ ...base, status: 'pendiente' }], [], p).length, 0);
  assert.equal(loanLinesForPeriod([{ ...base, status: 'liquidado' }], [], p).length, 0);
  assert.equal(loanLinesForPeriod([{ ...base, startDate: '2026-12-01' }], [], p).length, 0);
});
test('préstamo del director con interés: total = capital + interés', () => {
  const d: Loan = { ...base, id: 'd', lender: 'director', totalCents: 220000n, installmentCents: 50000n };
  assert.equal(loanLinesForPeriod([d], [], p)[0].balanceAfterCents, 170000n);
});

test('adelanto: se cobra primero, se difiere en parte y lo que no alcanza pasa a la siguiente', async () => {
  const { capLoanLines } = await import('./loans.ts');
  const p = { start: '2026-11-16', end: '2026-11-30' };
  const prest: Loan = { id: 'p', label: 'Préstamo', lender: 'empresa', totalCents: 100000n, paidCents: 0n, installmentCents: 30000n, startDate: '2026-11-01', status: 'activo' };
  const adel: Loan = { id: 'a', label: 'Adelanto', lender: 'empresa', totalCents: 200000n, paidCents: 0n, installmentCents: 200000n, startDate: '2026-11-20', status: 'activo', kind: 'adelanto' };
  const lines = loanLinesForPeriod([prest, adel], [], p);
  assert.deepEqual(lines.map(l => l.loanId), ['a', 'p']);
  const capped = capLoanLines(lines, 210000n);
  assert.equal(capped[0].amountCents, 200000n); assert.equal(capped[1].amountCents, 10000n); assert.equal(capped[1].carriedCents, 20000n);
  const part = loanLinesForPeriod([adel], [{ loanId: 'a', date: '2026-11-25', status: 'autorizado', amountCents: 50000n }], p)[0];
  assert.equal(part.amountCents, 50000n); assert.equal(part.skipped, false); assert.equal(part.balanceAfterCents, 150000n);
  assert.equal(loanLinesForPeriod([adel], [], { start: '2026-11-01', end: '2026-11-15' }).length, 0);   // aún no se daba
});
