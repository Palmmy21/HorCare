import { useState } from 'react';
import { Trash2 } from 'lucide-react';
import toast from 'react-hot-toast';
import { auth } from '../../firebase/config';
import { apiPost } from '../../utils/api';
import type { Room } from '../../types';

/**
 * Requests to delete a room from housekeepers and team members. Nobody but the owner deletes one: the owner approves here
 * (the room is deleted) or turns it down (the request is cleared). Both go to the activity log (api/_housekeeper-rooms.ts).
 */
export default function RoomDeleteRequests({ uid, buildingId, rooms, unitName = 'ห้อง' }: { uid: string; buildingId: string; rooms: Room[]; unitName?: string }) {
  const [busy, setBusy] = useState<string | null>(null);
  const pending = rooms.filter(r => r.delete_request);
  if (pending.length === 0) return null;
  const isOwner = auth.currentUser?.uid === uid;

  const decide = async (r: Room, approve: boolean) => {
    if (approve && !window.confirm(`ลบ${unitName} ${r.room_number} ถาวร? ข้อมูลของ${unitName}นี้จะหายไปและกู้คืนไม่ได้`)) return;
    setBusy(r.id);
    try {
      await apiPost('housekeeper-rooms', { action: 'decide_delete', owner_uid: uid, building_id: buildingId, room_id: r.id, approve });
      toast.success(approve ? `ลบ${unitName} ${r.room_number} แล้ว` : `ไม่อนุมัติ ${unitName} ${r.room_number} ยังอยู่เหมือนเดิม`);
    } catch {
      toast.error('บันทึกไม่สำเร็จ กรุณาลองใหม่');
    } finally {
      setBusy(null);
    }
  };

  return (
    <div style={{ background: '#FFF8F0', border: '1px solid #F8D9B5', borderRadius: 12, padding: '0.875rem 1rem', marginBottom: '1.25rem' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', fontWeight: 700, color: '#9A3412', marginBottom: '0.5rem' }}>
        <Trash2 size={18} /> คำขอลบ{unitName} ({pending.length})
      </div>
      {!isOwner && <div style={{ fontSize: '0.8rem', color: '#9A3412', marginBottom: '0.5rem' }}>เฉพาะเจ้าของหอเท่านั้นที่อนุมัติได้</div>}
      <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
        {pending.map(r => (
          <div key={r.id} style={{ background: '#fff', borderRadius: 10, border: '1px solid #F3E1CC', padding: '0.625rem 0.75rem', display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: '0.5rem' }}>
            <div style={{ minWidth: 0 }}>
              <div style={{ fontWeight: 700, color: '#102A43' }}>{unitName} {r.room_number}</div>
              <div style={{ fontSize: '0.8rem', color: '#557089' }}>
                โดย {r.delete_request!.name} · {new Date(r.delete_request!.requested_at).toLocaleString('th-TH', { dateStyle: 'medium', timeStyle: 'short' })}
                {r.delete_request!.reason ? ` · เหตุผล: ${r.delete_request!.reason}` : ''}
              </div>
            </div>
            {isOwner && (
              <div style={{ display: 'flex', gap: '0.4rem' }}>
                <button type="button" className="btn btn-secondary" disabled={busy === r.id} onClick={() => { void decide(r, false); }} style={{ fontSize: '0.8rem', padding: '0.35rem 0.75rem' }}>
                  ไม่อนุมัติ
                </button>
                <button type="button" disabled={busy === r.id} onClick={() => { void decide(r, true); }} style={{ fontSize: '0.8rem', padding: '0.35rem 0.75rem', borderRadius: 8, border: 'none', background: '#B91C1C', color: '#fff', fontWeight: 700, cursor: 'pointer' }}>
                  อนุมัติ ลบ{unitName}
                </button>
              </div>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
