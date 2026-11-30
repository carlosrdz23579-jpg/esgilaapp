import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseEvoCaja, evoMoney, evoStamp, evoConcept, suggestPlan } from './evo-caja.ts';

const row = (o: Record<string, string | null>) => ({ 'TIPO': 'Cobro', 'VENTA EXCLUIDA': 'No', 'COBRO ANULADO': 'No', 'DATA ORIGINAL DA COBRANÇA': null, 'ID CLIENTE': '823', 'NOMBRE': 'Roberta', 'EMPLEADO': 'Leonela', ...o });

test('montos, fechas y conceptos de EVO', () => {
  assert.equal(evoMoney('2.370,00'), 237000); assert.equal(evoMoney('790,00'), 79000); assert.equal(evoMoney(1585), 158500);
  assert.equal(evoStamp('18/11/2026 - 16:47'), '2026-11-18T16:47:00-06:00'); assert.equal(evoStamp('04/11/2026'), '2026-11-04T00:00:00-06:00');
  assert.deepEqual(evoConcept('Contrato--3 Horas por Semana Gimnasia '), { kind: 'contrato', name: '3 Horas por Semana Gimnasia', discount: false });
  assert.deepEqual(evoConcept('Serviço-recargo 10%'), { kind: 'servicio', name: 'recargo 10%', discount: false });
});

test('venta con saldo deudor, abonos y crédito de venta (adeudo)', () => {
  const v = 'Serviço-Festival Equipos 2026'; const id = '21961'; const fv = '12/09/2026 - 10:12';
  const r = parseEvoCaja([
    row({ 'CARGA': '18/11/2026 - 16:47', 'FORMAS DE COBRO': 'Crédito de venta', 'DATA ORIGINAL DA COBRANÇA': '17/10/2026', 'FECHA DE VENTA': fv, 'ID DE VENTA': id, 'VENTA': v, 'VALOR': '790,00' }),
    row({ 'CARGA': '18/11/2026 - 16:47', 'FORMAS DE COBRO': 'Transferencia', 'DATA ORIGINAL DA COBRANÇA': '17/10/2026', 'FECHA DE VENTA': fv, 'ID DE VENTA': id, 'VENTA': v, 'VALOR': '2.370,00' }),
    row({ 'CARGA': '17/10/2026 - 10:36', 'FORMAS DE COBRO': 'Transferencia', 'DATA ORIGINAL DA COBRANÇA': '12/09/2026', 'FECHA DE VENTA': fv, 'ID DE VENTA': id, 'VENTA': v, 'VALOR': '2.370,00' }),
    row({ 'CARGA': fv, 'FORMAS DE COBRO': 'Tarjeta de crédito', 'FECHA DE VENTA': fv, 'ID DE VENTA': id, 'VENTA': v, 'VALOR': '2.370,00' }),
    row({ 'CARGA': fv, 'TIPO': 'Sin recibo', 'FORMAS DE COBRO': 'Saldo deudor', 'FECHA DE VENTA': fv, 'ID DE VENTA': id, 'VENTA': v, 'VALOR': '5.530,00' }),
    row({ 'CARGA': fv, 'TIPO': 'Status', 'ID DE VENTA': '' }),
  ]);
  const s = r.sales[0];
  assert.equal(s.total_cents, 790000); assert.equal(s.paid_cents, 711000); assert.equal(s.owed_cents, 79000);
  assert.deepEqual(s.payments.map(p => p.installment), [false, true, true]); assert.equal(r.skipped, 1);
});

