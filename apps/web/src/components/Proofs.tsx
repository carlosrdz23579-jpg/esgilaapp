import { useCallback, useEffect, useState } from 'react';
import { supabase } from '../lib/supabase';
import { useAuth } from '../lib/auth';
import { shrinkImage } from '../lib/prefs';
import { formatMXN } from '../lib/money';

// Comprobantes: transferencias, vouchers de tarjeta, recibos firmados y fotos del corte.
// No se borran: se anulan con motivo. Las transferencias las verifica una segunda persona.
export type ProofKind = 'transferencia' | 'tarjeta' | 'recibo_firmado' | 'corte' | 'otro';
export type ProofTarget = { target: 'sale_payment'; targetId: string } | { target: 'cash_session'; targetId: string } | { target: 'payroll'; runId: string; employeeId: string };
export interface Proof { id: string; kind: ProofKind; path: string | null; terminal_id: string | null; auth_code: string | null; amount_cents: number | null; note: string | null;
  author_name: string | null; created_by: string; created_at: string; verified_name: string | null; verified_at: string | null; voided_at: string | null; void_reason: string | null; voided_name: string | null }
export const KIND_LABEL: Record<ProofKind, string> = { transferencia: 'Comprobante de transferencia', tarjeta: 'Voucher / autorización de tarjeta', recibo_firmado: 'Recibo firmado', corte: 'Foto del corte firmado', otro: 'Otro' };

/** Sube un archivo (las fotos se reducen) y devuelve su ruta en el bucket "comprobantes". */
export async function uploadProofFile(company: string, folder: string, file: File): Promise<string> {
  const isImg = file.type.startsWith('image/');
  const blob = isImg ? await shrinkImage(file, 1600) : file;
  const ext = isImg ? 'jpg' : (file.name.split('.').pop() || 'pdf').toLowerCase();
  const path = `${company}/${folder}/${crypto.randomUUID()}.${ext}`;
  const { error } = await supabase.storage.from('comprobantes').upload(path, blob, { contentType: isImg ? 'image/jpeg' : file.type || 'application/pdf' });
  if (error) throw new Error(`No se pudo subir el archivo: ${error.message}`);
  return path;
}

/** Registra un comprobante (con archivo y/o número de autorización). */
export async function addProof(company: string, t: ProofTarget, p: { kind: ProofKind; file?: File | null; terminalId?: string | null; authCode?: string | null; amountCents?: number | null; note?: string | null }) {
  const folder = t.target === 'payroll' ? `nomina/${t.runId}` : t.target === 'cash_session' ? `cortes/${t.targetId}` : `cobros/${t.targetId}`;
  const path = p.file ? await uploadProofFile(company, folder, p.file) : null;
  const { error } = await supabase.from('proofs').insert({ company_id: company, target: t.target,
    target_id: t.target === 'payroll' ? null : t.targetId, run_id: t.target === 'payroll' ? t.runId : null, employee_id: t.target === 'payroll' ? t.employeeId : null,
    kind: p.kind, path, terminal_id: p.terminalId || null, auth_code: p.authCode?.trim() || null, amount_cents: p.amountCents ?? null, note: p.note?.trim() || null });
  if (error) throw new Error(error.message);
}

export async function openProof(path: string) {
  const { data, error } = await supabase.storage.from('comprobantes').createSignedUrl(path, 300);
  if (error || !data) return alert('No se pudo abrir el archivo.');
  window.open(data.signedUrl, '_blank', 'noopener');
}

