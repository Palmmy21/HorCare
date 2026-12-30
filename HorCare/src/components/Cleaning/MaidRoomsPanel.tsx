import { useEffect, useMemo, useState } from 'react';
import { wingLabel, wingsOf } from '../../shared/wings';
import { collection, onSnapshot } from 'firebase/firestore';
import { Building2, Clock, Pencil, Plus, Search, Trash2, X } from 'lucide-react';
import { toast } from 'react-hot-toast';
import { db } from '../../firebase/config';
import { apiPost, ApiError } from '../../utils/api';
import {
  housekeeperFields, HOUSEKEEPER_ROOM_FIELDS,
  type HousekeeperGrant, type HousekeeperRoomField, type HousekeeperRoomPatch,
} from '../../shared/housekeeperRooms';
import type { HousekeeperSession, Room } from '../../types';

const ERRORS: Record<string, string> = {
  duplicate_room_numbers: 'มีห้องเลขนี้อยู่แล้ว ลองใช้เลขอื่น',
  not_allowed_by_owner: 'เจ้าของหอปิดสิทธิ์นี้แล้ว',
  forbidden: 'บัญชีนี้ใช้งานไม่ได้แล้ว ลองออกจากระบบแล้วเข้าใหม่',
  license_expired: 'แพ็กเกจของหอพักหมดอายุ แจ้งเจ้าของหอค่ะ',
  invalid_input: 'ข้อมูลไม่ถูกต้อง ตรวจตัวเลขอีกครั้ง',
  room_not_found: 'ไม่พบห้องนี้แล้ว',
};
const errorText = (err: unknown) =>
  err instanceof ApiError ? (err.code === 'room_limit' ? err.message : ERRORS[err.code] ?? 'บันทึกไม่สำเร็จ ลองใหม่อีกครั้ง') : 'บันทึกไม่สำเร็จ ลองใหม่อีกครั้ง';

const baht = (n: number | undefined) => (typeof n === 'number' ? `${n.toLocaleString('th-TH')} บาท` : '-');
const inputStyle: React.CSSProperties = {
  width: '100%', padding: '0.7rem 0.85rem', borderRadius: 10, border: '1px solid #C3D0DE', fontSize: '1rem', background: '#fff',
};

interface Props { session: HousekeeperSession; grants: HousekeeperGrant[]; unitName?: string }