test('contrato sin saldo deudor: total = todos los cobros; venta excluida se ignora', () => {
  const r = parseEvoCaja([
    row({ 'CARGA': '17/11/2026 - 18:00', 'FORMAS DE COBRO': 'Crédito de venta', 'DATA ORIGINAL DA COBRANÇA': '04/11/2026', 'FECHA DE VENTA': '04/11/2026 - 00:00', 'ID DE VENTA': '22888', 'VENTA': 'Contrato--3 Horas por Semana Gimnasia ', 'VALOR': '1.599,00' }),
    row({ 'CARGA': '17/11/2026 - 18:00', 'FORMAS DE COBRO': 'Tarjeta de crédito', 'DATA ORIGINAL DA COBRANÇA': '04/11/2026', 'FECHA DE VENTA': '04/11/2026 - 00:00', 'ID DE VENTA': '22888', 'VENTA': 'Contrato--3 Horas por Semana Gimnasia ', 'VALOR': '416,00' }),
    row({ 'CARGA': '17/11/2026 - 18:00', 'FORMAS DE COBRO': 'Efectivo', 'FECHA DE VENTA': '17/11/2026 - 18:00', 'ID DE VENTA': '9', 'VENTA': 'Serviço-x', 'VALOR': '10,00', 'VENTA EXCLUIDA': 'Sí' }),
  ]);
  assert.equal(r.sales.length, 1);
  const s = r.sales[0];
  assert.equal(s.kind, 'contrato'); assert.equal(s.month, '2026-11-01'); assert.equal(s.total_cents, 201500); assert.equal(s.owed_cents, 159900);
});

test('sugerencia de plan por horas y disciplina', () => {
  const plans = [{ id: 'a', discipline: 'Gimnasia', name: '3 horas', hours_per_week: 3 }, { id: 'b', discipline: 'Baby Gym', name: '2 horas', hours_per_week: 2 }, { id: 'c', discipline: 'Gimnasia', name: '4 horas', hours_per_week: 4 }];
  assert.equal(suggestPlan('3 Horas por Semana Gimnasia', plans)?.id, 'a');
  assert.equal(suggestPlan('2 Horas por Semana Baby Gym', plans)?.id, 'b');
  assert.equal(suggestPlan('Festival', plans), null);
});

test('contrato con su descuento es un solo mes; varios contratos son varios meses; servicios repetidos son piezas', () => {
  const mk = (id: string, venta: string, valor: string) => row({ 'CARGA': '13/11/2026 - 18:11', 'FORMAS DE COBRO': 'Efectivo', 'FECHA DE VENTA': '13/11/2026 - 18:11', 'ID DE VENTA': id, 'VENTA': venta, 'VALOR': valor });
  const r = parseEvoCaja([
    mk('1', 'Contrato--3 Horas por Semana Gimnasia /Contrato--3 Horas por Semana Gimnasia  (Descuento)', '975,00'),
    mk('2', 'Contrato--3 Horas por Semana Gimnasia /Contrato--3 Horas por Semana Gimnasia  (Descuento)/Contrato--3 Horas por Semana Gimnasia /Contrato--3 Horas por Semana Gimnasia  (Descuento)', '1.950,00'),
    mk('3', 'Serviço-Flores Chicas/Serviço-Flores Chicas/Serviço-Flores Chicas', '150,00'),
  ]);
  const by = Object.fromEntries(r.sales.map(s => [s.evo_sale_id, s]));
  assert.deepEqual(by['1'].months, ['2026-11-01']); assert.equal(by['1'].discount, true);
  assert.deepEqual(by['2'].months, ['2026-11-01', '2026-12-01']);
  assert.equal(by['3'].qty, 3); assert.deepEqual(by['3'].months, []);
  assert.equal(r.warnings.length, 0);
});

test('plan y servicio nuevos a partir del nombre de EVO', async () => {
  const { planFromEvo, serviceKind } = await import('./evo-caja.ts');
  assert.deepEqual(planFromEvo('4 Horas por Semana Intermedio Gimnasia'), { discipline: 'Intermedio Gimnasia', hours: 4, name: '4 horas por semana' });
  assert.deepEqual(planFromEvo('1.5 Horas por Semana  Parkour'), { discipline: 'Parkour', hours: 1.5, name: '1.5 horas por semana' });
  assert.deepEqual(planFromEvo('Pre-Equipo'), { discipline: 'Pre-Equipo', hours: null, name: 'Pre-Equipo' });
  assert.equal(serviceKind('Intramural 22 de Marzo').target, 'evento');
  assert.deepEqual(serviceKind('Vestuario Festival de Navidad 2026'), { target: 'producto', category: 'indumentaria' });
  assert.equal(serviceKind('RECARGO 5%').target, 'otro'); assert.equal(serviceKind('ANUALIDAD').target, 'anualidad');
  assert.deepEqual(serviceKind('8 Boletos festival de navidad 2026'), { target: 'producto', category: 'evento' });
});