/** Lista de comprobantes de un pago / corte / pago de nómina, con subir varios, ver, verificar y anular. */
export function ProofBox({ company, t, kinds, compact, onChanged }: { company: string; t: ProofTarget; kinds: ProofKind[]; compact?: boolean; onChanged?: (n: number) => void }) {
  const { user } = useAuth();
  const [rows, setRows] = useState<Proof[]>([]); const [kind, setKind] = useState<ProofKind>(kinds[0]); const [busy, setBusy] = useState(false); const [msg, setMsg] = useState<string | null>(null);
  const key = t.target === 'payroll' ? `${t.runId}|${t.employeeId}` : t.targetId;
  const load = useCallback(async () => {
    let q = supabase.from('proofs').select('*').eq('target', t.target).order('created_at');
    q = t.target === 'payroll' ? q.eq('run_id', t.runId).eq('employee_id', t.employeeId) : q.eq('target_id', t.targetId);
    const { data } = await q; const list = (data as Proof[]) ?? []; setRows(list); onChanged?.(list.filter(p => !p.voided_at).length);
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { load(); }, [load]);
  async function upload(files: FileList | null) {
    if (!files?.length) return; setBusy(true); setMsg(null);
    try { for (const f of [...files]) await addProof(company, t, { kind, file: f }); } catch (e) { setMsg((e as Error).message); }
    setBusy(false); load();
  }
  async function verify(p: Proof) { const { error } = await supabase.from('proofs').update({ verified_at: new Date().toISOString() }).eq('id', p.id); if (error) setMsg(error.message); else load(); }
  async function voidIt(p: Proof) {
    const r = prompt('¿Por qué se anula este comprobante?'); if (!r) return;
    const { error } = await supabase.from('proofs').update({ voided_at: new Date().toISOString(), void_reason: r }).eq('id', p.id); if (error) setMsg(error.message); else load();
  }
  const live = rows.filter(p => !p.voided_at);
  return (
    <div className={`space-y-1 text-xs ${compact ? '' : 'rounded-lg border p-2'}`}>
      {rows.map(p => <div key={p.id} className={`flex flex-wrap items-center gap-2 ${p.voided_at ? 'text-slate-400 line-through' : ''}`}>
        <span>{p.kind === 'tarjeta' ? '💳' : p.kind === 'transferencia' ? '🏦' : '📄'}</span>
        {p.path ? <button className="text-brand underline" onClick={() => openProof(p.path!)}>{KIND_LABEL[p.kind]}</button> : <span>{KIND_LABEL[p.kind]}</span>}
        {p.auth_code && <span>aut. <b>{p.auth_code}</b></span>}{p.amount_cents ? <span>{formatMXN(p.amount_cents)}</span> : null}
        <span className="text-slate-400">{p.author_name} · {new Date(p.created_at).toLocaleDateString('es-MX', { day: 'numeric', month: 'short' })}</span>
        {p.verified_at ? <span className="rounded bg-green-100 px-1 text-green-700">✓ verificado por {p.verified_name}</span>
          : !p.voided_at && p.kind === 'transferencia' && (p.created_by !== user?.id || user?.role === 'director') && <button className="rounded border border-green-500 px-1 text-green-700" onClick={() => verify(p)}>Verificar</button>}
        {p.voided_at ? <span>anulado: {p.void_reason}</span> : <button className="text-slate-400 hover:text-red-600" onClick={() => voidIt(p)}>anular</button>}
      </div>)}
      {!live.length && <p className="font-medium text-red-600">Sin comprobante</p>}
      <div className="flex flex-wrap items-center gap-2">
        {kinds.length > 1 && <select className="rounded border px-1 py-0.5" value={kind} onChange={e => setKind(e.target.value as ProofKind)}>{kinds.map(k => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}</select>}
        <label className={`cursor-pointer rounded border px-2 py-0.5 ${busy ? 'opacity-50' : 'hover:bg-slate-50'}`}>📎 {busy ? 'Subiendo…' : live.length ? 'Agregar otro' : 'Subir foto o PDF'}
          <input type="file" multiple accept="image/*,application/pdf" className="hidden" disabled={busy} onChange={e => { upload(e.target.files); e.target.value = ''; }} /></label>
      </div>
      {msg && <p className="text-red-700">{msg}</p>}
    </div>
  );
}
