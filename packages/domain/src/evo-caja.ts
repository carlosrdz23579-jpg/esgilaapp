// Lectura del reporte de CAJA de EVO (exportado a Excel, hoja CAIXA).
// Cada renglón es un movimiento de una venta (ID DE VENTA):
//   · TIPO "Cobro": dinero que entró (Efectivo, Tarjeta, Transferencia…), salvo FORMAS DE COBRO "Crédito de venta",
//     que en EVO es un adeudo del cliente (no entró dinero).
//   · TIPO "Sin recibo" / "Saldo deudor": lo que quedó a deber al momento de la venta.
//   · "Status" (aperturas de caja), "Eliminado", ventas excluidas y cobros anulados se descartan.
//   · Un cobro con "DATA ORIGINAL DA COBRANÇA" es un abono a algo que se debía (posterior a la venta).
// Total de la venta = saldo deudor + lo cobrado al momento de la venta; si no hubo saldo deudor
// (p. ej. contratos que EVO genera cada mes), el total es la suma de todos sus cobros, incluido el crédito.

export type Row = Record<string, unknown>;
export interface EvoPayment { ref: string; paid_at: string; method: string; amount_cents: number; installment: boolean }
export interface EvoSale {
  evo_sale_id: string; client_id: string; client_name: string; sold_at: string; seller: string;
  description: string; qty: number; kind: 'contrato' | 'servicio'; month: string;
  early_discount_cents: number;   // pronto pago que EVO dejó como "crédito de venta" (no es adeudo)
  months: string[];          // contratos: un mes por cada contrato de la venta (pagos adelantados de varios meses)
  discount: boolean;         // trae renglón de descuento (pronto pago u otro)
  total_cents: number; paid_cents: number; owed_cents: number; payments: EvoPayment[];
}
export interface EvoCaja { sales: EvoSale[]; from: string | null; to: string | null; skipped: number; warnings: string[] }

const txt = (v: unknown) => (v === null || v === undefined ? '' : String(v)).trim();
/** "2.370,00" → 237000 ; "790,00" → 79000 ; también acepta 2370 o "2370.5" */
export function evoMoney(v: unknown): number {
  if (typeof v === 'number') return Math.round(v * 100);
  const s = txt(v).replace(/[$\s]/g, '');
  if (!s) return 0;
  const norm = /,\d{1,2}$/.test(s) ? s.replace(/\./g, '').replace(',', '.') : s.replace(/,/g, '');
  const n = Number(norm);
  return Number.isFinite(n) ? Math.round(n * 100) : 0;
}
/** "18/11/2026 - 16:47" o "18/11/2026" → "2026-11-18T16:47:00-06:00" (hora de Torreón) */
export function evoStamp(v: unknown): string | null {
  const m = txt(v).match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:\s*-?\s*(\d{1,2}):(\d{2}))?/);
  if (!m) return null;
  const p = (x: string | undefined, d = '00') => (x ?? d).padStart(2, '0');
  return `${m[3]}-${p(m[2])}-${p(m[1])}T${p(m[4])}:${p(m[5])}:00-06:00`;
}
/** "Contrato--3 Horas por Semana Gimnasia " → { kind: contrato, name: "3 Horas por Semana Gimnasia" } */
/** "(Descuento)" es el renglón del descuento (p. ej. pronto pago) del mismo concepto: no es otra pieza ni otro mes. */
export function evoConcept(v: unknown): { kind: 'contrato' | 'servicio'; name: string; discount: boolean } {
  const raw = txt(v); const discount = /\(Descuento\)/i.test(raw);
  const s = raw.replace(/\(Descuento\)/gi, '').replace(/\s+/g, ' ').trim();
  const m = s.match(/^(Contrato|Servi[cç]o|Producto|Produto)\s*-+\s*(.*)$/i);
  if (!m) return { kind: 'servicio', name: s, discount };
  return { kind: /^contrato/i.test(m[1]) ? 'contrato' : 'servicio', name: m[2].trim(), discount };
}
const addMonth = (ym: string, n: number) => { const d = new Date(Date.UTC(+ym.slice(0, 4), +ym.slice(5, 7) - 1 + n, 1)); return d.toISOString().slice(0, 10); };

/** "Transferencia - era con t.c…" → "Transferencia"; "Dinheiro" → "Efectivo" */
export function evoMethod(v: unknown): string {
  const s = txt(v).split(/\s+-\s+/)[0].trim();
  if (/^dinheiro$/i.test(s)) return 'Efectivo';
  return s;
}

/** En EVO el pronto pago de un contrato queda a veces como "Crédito de venta" por el 5 % del total:
 *  si lo que falta es ese porcentaje (±$1) se toma como descuento, no como adeudo. */
export const isEarlyDiscount = (total: number, owed: number, bps: readonly number[]) => owed > 0 && bps.some(b => Math.abs(owed - Math.round((total * b) / 10000)) <= 100);

