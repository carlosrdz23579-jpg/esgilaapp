import { useEffect, useState } from 'react';

// Datos de reportes que se cargan una vez y se quedan (aunque cambies de pestaña o de módulo)
// hasta que alguien toque "Actualizar". Así una presentación no espera a que todo cargue cada vez.
const cache = new Map<string, { gen: number; data: unknown; at: number }>();
let gen = 0;
export const refreshReports = () => { gen++; window.dispatchEvent(new Event('esgila:reports-refresh')); };
export const reportsLoadedAt = () => Math.max(0, ...[...cache.values()].filter(v => v.gen === gen).map(v => v.at));

export function useCached<T>(key: string, load: () => Promise<T>): { data: T | null; err: string | null } {
  const hit = cache.get(key);
  const [state, setState] = useState<{ key: string; data: T | null; err: string | null }>(() => ({ key, data: hit && hit.gen === gen ? (hit.data as T) : null, err: null }));
  const [g, setG] = useState(gen);
  useEffect(() => { const h = () => setG(gen); window.addEventListener('esgila:reports-refresh', h); return () => window.removeEventListener('esgila:reports-refresh', h); }, []);
  useEffect(() => {
    const c = cache.get(key);
    if (c && c.gen === gen) { setState({ key, data: c.data as T, err: null }); return; }
    let alive = true; setState({ key, data: null, err: null });
    load().then(d => { cache.set(key, { gen, data: d, at: Date.now() }); if (alive) setState({ key, data: d, err: null }); })
      .catch(e => { if (alive) setState({ key, data: null, err: (e as Error).message }); });
    return () => { alive = false; };
  }, [key, g]); // eslint-disable-line react-hooks/exhaustive-deps
  return state.key === key ? { data: state.data, err: state.err } : { data: null, err: null };
}