/** Rooms of the housekeeper's branch, with "add room" / "edit" when the owner allowed them. Built for a phone. */
export default function MaidRoomsPanel({ session, grants, unitName = 'ห้อง' }: Props) {
  const canCreate = grants.includes('room.create');
  const canUpdate = grants.includes('room.edit');
  const [rooms, setRooms] = useState<Room[]>([]);
  const [query, setQuery] = useState('');
  const [editing, setEditing] = useState<Room | 'new' | null>(null);
  const [askingDelete, setAskingDelete] = useState<Room | null>(null);

  useEffect(() => onSnapshot(
    collection(db, `users/${session.owner_uid}/buildings/${session.building_id}/rooms`),
    snap => setRooms(snap.docs.map(d => ({ ...d.data(), id: d.id } as Room))),
    () => setRooms([]),
  ), [session.owner_uid, session.building_id]);

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return rooms
      .filter(r => !q || String(r.room_number).toLowerCase().includes(q))
      .sort((a, b) => String(a.room_number).localeCompare(String(b.room_number), 'th', { numeric: true }));
  }, [rooms, query]);

  if (!canCreate && !canUpdate) return null;

  return (
    <div style={{ background: '#fff', borderRadius: 14, border: '1px solid #DCE5EF', padding: '1rem', display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.5rem' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', fontWeight: 700, color: '#102A43' }}>
          <Building2 size={20} style={{ color: '#0A6CC2' }} /> {unitName}ทั้งหมด ({rooms.length})
        </div>
        {canCreate && (
          <button
            type="button"
            onClick={() => setEditing('new')}
            style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem', padding: '0.6rem 1rem', borderRadius: 10, border: 'none', background: '#0A6CC2', color: '#fff', fontWeight: 700, fontSize: '0.95rem', cursor: 'pointer' }}
          >
            <Plus size={18} /> เพิ่ม{unitName}
          </button>
        )}
      </div>

      {rooms.length > 0 && (
        <>
          <div style={{ position: 'relative' }}>
            <Search size={16} style={{ position: 'absolute', left: 12, top: '50%', transform: 'translateY(-50%)', color: '#8FA3B8' }} />
            <input
              value={query}
              onChange={e => setQuery(e.target.value)}
              placeholder={`ค้นหาเลข${unitName}`}
              inputMode="search"
              style={{ ...inputStyle, paddingLeft: '2.2rem' }}
            />
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem', maxHeight: 420, overflowY: 'auto' }}>
            {shown.map(r => (
              <div key={r.id} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.5rem', padding: '0.65rem 0.75rem', border: '1px solid #EBF1F7', borderRadius: 10 }}>
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontWeight: 700, color: '#102A43' }}>{unitName} {r.room_number}</div>
                  <div style={{ fontSize: '0.8rem', color: '#557089' }}>
                    {[r.building_name && `ตึก ${r.building_name}`, r.floor && `ชั้น ${r.floor}`, `ค่าเช่า ${baht(r.rent_amount)}`].filter(Boolean).join(' · ')}
                  </div>
                </div>
                <div style={{ display: 'flex', gap: '0.4rem', flexShrink: 0 }}>
                  {canUpdate && (
                    <button
                      type="button"
                      onClick={() => setEditing(r)}
                      style={{ display: 'inline-flex', alignItems: 'center', gap: '0.3rem', padding: '0.5rem 0.85rem', borderRadius: 10, border: '1px solid #CFE2F6', background: '#F2F7FC', color: '#0A6CC2', fontWeight: 700, fontSize: '0.9rem', cursor: 'pointer' }}
                    >
                      <Pencil size={15} /> แก้ไข
                    </button>
                  )}
                  {r.delete_request ? (
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.25rem', padding: '0.45rem 0.6rem', borderRadius: 10, background: '#FFF4E5', color: '#B45309', fontWeight: 600, fontSize: '0.8rem' }}>
                      <Clock size={14} /> รออนุมัติลบ
                    </span>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setAskingDelete(r)}
                      aria-label={`ขอลบ${unitName} ${r.room_number}`}
                      style={{ display: 'inline-flex', alignItems: 'center', gap: '0.25rem', padding: '0.5rem 0.65rem', borderRadius: 10, border: '1px solid #F5C2C2', background: '#fff', color: '#B91C1C', fontWeight: 600, fontSize: '0.85rem', cursor: 'pointer' }}
                    >
                      <Trash2 size={15} /> ขอลบ
                    </button>
                  )}
                </div>
              </div>
            ))}
            {shown.length === 0 && <div style={{ textAlign: 'center', color: '#8FA3B8', padding: '1rem' }}>ไม่พบ{unitName}ที่ค้นหา</div>}
          </div>
        </>
      )}

      {askingDelete && (
        <DeleteRequest session={session} room={askingDelete} unitName={unitName} onClose={() => setAskingDelete(null)} />
      )}

      {editing && (
        <RoomForm
          session={session}
          room={editing === 'new' ? null : editing}
          wings={wingsOf(rooms)}
          unitName={unitName}
          onClose={() => setEditing(null)}
        />
      )}
    </div>
  );
}