export function parseEvoCaja(rows: Row[], opts: { earlyBps?: readonly number[] } = {}): EvoCaja {
  const earlyBps = opts.earlyBps ?? [500, 1500, 1000];   // pronto pago 5 %, hermanos 15 %, hermanos − recargo 5 % (las hermanas no llevan pronto pago)
  const warnings: string[] = []; let skipped = 0;
  const groups = new Map<string, Row[]>();
  for (const r of rows) {
    const tipo = txt(r['TIPO']);
    if (!tipo || tipo === 'Status' || tipo === 'Eliminado' || /^s[ií]/i.test(txt(r['VENTA EXCLUIDA'])) || /^s[ií]/i.test(txt(r['COBRO ANULADO']))) { skipped++; continue; }
    const id = txt(r['ID DE VENTA']);
    if (!id) { skipped++; continue; }
    (groups.get(id) ?? groups.set(id, []).get(id)!).push(r);
  }
  const sales: EvoSale[] = [];
  for (const [id, rs] of groups) {
    const first = rs[0];
    const concepts = txt(first['VENTA']).split(/\s*\/\s*(?=Contrato|Servi[cç]o|Produ)/i).map(evoConcept);
    const names = [...new Set(concepts.map(c => c.name))];
    const pieces = Math.max(1, concepts.filter(c => !c.discount).length);
    if (names.length > 1) warnings.push(`Venta ${id}: trae varios conceptos (${names.join(', ')}); se importa con el primero.`);
    const owedAtSale = rs.filter(r => txt(r['TIPO']) === 'Sin recibo').reduce((n, r) => n + evoMoney(r['VALOR']), 0);
    const cobros = rs.filter(r => txt(r['TIPO']) === 'Cobro');
    const atSale = cobros.filter(r => !txt(r['DATA ORIGINAL DA COBRANÇA'])).reduce((n, r) => n + evoMoney(r['VALOR']), 0);
    const all = cobros.reduce((n, r) => n + evoMoney(r['VALOR']), 0);
    const money = cobros.filter(r => !/cr[eé]dito de venta/i.test(txt(r['FORMAS DE COBRO'])) && evoMoney(r['VALOR']) > 0);
    const paid = money.reduce((n, r) => n + evoMoney(r['VALOR']), 0);
    let total = owedAtSale ? owedAtSale + atSale : all;
    if (paid > total) { warnings.push(`Venta ${id}: lo cobrado (${paid / 100}) es más que el total calculado (${total / 100}); se toma lo cobrado.`); total = paid; }
    const c0 = concepts[0];
    const early = c0?.kind === 'contrato' && paid > 0 && isEarlyDiscount(total, total - paid, earlyBps) ? total - paid : 0;
    total -= early;
    const soldAt = evoStamp(first['FECHA DE VENTA']) ?? evoStamp(first['CARGA']) ?? '';
    const seen = new Map<string, number>();
    const payments = money.map(r => {
      const base = `${txt(r['CARGA'])}|${txt(r['FORMAS DE COBRO'])}|${evoMoney(r['VALOR'])}`;
      const k = (seen.get(base) ?? 0) + 1; seen.set(base, k);
      return { ref: `${base}|${k}`, paid_at: evoStamp(r['CARGA']) ?? soldAt, method: evoMethod(r['FORMAS DE COBRO']), amount_cents: evoMoney(r['VALOR']),
        installment: !!txt(r['DATA ORIGINAL DA COBRANÇA']) || (evoStamp(r['CARGA']) ?? '').slice(0, 10) > soldAt.slice(0, 10) };
    }).sort((a, b) => a.paid_at.localeCompare(b.paid_at));
    const c = concepts[0] ?? { kind: 'servicio' as const, name: '' };
    sales.push({ evo_sale_id: id, client_id: txt(first['ID CLIENTE']), client_name: txt(first['NOMBRE']), sold_at: soldAt, seller: txt(first['EMPLEADO']),
      description: names[0] || '(sin concepto)', qty: pieces, kind: c.kind, month: `${soldAt.slice(0, 7)}-01`,   // mes de la venta (EVO genera el contrato de cada mes)
      months: c.kind === 'contrato' ? Array.from({ length: pieces }, (_, k) => addMonth(soldAt.slice(0, 7), k)) : [], discount: concepts.some(x => x.discount),
      total_cents: total, paid_cents: paid, owed_cents: total - paid, early_discount_cents: early, payments });
  }
  sales.sort((a, b) => a.sold_at.localeCompare(b.sold_at));
  const dates = sales.map(s => s.sold_at.slice(0, 10)).filter(Boolean);
  if (!rows.length || !('ID DE VENTA' in (rows[0] ?? {}))) warnings.push('No parece el reporte de caja de EVO (falta la columna "ID DE VENTA").');
  return { sales, from: dates[0] ?? null, to: dates[dates.length - 1] ?? null, skipped, warnings };
}

