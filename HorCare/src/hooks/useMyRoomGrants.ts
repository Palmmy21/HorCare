import { useEffect, useState } from 'react';
import { doc, onSnapshot } from 'firebase/firestore';
import { db } from '../firebase/config';
import { grantsOf, type HousekeeperGrant } from '../shared/housekeeperRooms';
import type { HousekeeperSession } from '../types';

/**
 * What the owner currently allows this housekeeper to do with rooms. Read live from her own record, so a switch the
 * owner flips shows (or hides) the buttons at once; the server checks it again on every save.
 */
export function useMyRoomGrants(session: HousekeeperSession | null): HousekeeperGrant[] {
  const [state, setState] = useState<{ key: string; grants: HousekeeperGrant[] }>({ key: '', grants: [] });
  const key = session ? `users/${session.owner_uid}/buildings/${session.building_id}/housekeepers/${session.maid_id}` : '';
  useEffect(() => {
    if (!key) return;
    return onSnapshot(doc(db, key), snap => setState({ key, grants: grantsOf(snap.data()) }), () => setState({ key, grants: [] }));
  }, [key]);
  return state.key === key ? state.grants : [];
}

