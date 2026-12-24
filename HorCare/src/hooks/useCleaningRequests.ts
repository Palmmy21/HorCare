import { useEffect, useState, useCallback } from 'react';
import {
  collection, doc, onSnapshot, addDoc, updateDoc, deleteDoc, or, query, where
} from 'firebase/firestore';
import { db } from '../firebase/config';
import type { CleaningRequest, CleaningStatus } from '../types';
import { raiseTeamAlert } from '../utils/alerts';
import { RECENTLY_CHANGED_MS } from './useMaintenanceRequests';

/** Statuses of housekeeping jobs that still need someone (badges, floor plan). */
export const ACTIVE_CLEANING_STATUSES: CleaningStatus[] = ['open', 'pending', 'assigned', 'in_progress'];

export function useCleaningRequests(
  uid: string | null,
  buildingId: string | null,
  roomId?: string,
  maidId?: string,
  /** activeOnly: only jobs still to do plus those changed in the last few days (see useMaintenanceRequests). */
  opts?: { activeOnly?: boolean },
) {
  const activeOnly = !!opts?.activeOnly && !roomId;
  const [requests, setRequests] = useState<CleaningRequest[]>([]);
  const [loaded, setLoaded] = useState(false);
  /** Loading only while there is something to load; with no property selected there is nothing to wait for. */
  const loading = !!(uid && buildingId) && !loaded;

  useEffect(() => {
    if (!uid || !buildingId) return;

    const col = collection(db, `users/${uid}/buildings/${buildingId}/cleaning`);
    let q = activeOnly
      ? query(col, or(
          where('status', 'in', ACTIVE_CLEANING_STATUSES),
          where('updated_at', '>=', new Date(Date.now() - RECENTLY_CHANGED_MS).toISOString()),
        ))
      : query(col);

    if (roomId) {
      q = query(col, where('room_id', '==', roomId));
    }

    const unsub = onSnapshot(
      q,
      snap => {
        let docs = snap.docs.map(d => ({ ...d.data(), id: d.id } as CleaningRequest));
        
        // Filter by maid if in maid specific scope (or show all unassigned + assigned to this maid)
        if (maidId) {
          docs = docs.filter(r => !r.assigned_maid_id || r.assigned_maid_id === maidId);
        }

        // Sort by urgency then created_at desc
        docs.sort((a, b) => {
          if (a.urgency !== b.urgency) return a.urgency === 'urgent' ? -1 : 1;
          return (b.created_at || '').localeCompare(a.created_at || '');
        });

        setRequests(docs);
        setLoaded(true);
      },
      err => {
        console.error('Cleaning onSnapshot error:', err);
        setLoaded(true);
      }
    );

    return unsub;
  }, [uid, buildingId, roomId, maidId, activeOnly]);

  const buildingPath = uid && buildingId ? `users/${uid}/buildings/${buildingId}` : null;

  const addRequest = useCallback(async (data: Partial<CleaningRequest>) => {
    if (!buildingPath) return;
    const now = new Date().toISOString();
    const ref = await addDoc(collection(db, buildingPath, 'cleaning'), {
      status: 'pending',
      ...data,
      created_at: now,
      updated_at: now,
    });
    // written from the app (front desk, owner): the team hears about it, and the housekeepers on LINE
    if (uid && buildingId && data.room_number) {
      raiseTeamAlert({
        ownerUid: uid, buildingId, type: 'cleaning', roomNumber: String(data.room_number),
        title: `🧹 งานแม่บ้านใหม่ ห้อง ${data.room_number}`, body: [data.preferred_date, data.description].filter(Boolean).join(' · '),
      });
    }
    return ref;
  }, [buildingPath, uid, buildingId]);

  const assignMaid = useCallback(async (
    reqId: string,
    maidOrId: string | { id: string; name: string; phone: string },
    maidName?: string,
    maidPhone?: string,
  ) => {
    if (!buildingPath) return;
    const id = typeof maidOrId === 'string' ? maidOrId : maidOrId.id;
    const name = typeof maidOrId === 'string' ? (maidName || '') : maidOrId.name;
    const phone = typeof maidOrId === 'string' ? (maidPhone || '') : maidOrId.phone;

    await updateDoc(doc(db, buildingPath, 'cleaning', reqId), {
      status: 'in_progress',
      assigned_maid_id: id,
      assigned_maid_name: name,
      assigned_maid_phone: phone,
      updated_at: new Date().toISOString(),
    });
  }, [buildingPath]);

  const acceptRequest = useCallback(async (
    reqId: string,
    maidOrId?: string | { id: string; name: string; phone: string },
    maidName?: string,
    maidPhone?: string,
  ) => {
    if (!buildingPath) return;
    const updates: Partial<CleaningRequest> = {
      status: 'in_progress',
      accepted_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };
    if (maidOrId) {
      if (typeof maidOrId === 'string') {
        updates.assigned_maid_id = maidOrId;
        updates.assigned_maid_name = maidName || '';
        updates.assigned_maid_phone = maidPhone || '';
      } else {
        updates.assigned_maid_id = maidOrId.id;
        updates.assigned_maid_name = maidOrId.name;
        updates.assigned_maid_phone = maidOrId.phone;
      }
    }
    await updateDoc(doc(db, buildingPath, 'cleaning', reqId), updates);
    if (uid && buildingId) {
      raiseTeamAlert({ ownerUid: uid, buildingId, type: 'job_status', kind: 'cleaning', title: `🧹 ${updates.assigned_maid_name || 'แม่บ้าน'}: รับงานทำความสะอาดแล้ว` });
    }
  }, [buildingPath, uid, buildingId]);

  const completeRequest = useCallback(async (
    reqId: string,
    noteOrOpts?: string | {
      completed_by?: 'maid' | 'landlord';
      completion_notes?: string;
      completion_photo_url?: string | null;
      fee?: number;
    }
  ) => {
    if (!buildingPath) return;
    const note = typeof noteOrOpts === 'string' ? noteOrOpts : noteOrOpts?.completion_notes;
    const completedBy = typeof noteOrOpts === 'object' && noteOrOpts?.completed_by ? noteOrOpts.completed_by : 'maid';

    await updateDoc(doc(db, buildingPath, 'cleaning', reqId), {
      status: 'completed',
      completed_at: new Date().toISOString(),
      completed_by: completedBy,
      ...(note && { completion_notes: note, completed_note: note }),
      updated_at: new Date().toISOString(),
    });
    if (uid && buildingId) {
      raiseTeamAlert({ ownerUid: uid, buildingId, type: 'job_status', kind: 'cleaning', title: '✅ งานทำความสะอาดเสร็จแล้ว', body: note ?? '' });
    }
  }, [buildingPath, uid, buildingId]);

  const updateStatus = useCallback(async (
    reqId: string,
    status: CleaningStatus,
    notes?: string
  ) => {
    if (!buildingPath) return;
    await updateDoc(doc(db, buildingPath, 'cleaning', reqId), {
      status,
      ...(notes !== undefined && { completion_notes: notes, completed_note: notes }),
      updated_at: new Date().toISOString(),
    });
  }, [buildingPath]);

  const deleteRequest = useCallback(async (reqId: string) => {
    if (!buildingPath) return;
    await deleteDoc(doc(db, buildingPath, 'cleaning', reqId));
  }, [buildingPath]);

  return {
    requests,
    loading,
    addRequest,
    assignMaid,
    acceptRequest,
    completeRequest,
    updateStatus,
    deleteRequest,
  };
}
