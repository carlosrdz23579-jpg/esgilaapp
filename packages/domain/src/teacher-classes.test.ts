import { test } from 'node:test';
import assert from 'node:assert/strict';
import { evalClass, teacherReport, type Assignment } from './teacher-classes.ts';

test('llegada a una clase', () => {
  assert.deepEqual(evalClass(['15:50', '19:05'], '16:00', '17:00', 5), { status: 'a_tiempo', arrival: '15:50', lateMin: 0 });
  assert.deepEqual(evalClass(['16:12', '19:00'], '16:00', '17:00', 5), { status: 'tarde', arrival: '16:12', lateMin: 12 });
  assert.equal(evalClass([], '16:00', '17:00', 5).status, 'no_llego');
  assert.equal(evalClass(['17:10', '19:00'], '16:00', '17:00', 5).status, 'no_llego');   // llegó cuando ya había terminado
  assert.equal(evalClass(['13:00', '15:30'], '16:00', '17:00', 5).status, 'no_llego');   // se fue antes de que empezara
});

test('reporte del maestro: tarde, suplencia, no hubo clase y justificada', () => {
  const a: Assignment = { classId: 'bg', activity: 'Baby Gym 1', start: '16:00', end: '17:00', weekdays: [2, 4], from: '2026-11-01', to: null, role: 'titular' };
  const b: Assignment = { classId: 'gr', activity: 'Gimnasia Regular', start: '17:00', end: '18:00', weekdays: [2], from: '2026-11-01', to: null, role: 'titular' };
  const r = teacherReport({ employeeId: 'vane', from: '2026-11-16', to: '2026-11-30', today: '2026-11-27', toleranceMin: 5, assignments: [a, b],
    covers: [{ ...a, classId: 'otra', activity: 'Telas', start: '18:00', end: '19:00', date: '2026-11-19' }],
    changes: [{ classId: 'bg', date: '2026-11-24', kind: 'suplencia', employeeId: 'vane', substituteId: 'karla', reason: 'cita médica' },
      { classId: 'bg', date: '2026-11-26', kind: 'no_hubo', employeeId: null, substituteId: null, reason: 'Festival' }],
    days: [{ date: '2026-11-17', punches: ['16:08', '18:05'], excused: false }, { date: '2026-11-19', punches: ['15:55', '19:02'], excused: false },
      { date: '2026-11-24', punches: ['16:58', '18:00'], excused: false }] });
  const s = r.summary;
  // 17 mar: BG tarde 8 + GR (llegó 16:08 < 17:00) a tiempo · 19 jue: BG a tiempo + suplencia Telas · 24 mar: BG suplida, GR a tiempo · 26 jue: no hubo · 27 y después: no cuentan
  assert.equal(r.classes.find(c => c.date === '2026-11-17' && c.classId === 'bg')?.lateMin, 8);
  assert.equal(s.late, 1); assert.equal(s.covered, 1); assert.equal(s.noClass, 1); assert.equal(s.subsGiven, 1);
  assert.equal(s.scheduled, 5); assert.equal(s.given, 5); assert.equal(s.missed, 0);
});
