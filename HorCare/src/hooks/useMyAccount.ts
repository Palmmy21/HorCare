import { useEffect, useState } from 'react';
import { doc, onSnapshot } from 'firebase/firestore';
import { db } from '../firebase/config';
import { accountRole, grantsOf, type HousekeeperGrant } from '../shared/housekeeperRooms';
import type { StaffRole } from '../shared/workOrders';
import type { HousekeeperSession } from '../types';

export interface MyAccount {
  /** what the owner currently allows this person to do with rooms and rates; the server checks it again on every save */
  grants: HousekeeperGrant[];
  /** ช่าง or แม่บ้าน, as an admin labelled them */
  role: StaffRole;
  /** the property's name now (a branch can be renamed while someone is signed in) */
  placeName: string;
}

/** Live data at a path the session may read; null until it arrives, or when it may not. */
function useLiveDoc(path: string): Record<string, unknown> | null {
  const [state, setState] = useState<{ path: string; data: Record<string, unknown> | null }>({ path: '', data: null });
  useEffect(() => {
    if (!path) return;
    return onSnapshot(doc(db, path), snap => setState({ path, data: snap.data() ?? null }), () => setState({ path, data: null }));
  }, [path]);
  return state.path === path ? state.data : null;
}

/**
 * The signed-in team member's own account (a phone + passcode or LINE session), read live: a switch the owner flips, a new
 * label or a renamed branch shows at once.
 */
export function useMyAccount(session: HousekeeperSession | null): MyAccount {
  const base = session ? `users/${session.owner_uid}/buildings/${session.building_id}` : '';
  const account = useLiveDoc(session ? `${base}/housekeepers/${session.maid_id}` : '');
  const building = useLiveDoc(base);
  const name = typeof building?.name === 'string' ? building.name.trim() : '';
  return {
    grants: grantsOf(account),
    role: accountRole(account ?? { role: session?.role }),
    placeName: name || session?.building_name || '',
  };
}