/** Sugerencia de plan para un contrato: mismas horas y la disciplina aparece en el nombre. */
export function suggestPlan<P extends { id: string; discipline: string; name: string; hours_per_week: number | null }>(name: string, plans: P[]): P | null {
  const n = name.toLowerCase();
  const h = Number((n.match(/(\d+(?:[.,]\d+)?)\s*horas?/) ?? [])[1]?.replace(',', '.'));
  const scored = plans.map(p => {
    let s = 0;
    if (h && p.hours_per_week && Math.abs(p.hours_per_week - h) < 0.01) s += 2;
    if (n.includes(p.discipline.toLowerCase())) s += 2;
    if (n.includes(p.name.toLowerCase())) s += 1;
    return { p, s };
  }).filter(x => x.s >= 3).sort((a, b) => b.s - a.s);
  return scored[0]?.p ?? null;
}

/** "3 Horas por Semana Intermedio Gimnasia" → { discipline: "Intermedio Gimnasia", hours: 3, name: "3 horas por semana" }; "Pre-Equipo" → { discipline: "Pre-Equipo", hours: null, name: "Pre-Equipo" } */
export function planFromEvo(name: string): { discipline: string; hours: number | null; name: string } {
  const s = name.replace(/\s+/g, ' ').trim();
  const m = s.match(/^(\d+(?:[.,]\d+)?)\s*horas?(?:\s+por\s+semana)?\s*(.*)$/i);
  if (!m) return { discipline: s, hours: null, name: s };
  const h = Number(m[1].replace(',', '.'));
  return { discipline: m[2].trim() || 'General', hours: h, name: `${h} ${h === 1 ? 'hora' : 'horas'} por semana` };
}

/** Qué es probablemente un servicio de EVO: evento, producto (y su categoría), anualidad u otro. */
export function serviceKind(name: string): { target: 'evento' | 'producto' | 'anualidad' | 'otro'; category?: 'indumentaria' | 'evento' | 'servicio' | 'accesorio' } {
  const n = name.toLowerCase();
  if (n.includes('anualidad')) return { target: 'anualidad' };
  if (/recargo|cambio de plan|d[ií]a de clase|clase de/.test(n)) return { target: 'otro' };
  if (/vestuario|leotardo|playera|lycra|moño|sudadera|chamarra|uniforme|short|calcet/.test(n)) return { target: 'producto', category: 'indumentaria' };
  if (/boleto|intranet|carnet|flores/.test(n)) return { target: 'producto', category: /boleto/.test(n) ? 'evento' : /flores/.test(n) ? 'accesorio' : 'servicio' };
  if (/festival|intramural|copa|curso|competencia|torneo|juez|vi[aá]ticos|exhibici|campamento/.test(n)) return { target: 'evento' };
  return { target: 'producto', category: 'servicio' };
}

/** Evento al que pertenece un producto o servicio por su nombre: "8 Boletos festival de navidad 2026, uso…" → "Festival de Navidad 2026". */
export function eventNameFrom(name: string): string | null {
  const m = name.match(/(festival(?:\s+de)?\s+[a-záéíóúñ]+(?:\s+\d{4})?|intramurales?(?:\s+\d{1,2}\s+de\s+[a-záéíóúñ]+(?:\s+\d{4})?)?|copa\s+[a-záéíóúñ]+(?:\s+\d{4})?|curso\s+de\s+verano(?:\s+\d{4})?)/i);
  if (!m) return null;
  const small = new Set(['de', 'del', 'la', 'y']);
  return m[1].toLowerCase().replace(/\s+/g, ' ').split(' ').map((w, i) => (i > 0 && small.has(w) ? w : w.charAt(0).toUpperCase() + w.slice(1))).join(' ');
}

const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
/** Fecha del evento según su nombre: "Intramural 22 de Marzo" (año de las ventas) → "2026-03-22"; "Copa Agot" → null. */
export function eventDateFrom(name: string, year: number): string | null {
  const m = name.toLowerCase().match(/(\d{1,2})\s+de\s+([a-záéíóú]+)(?:\s+(?:de\s+)?(\d{4}))?/);
  if (!m) return null;
  const mi = MESES.findIndex(x => x.startsWith(m[2].slice(0, 3)));
  if (mi < 0) return null;
  return `${m[3] ?? year}-${String(mi + 1).padStart(2, '0')}-${m[1].padStart(2, '0')}`;
}
/** Palabra que agrupa eventos del mismo tipo cuando el concepto es general ("Leotardo y moño Intramurales" → "intramural"). */
export function eventFamily(name: string): string | null {
  const m = name.toLowerCase().match(/intramural|festival|copa|curso de verano|competencia|torneo/);
  return m ? m[0] : null;
}
/** El evento de la familia con la fecha más cercana igual o posterior a la venta; null si ya no hay ninguno después.
 *  graceDays: lo pagado hasta esos días DESPUÉS de un evento todavía cuenta para ese evento (leotardos que se pagan tarde). */
export function nextEvent<E extends { name: string; date: string | null }>(family: string, soldOn: string, events: E[], graceDays = 0): E | null {
  const from = new Date(Date.parse(soldOn + 'T12:00:00Z') - graceDays * 86400000).toISOString().slice(0, 10);
  return events.filter(e => e.date && e.date >= from && e.name.toLowerCase().includes(family))
    .sort((a, b) => a.date!.localeCompare(b.date!))[0] ?? null;
}