test('evento al que pertenece un producto', async () => {
  const { eventNameFrom } = await import('./evo-caja.ts');
  assert.equal(eventNameFrom('8 Boletos festival de navidad 2026, uso y participación Teatro'), 'Festival de Navidad 2026');
  assert.equal(eventNameFrom('Vestuario Festival de Navidad 2026'), 'Festival de Navidad 2026');
  assert.equal(eventNameFrom('Leotardo Curso de Verano 2026'), 'Curso de Verano 2026');
  assert.equal(eventNameFrom('Flores Chicas'), null);
});

test('leotardos de intramurales al intramural siguiente', async () => {
  const { eventDateFrom, eventFamily, nextEvent } = await import('./evo-caja.ts');
  assert.equal(eventDateFrom('Intramural 22 de Marzo', 2026), '2026-03-22');
  assert.equal(eventDateFrom('Intramural 27 de Septiembre 2026', 2025), '2026-09-27');
  assert.equal(eventDateFrom('Copa Agot', 2026), null);
  assert.equal(eventFamily('Leotardo y moño Intramurales Gimnasia Regular y Telas'), 'intramural');
  const evs = [{ name: 'Intramural 14 de Junio', date: '2026-06-14' }, { name: 'Intramural 22 de Marzo', date: '2026-03-22' }, { name: 'Intramural 27 de Septiembre 2026', date: '2026-09-27' }, { name: 'Copa X', date: '2026-04-01' }];
  assert.equal(nextEvent('intramural', '2026-02-10', evs)?.date, '2026-03-22');
  assert.equal(nextEvent('intramural', '2026-03-22', evs)?.date, '2026-03-22');
  assert.equal(nextEvent('intramural', '2026-03-23', evs)?.date, '2026-06-14');
  assert.equal(nextEvent('intramural', '2026-10-01', evs), null);
});

test('margen después del evento', async () => {
  const { nextEvent } = await import('./evo-caja.ts');
  const evs = [{ name: 'Intramural 15 de Julio', date: '2026-07-15' }, { name: 'Intramural 27 de Septiembre', date: '2026-09-27' }];
  assert.equal(nextEvent('intramural', '2026-08-10', evs, 30)?.date, '2026-07-15');
  assert.equal(nextEvent('intramural', '2026-08-20', evs, 30)?.date, '2026-09-27');
  assert.equal(nextEvent('intramural', '2026-08-10', evs, 15)?.date, '2026-09-27');
  assert.equal(nextEvent('intramural', '2026-10-20', evs, 30)?.date, '2026-09-27');
});

test('pronto pago que EVO deja como crédito de venta no es adeudo', () => {
  const mk = (forma: string, valor: string) => row({ 'CARGA': '29/10/2026 - 10:00', 'FORMAS DE COBRO': forma, 'FECHA DE VENTA': '29/10/2026 - 10:00', 'ID DE VENTA': '3397', 'VENTA': 'Contrato--3 Horas por Semana Gimnasia', 'VALOR': valor });
  const r = parseEvoCaja([mk('Tarjeta de crédito', '1.914,00'), mk('Crédito de venta', '101,00')]);
  assert.equal(r.sales[0].total_cents, 191400); assert.equal(r.sales[0].owed_cents, 0); assert.equal(r.sales[0].early_discount_cents, 10100);
  const debt = parseEvoCaja([mk('Tarjeta de crédito', '416,00'), mk('Crédito de venta', '1.599,00')]);
  assert.equal(debt.sales[0].owed_cents, 159900); assert.equal(debt.sales[0].early_discount_cents, 0);
});
