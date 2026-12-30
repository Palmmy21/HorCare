import { useEffect, useState } from 'react';
import { doc, onSnapshot } from 'firebase/firestore';
import { db } from '../firebase/config';
import { grantsOf, type HousekeeperGrant } from '../shared/housekeeperRooms';
import type { HousekeeperSession } from '../types';

/**
 * What the owner currently allows this housekeeper to do with rooms. Read live from her own record, so a switch the
 * owner flips shows (or hides) the buttons at once; the server checks it again on every save.
 */
export function useMyRoomGrants(session: HousekeeperSession): HousekeeperGrant[] {
  const [grants, setGrants] = useState<HousekeeperGrant[]>([]);
  useEffect(() => onSnapshot(
    doc(db, `users/${session.owner_uid}/buildings/${session.building_id}/housekeepers/${session.maid_id}`),
    snap => setGrants(grantsOf(snap.data())),
    () => setGrants([]),
  ), [session.owner_uid, session.building_id, session.maid_id]);
  return grants;
}

