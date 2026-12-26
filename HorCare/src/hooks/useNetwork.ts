// แอดมินเน็ต: the live picture of a property's network, refreshed while the page is on screen.
import { useCallback, useEffect, useState } from 'react';
import { apiPost, ApiError } from '../utils/api';
import type { NetworkOverview } from '../shared/network';

const REFRESH_MS = 10_000;

export type NetworkAction = (action: string, body?: object) => Promise<Record<string, unknown>>;

export const networkError = (err: unknown): string => {
  const e = err as ApiError;
  if (e.code === 'plan_required') return 'แพ็กเกจหมดอายุแล้ว ต่อแพ็กเกจเพื่อใช้แอดมินเน็ตต่อ';
  if (e.code === 'forbidden') return 'บัญชีนี้ไม่มีสิทธิ์จัดการเน็ตของสาขานี้';
  if (e instanceof ApiError) return e.message;
  return 'ต่ออินเทอร์เน็ตไม่ได้ ลองใหม่อีกครั้ง';
};

export function useNetworkAction(ownerUid: string, buildingId: string | null): NetworkAction {
  return useCallback((action, body = {}) => apiPost('network', { ...body, action, owner_uid: ownerUid, building_id: buildingId }), [ownerUid, buildingId]);
}

export function useNetwork(call: NetworkAction) {
  const [data, setData] = useState<NetworkOverview | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      setData(await call('overview') as unknown as NetworkOverview);
      setError(null);
    } catch (err) {
      setError(networkError(err));
    }
  }, [call]);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>, stopped = false;
    const tick = async () => {
      // a tab nobody looks at asks for nothing, and the router goes back to its slow pace
      if (document.visibilityState === 'visible') await refresh();
      if (!stopped) timer = setTimeout(tick, REFRESH_MS);
    };
    void tick();
    const onShow = () => { if (document.visibilityState === 'visible') { clearTimeout(timer); void tick(); } };
    document.addEventListener('visibilitychange', onShow);
    return () => { stopped = true; clearTimeout(timer); document.removeEventListener('visibilitychange', onShow); };
  }, [refresh]);

  return { data, error, refresh };
}
