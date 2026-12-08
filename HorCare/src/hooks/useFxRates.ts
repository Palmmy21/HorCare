import { useCallback, useEffect, useState } from 'react';
import { fetchThbRates, type RateSnapshot } from '../shared/currency';

/** Live baht rates (src/shared/currency.ts): loaded on mount when `enabled`, refreshed on demand. */
export function useFxRates(enabled = true) {
  const [snap, setSnap] = useState<RateSnapshot | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);

  const load = useCallback(async (force = false) => {
    setLoading(true);
    try {
      setSnap(await fetchThbRates({ force }));
      setError(false);
    } catch {
      setError(true);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    fetchThbRates().then(s => { if (!cancelled) { setSnap(s); setError(false); } }).catch(() => { if (!cancelled) setError(true); });
    return () => { cancelled = true; };
  }, [enabled]);

  return { snap, loading, error, refresh: () => load(true) };
}