function RoomForm({ session, room, wings, unitName, onClose }: { session: HousekeeperSession; room: Room | null; wings: string[]; unitName: string; onClose: () => void }) {
  const mode = room ? 'update' : 'create';
  const fields = housekeeperFields(mode);
  const [values, setValues] = useState<Record<string, string>>(() => {
    const v: Record<string, string> = {};
    for (const k of fields) {
      const cur = room?.[k as keyof Room];
      v[k] = cur === undefined || cur === null ? '' : String(cur);
    }
    return v;
  });
  const [saving, setSaving] = useState(false);

  const save = async () => {
    const out: HousekeeperRoomPatch = {};
    for (const k of fields) {
      const spec = HOUSEKEEPER_ROOM_FIELDS[k as HousekeeperRoomField];
      const raw = values[k].trim();
      const was = room?.[k as keyof Room];
      if (spec.kind === 'text') {
        if (room && raw === String(was ?? '')) continue;
        if (!room && !raw) continue;
        out[k] = raw;
      } else {
        if (!raw) continue; // an empty number keeps the current value (or the branch's default for a new room)
        const n = Number(raw.replace(/,/g, ''));
        if (!Number.isFinite(n) || n < 0) { toast.error(`${spec.label}ต้องเป็นตัวเลข`); return; }
        if (room && n === was) continue;
        out[k] = n;
      }
    }
    if (!room && !out.room_number) { toast.error(`ใส่เลข${unitName}ก่อนค่ะ`); return; }
    if (room && Object.keys(out).length === 0) { onClose(); return; }
    setSaving(true);
    try {
      const base = { owner_uid: session.owner_uid, building_id: session.building_id };
      if (room) await apiPost('housekeeper-rooms', { ...base, action: 'update', room_id: room.id, patch: out });
      else await apiPost('housekeeper-rooms', { ...base, action: 'create', room: out });
      toast.success(room ? 'บันทึกแล้ว' : `เพิ่ม${unitName} ${out.room_number} แล้ว`);
      onClose();
    } catch (err) {
      toast.error(errorText(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.5)', display: 'flex', alignItems: 'flex-end', justifyContent: 'center', zIndex: 1000 }}>
      <div style={{ background: '#fff', borderRadius: '16px 16px 0 0', maxWidth: 480, width: '100%', maxHeight: '92vh', overflowY: 'auto', boxShadow: '0 -10px 25px rgba(0,0,0,0.15)' }}>
        <div style={{ padding: '1rem 1.25rem', borderBottom: '1px solid #DCE5EF', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <div style={{ fontWeight: 800, fontSize: '1.05rem', color: '#102A43' }}>
            {room ? `แก้ไข${unitName} ${room.room_number}` : `เพิ่ม${unitName}ใหม่`}
          </div>
          <button onClick={onClose} type="button" aria-label="ปิด" style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#8FA3B8', padding: 4 }}><X size={22} /></button>
        </div>
        <div style={{ padding: '1rem 1.25rem', display: 'flex', flexDirection: 'column', gap: '0.85rem' }}>
          {fields.map(k => {
            const spec = HOUSEKEEPER_ROOM_FIELDS[k as HousekeeperRoomField];
            const label = k === 'room_number' ? `เลข${unitName}` : spec.label;
            return (
              <label key={k} style={{ display: 'block' }}>
                <span style={{ display: 'block', fontSize: '0.9rem', fontWeight: 600, marginBottom: '0.3rem', color: '#29435E' }}>
                  {label}{k === 'room_number' && !room ? ' *' : ''}
                </span>
                {k === 'building_name' && wings.length > 0 ? (
                  <select value={values[k]} onChange={e => setValues(v => ({ ...v, [k]: e.target.value }))} style={inputStyle}>
                    <option value="">ไม่ระบุตึก</option>
                    {[...new Set([...wings, values[k]].filter(Boolean))].map(w => <option key={w} value={w}>{wingLabel(w)}</option>)}
                  </select>
                ) : (
                <input
                  value={values[k]}
                  onChange={e => setValues(v => ({ ...v, [k]: e.target.value }))}
                  inputMode={spec.kind === 'text' ? 'text' : 'decimal'}
                  placeholder={spec.kind === 'money' && !room ? 'เว้นว่าง = ตามค่าเริ่มต้นของหอ' : spec.kind === 'meter' ? 'เว้นว่าง = 0' : ''}
                  style={inputStyle}
                />
                )}
              </label>
            );
          })}
          <div style={{ fontSize: '0.8rem', color: '#557089' }}>ทุกการบันทึกจะเก็บประวัติไว้ให้เจ้าของหอดูย้อนหลังได้</div>
          <div style={{ display: 'flex', gap: '0.625rem', marginTop: '0.25rem' }}>
            <button type="button" onClick={onClose} style={{ flex: 1, padding: '0.8rem', borderRadius: 10, border: '1px solid #C3D0DE', background: '#F4F7FB', color: '#3E5872', fontSize: '1rem', cursor: 'pointer' }}>
              ยกเลิก
            </button>
            <button type="button" onClick={save} disabled={saving} style={{ flex: 2, padding: '0.8rem', borderRadius: 10, border: 'none', background: '#15803D', color: '#fff', fontSize: '1rem', fontWeight: 700, cursor: 'pointer', opacity: saving ? 0.7 : 1 }}>
              {saving ? 'กำลังบันทึก...' : 'บันทึก'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

/** A housekeeper never deletes a room herself: she asks, and the owner approves or turns it down. */
function DeleteRequest({ session, room, unitName, onClose }: { session: HousekeeperSession; room: Room; unitName: string; onClose: () => void }) {
  const [reason, setReason] = useState('');
  const [sending, setSending] = useState(false);
  const send = async () => {
    setSending(true);
    try {
      await apiPost('housekeeper-rooms', {
        action: 'request_delete', owner_uid: session.owner_uid, building_id: session.building_id, room_id: room.id, reason: reason.trim(),
      });
      toast.success('ส่งคำขอให้เจ้าของหอแล้ว');
      onClose();
    } catch (err) {
      toast.error(errorText(err));
    } finally {
      setSending(false);
    }
  };
  return (
    <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.5)', display: 'flex', alignItems: 'flex-end', justifyContent: 'center', zIndex: 1000 }}>
      <div style={{ background: '#fff', borderRadius: '16px 16px 0 0', maxWidth: 480, width: '100%', boxShadow: '0 -10px 25px rgba(0,0,0,0.15)' }}>
        <div style={{ padding: '1rem 1.25rem', borderBottom: '1px solid #DCE5EF', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <div style={{ fontWeight: 800, fontSize: '1.05rem', color: '#102A43' }}>ขอลบ{unitName} {room.room_number}</div>
          <button onClick={onClose} type="button" aria-label="ปิด" style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#8FA3B8', padding: 4 }}><X size={22} /></button>
        </div>
        <div style={{ padding: '1rem 1.25rem', display: 'flex', flexDirection: 'column', gap: '0.85rem' }}>
          <div style={{ fontSize: '0.9rem', color: '#29435E' }}>
            {unitName}นี้ยังไม่ถูกลบ ระบบจะส่งคำขอไปให้เจ้าของหอ ถ้าเจ้าของอนุมัติ{unitName}จึงจะถูกลบ
          </div>
          <label style={{ display: 'block' }}>
            <span style={{ display: 'block', fontSize: '0.9rem', fontWeight: 600, marginBottom: '0.3rem', color: '#29435E' }}>เหตุผล (ถ้ามี)</span>
            <textarea
              rows={3}
              value={reason}
              onChange={e => setReason(e.target.value)}
              maxLength={300}
              placeholder={`เช่น เพิ่ม${unitName}ซ้ำ หรือ${unitName}นี้ไม่มีแล้ว`}
              style={{ ...inputStyle, resize: 'vertical' }}
            />
          </label>
          <div style={{ display: 'flex', gap: '0.625rem' }}>
            <button type="button" onClick={onClose} style={{ flex: 1, padding: '0.8rem', borderRadius: 10, border: '1px solid #C3D0DE', background: '#F4F7FB', color: '#3E5872', fontSize: '1rem', cursor: 'pointer' }}>
              ยกเลิก
            </button>
            <button type="button" onClick={send} disabled={sending} style={{ flex: 2, padding: '0.8rem', borderRadius: 10, border: 'none', background: '#B91C1C', color: '#fff', fontSize: '1rem', fontWeight: 700, cursor: 'pointer', opacity: sending ? 0.7 : 1 }}>
              {sending ? 'กำลังส่ง...' : 'ส่งคำขอลบ'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
