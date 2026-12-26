import { useCallback, useEffect, useState } from 'react';
import { collection, deleteDoc, deleteField, doc, onSnapshot, serverTimestamp, setDoc, updateDoc } from 'firebase/firestore';
import { db } from '../firebase/config';
import { logActivity } from '../utils/auditLog';
import type { RouterDevice, RouterFields } from '../shared/routers';

const OPTIONAL = ['port', 'location', 'brand_model', 'isp', 'note'] as const;

/** What the activity log keeps: never the note, in case someone typed a password there. */
const logged = (r: RouterFields) => ({ name: r.name, ip_address: r.ip_address, protocol: r.protocol, port: r.port ?? null });

/** Live routers of one property (users/{uid}/buildings/{bid}/routers). Only the owner may write (Firestore rules). */
export function useRouters(ownerUid: string, buildingId: string | null, userUid: string) {
  const path = ownerUid && buildingId ? `users/${ownerUid}/buildings/${buildingId}/routers` : null;
  const [snap, setSnap] = useState<{ path: string; routers: RouterDevice[]; error: string | null } | null>(null);

  useEffect(() => {
    if (!path) return;
    return onSnapshot(
      collection(db, path),
      s => setSnap({
        path, error: null,
        routers: s.docs.map(d => ({ ...d.data(), id: d.id }) as RouterDevice).sort((a, b) => a.name.localeCompare(b.name, 'th', { numeric: true })),
      }),
      err => setSnap({ path, routers: [], error: err.code === 'permission-denied' ? 'คุณไม่มีสิทธิ์ดูเราเตอร์ของตึกนี้' : 'โหลดข้อมูลเราเตอร์ไม่สำเร็จ กรุณาลองใหม่อีกครั้ง' }),
    );
  }, [path]);

  const addRouter = useCallback(async (fields: RouterFields) => {
    if (!path) return;
    const ref = doc(collection(db, path));
    await setDoc(ref, { ...fields, created_by: userUid, created_at: serverTimestamp(), updated_at: serverTimestamp() });
    logActivity({ action: 'CREATE', resourceType: 'router', resourceId: ref.id, resourceLabel: fields.name, after: logged(fields), propertyId: buildingId });
  }, [path, userUid, buildingId]);

  const updateRouter = useCallback(async (before: RouterDevice, fields: RouterFields) => {
    if (!path) return;
    const cleared = Object.fromEntries(OPTIONAL.filter(k => fields[k] === undefined).map(k => [k, deleteField()]));
    await updateDoc(doc(db, path, before.id), { ...fields, ...cleared, updated_at: serverTimestamp() });
    logActivity({ action: 'UPDATE', resourceType: 'router', resourceId: before.id, resourceLabel: fields.name, before: logged(before), after: logged(fields), propertyId: buildingId });
  }, [path, buildingId]);

  const deleteRouter = useCallback(async (r: RouterDevice) => {
    if (!path) return;
    await deleteDoc(doc(db, path, r.id));
    logActivity({ action: 'DELETE', resourceType: 'router', resourceId: r.id, resourceLabel: r.name, before: logged(r), propertyId: buildingId });
  }, [path, buildingId]);

  const current = snap && snap.path === path ? snap : null;
  return {
    routers: current?.routers ?? [], loading: !!path && !current, error: current?.error ?? null,
    addRouter, updateRouter, deleteRouter,
  };
}
