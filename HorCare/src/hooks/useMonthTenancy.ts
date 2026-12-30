import { useCallback, useEffect, useRef, useState } from 'react';
import { apiPost } from '../utils/api';
import type { MonthTenancy } from '../shared/monthTenancy';
import type { Stay } from '../shared/prorate';

export interface MonthTenancies {
  /** 'off' = not asked (nothing to decide here); 'failed' = could not be read, so every room is asked about */
  status: 'off' | 'loading' | 'ready' | 'failed';
  rooms: Record<string, MonthTenancy>;
  keepsTenants: boolean;
  /** Rooms lived in for part of the month, for rent by the day (shared/prorate.ts monthRent). undefined = not asked for, or not read. */
  stays?: Record<string, Stay>;
  reload: () => void;
}

const REFRESH_AFTER_MS = 30_000;

/**
 * Which rooms had a tenant in a month, from /api/room-tenancy (states only, so a housekeeper may ask too). Read again when
 * the person comes back to the tab: a tenant may have been added meanwhile. `withStays` = the property bills rent by the day.
 */
export function useMonthTenancy(ownerUid: string | null | undefined, buildingId: string | null | undefined, month: string, enabled: boolean, withStays = false): MonthTenancies {
  const key = enabled && ownerUid && buildingId ? `${ownerUid}/${buildingId}/${month}${withStays ? '/stays' : ''}` : '';
  const [got, setGot] = useState<{ key: string; ok: boolean; rooms: Record<string, MonthTenancy>; keepsTenants: boolean; stays?: Record<string, Stay> }>({ key: '', ok: true, rooms: {}, keepsTenants: false });
  const [tick, setTick] = useState(0);
  const readAt = useRef(0);

  useEffect(() => {
    if (!key) return;
    let cancelled = false;
    apiPost<{ rooms: Record<string, MonthTenancy>; keeps_tenants: boolean; stays?: Record<string, Stay> }>('room-tenancy', {
      action: 'month', owner_uid: ownerUid, building_id: buildingId, month, ...(withStays ? { stays: true } : {}),
    })
      .then(r => { if (!cancelled) { readAt.current = Date.now(); setGot({ key, ok: true, rooms: r.rooms, keepsTenants: r.keeps_tenants, stays: r.stays }); } })
      // a refresh that fails keeps what was read before; a first read that fails leaves the choice to the person
      .catch(() => { if (!cancelled) setGot(prev => (prev.key === key && prev.ok ? prev : { key, ok: false, rooms: {}, keepsTenants: false })); });
    return () => { cancelled = true; };
  }, [key, tick, ownerUid, buildingId, month, withStays]);

  useEffect(() => {
    if (!key) return;
    const onBack = () => { if (document.visibilityState === 'visible' && Date.now() - readAt.current > REFRESH_AFTER_MS) setTick(t => t + 1); };
    document.addEventListener('visibilitychange', onBack);
    return () => document.removeEventListener('visibilitychange', onBack);
  }, [key]);

  const reload = useCallback(() => setTick(t => t + 1), []);
  if (!key) return { status: 'off', rooms: {}, keepsTenants: false, reload };
  if (got.key !== key) return { status: 'loading', rooms: {}, keepsTenants: false, reload };
  return { status: got.ok ? 'ready' : 'failed', rooms: got.rooms, keepsTenants: got.keepsTenants, stays: got.stays, reload };
}
