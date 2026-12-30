import { useState } from 'react';
import {
  Sparkles, Clock, CheckCircle2, XCircle, Trash2,
  Calendar, Phone, UserCheck, Plus, Search,
  KeyRound, ShieldCheck, Edit2
} from 'lucide-react';
import toast from 'react-hot-toast';
import { doc, getDoc } from 'firebase/firestore';
import { auth, db } from '../../firebase/config';
import { useCleaningRequests } from '../../hooks/useCleaningRequests';
import { useHousekeepers } from '../../hooks/useHousekeepers';
import RoomDeleteRequests from './RoomDeleteRequests';
import { ApiError } from '../../utils/api';
import type { CleaningRequest, CleaningServiceType, Housekeeper, Room } from '../../types';
import StaffRolePicker from '../WorkOrders/StaffRolePicker';
import { STAFF_ROLE_LABELS_TH, type StaffRole } from '../../shared/workOrders';
import { accountRole, grantsOf, HOUSEKEEPER_GRANTS, HOUSEKEEPER_GRANT_LABELS, type HousekeeperGrant } from '../../shared/housekeeperRooms';

const MAID_SAVE_ERRORS: Record<string, string> = {
  phone_in_use: 'เบอร์นี้เป็นบัญชีคนอื่นในสาขานี้ หรือเป็นของเจ้าของหอรายอื่นอยู่แล้ว (คนเดียวกันใช้เบอร์เดิมได้ในทุกสาขาของคุณ)',
  weak_passcode: 'รหัสผ่านต้องเป็นตัวเลข 6–8 หลัก',
  passcode_required: 'กรุณาตั้งรหัสผ่าน',
  invalid_input: 'กรุณาตรวจสอบชื่อและเบอร์โทร (เบอร์ 9–10 หลัก ขึ้นต้นด้วย 0)',
  forbidden: 'บัญชีนี้ไม่มีสิทธิ์จัดการแม่บ้านของอาคารนี้',
};

/** The "after" photo a housekeeper sent with the finished job (loaded on demand). */
function DonePhoto({ uid, buildingId, reqId }: { uid: string; buildingId: string; reqId: string }) {
  const [src, setSrc] = useState<string | null>(null);
  const [state, setState] = useState<'closed' | 'loading' | 'open' | 'missing'>('closed');
  const toggle = async () => {
    if (state === 'open') { setState('closed'); return; }
    if (src) { setState('open'); return; }
    setState('loading');
    try {
      const snap = await getDoc(doc(db, `users/${uid}/buildings/${buildingId}/cleaning_images`, `${reqId}__done`));
      if (snap.exists()) { setSrc(snap.data().data as string); setState('open'); } else setState('missing');
    } catch { setState('missing'); }
  };
  return (
    <div style={{ marginTop: '0.5rem' }}>
      <button type="button" className="btn btn-outline btn-sm" onClick={() => void toggle()} disabled={state === 'loading'}>
        {state === 'loading' ? 'กำลังโหลด...' : state === 'open' ? 'ซ่อนรูปหลังทำ' : state === 'missing' ? 'เปิดรูปไม่ได้' : 'ดูรูปหลังทำ'}
      </button>
      {state === 'open' && src && (
        <img src={src} alt="รูปหลังทำความสะอาด" style={{ display: 'block', marginTop: '0.5rem', width: '100%', maxHeight: 240, objectFit: 'cover', borderRadius: 8, border: '1px solid #DCE5EF' }} />
      )}
    </div>
  );
}

// ── Lazy Photo Component ───────────────────────────────────────────────────────
function CleaningPhoto({ uid, buildingId, req }: { uid: string; buildingId: string; req: CleaningRequest }) {
  const [src, setSrc] = useState<string | null>(req.image_url || req.photo_url || null);
  const [expanded, setExpanded] = useState(false);
  const [loading, setLoading] = useState(false);

  const load = async () => {
    if (src) { setExpanded(e => !e); return; }
    setLoading(true);
    try {
      const snap = await getDoc(doc(db, `users/${uid}/buildings/${buildingId}/cleaning_images`, req.id));
      if (snap.exists()) setSrc(snap.data().data as string);
    } catch { /* ignore */ } finally {
      setLoading(false);
      setExpanded(true);
    }
  };

  if (!req.has_photo && !req.image_url && !req.photo_url) return null;

  return (
    <div style={{ marginTop: '0.5rem', marginBottom: '0.5rem' }}>
      <button
        onClick={load}
        type="button"
        style={{
          display: 'inline-flex', alignItems: 'center', gap: '0.35rem',
          fontSize: '0.75rem', fontWeight: 600, color: 'var(--color-primary)',
          background: 'var(--color-primary-50, #F2F7FC)', border: '1px solid var(--color-primary-200, #CFE2F6)',
          padding: '0.25rem 0.625rem', borderRadius: '6px', cursor: 'pointer',
        }}
      >
        {loading ? 'กำลังโหลด...' : (src ? (expanded ? 'ซ่อนรูปถ่าย' : 'ดูรูปถ่าย') : 'ดูรูปประกอบ')}
      </button>
      {expanded && src && (
        <img
          src={src}
          alt="รูปงานทำความสะอาด"
          style={{ display: 'block', marginTop: '0.5rem', width: '100%', maxHeight: 240, objectFit: 'cover', borderRadius: 8, border: '1px solid #DCE5EF' }}
        />
      )}
    </div>
  );
}

// ── Constants & Helpers ────────────────────────────────────────────────────────
export const CLEANING_SERVICE_CONFIG: Record<string, { label: string; desc: string; color: string; bg: string }> = {
  general:           { label: 'ทำความสะอาดทั่วไป', desc: 'กวาด ถู ปัดฝุ่น เช็ดกระจก', color: '#0A6CC2', bg: '#E7F0FA' },
  general_cleaning:  { label: 'ทำความสะอาดทั่วไป', desc: 'กวาด ถู ปัดฝุ่น เช็ดกระจก', color: '#0A6CC2', bg: '#E7F0FA' },
  deep:              { label: 'บิ๊กคลีนนิ่ง (Big Clean)', desc: 'ทำความสะอาดละเอียดทั้งห้อง', color: '#0F4C81', bg: '#F2F7FC' },
  deep_cleaning:     { label: 'บิ๊กคลีนนิ่ง (Big Clean)', desc: 'ทำความสะอาดละเอียดทั้งห้อง', color: '#0F4C81', bg: '#F2F7FC' },
  bathroom:          { label: 'ขัดล้างห้องน้ำ', desc: 'ล้างพื้น สุขภัณฑ์ กระจก ผนังห้องน้ำ', color: '#15803D', bg: '#DCF2E4' },
  bathroom_cleaning: { label: 'ขัดล้างห้องน้ำ', desc: 'ล้างพื้น สุขภัณฑ์ กระจก ผนังห้องน้ำ', color: '#15803D', bg: '#DCF2E4' },
  balcony:           { label: 'ล้างระเบียง / ซักล้าง', desc: 'ขัดพื้นระเบียง ราวระเบียง', color: '#E8740C', bg: '#FDEBD3' },
  checkout:          { label: 'เคลียร์ห้องก่อนย้ายออก', desc: 'ทำความสะอาดเตรียมส่งมอบห้อง', color: '#E11D48', bg: '#FFE4E6' },
  move_out_cleaning: { label: 'เคลียร์ห้องก่อนย้ายออก', desc: 'ทำความสะอาดเตรียมส่งมอบห้อง', color: '#E11D48', bg: '#FFE4E6' },
  bed_linen:         { label: 'เปลี่ยนผ้าปู / ซักรีด', desc: 'เปลี่ยนชุดเครื่องนอน', color: '#0A6CC2', bg: '#F2F7FC' },
  other:             { label: 'อื่นๆ', desc: 'บริการอื่นๆ', color: '#557089', bg: '#EBF1F7' },
};

export const CLEANING_STATUS_CONFIG: Record<string, { label: string; color: string; bg: string; border: string }> = {
  open:        { label: 'รอดำเนินการ',      color: '#DC2626', bg: '#FEF2F2', border: '#FECACA' },
  pending:     { label: 'รอดำเนินการ',      color: '#DC2626', bg: '#FEF2F2', border: '#FECACA' },
  assigned:    { label: 'มอบหมายแล้ว',      color: '#0A6CC2', bg: '#F2F7FC', border: '#CFE2F6' },
  in_progress: { label: 'กำลังดำเนินการ',  color: '#E8740C', bg: '#FEF6EC', border: '#FBD9A8' },
  done:        { label: 'เสร็จสิ้น',       color: '#15803D', bg: '#EFF8F2', border: '#A7DDBB' },
  completed:   { label: 'เสร็จสิ้น',       color: '#15803D', bg: '#EFF8F2', border: '#A7DDBB' },
  cancelled:   { label: 'ยกเลิก',          color: '#557089', bg: '#F4F7FB', border: '#DCE5EF' },
};

function fmtRelative(iso?: string): string {
  if (!iso) return '—';
  const diff = Date.now() - new Date(iso).getTime();
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return 'เมื่อกี้';
  if (mins < 60) return `${mins} นาทีที่แล้ว`;
  const h = Math.floor(mins / 60);
  if (h < 24) return `${h} ชม. ที่แล้ว`;
  const d = Math.floor(h / 24);
  if (d < 7) return `${d} วันที่แล้ว`;
  return new Date(iso).toLocaleDateString('th-TH', { day: 'numeric', month: 'short' });
}

interface Props {
  uid: string;
  buildingId: string;
  /** Shown as a tab of ระบบจัดการ: no page title */
  embedded?: boolean;
  /** Rooms of the building, to pick from when adding a job (typed by hand when there are none). */
  rooms?: Room[];
  unitName?: string;
}

export default function CleaningPage({ uid, buildingId, embedded = false, rooms = [], unitName = 'ห้อง' }: Props) {
  const sortedRooms = [...rooms].sort((a, b) => a.room_number.localeCompare(b.room_number, 'th', { numeric: true }));
  const {
    requests,
    loading: requestsLoading,
    addRequest,
    assignMaid,
    completeRequest,
    updateStatus,
    deleteRequest,
  } = useCleaningRequests(uid, buildingId);

  const {
    housekeepers,
    loading: maidsLoading,
    addHousekeeper,
    updateHousekeeper,
    deleteHousekeeper,
    setHousekeeperPermissions,
    setHousekeeperRole,
  } = useHousekeepers(uid, buildingId);
  // only the owner decides what a housekeeper may do with rooms (the server checks this too)
  const isOwnerViewing = auth.currentUser?.uid === uid;
  const [grantSaving, setGrantSaving] = useState<string | null>(null);
  const toggleGrant = async (m: Housekeeper, grant: HousekeeperGrant) => {
    const now = grantsOf(m);
    const next = now.includes(grant) ? now.filter(g => g !== grant) : [...now, grant];
    setGrantSaving(`${m.id}:${grant}`);
    try {
      await setHousekeeperPermissions(m.id, next);
      toast.success(next.includes(grant) ? `เปิดสิทธิ์ "${HOUSEKEEPER_GRANT_LABELS[grant]}" ให้ ${m.name} แล้ว` : `ปิดสิทธิ์ "${HOUSEKEEPER_GRANT_LABELS[grant]}" ของ ${m.name} แล้ว`);
    } catch (err) {
      toast.error(err instanceof ApiError && err.code === 'owner_only' ? 'เฉพาะเจ้าของหอเท่านั้นที่เปลี่ยนสิทธิ์นี้ได้' : 'บันทึกสิทธิ์ไม่สำเร็จ กรุณาลองใหม่');
    } finally {
      setGrantSaving(null);
    }
  };

  const [roleSaving, setRoleSaving] = useState<string | null>(null);
  const changeRole = async (m: Housekeeper, role: StaffRole) => {
    setRoleSaving(m.id);
    try {
      await setHousekeeperRole(m.id, role);
      toast.success(`เปลี่ยน ${m.name} เป็น${STAFF_ROLE_LABELS_TH[role]}แล้ว`);
    } catch (err) {
      toast.error((err instanceof ApiError && MAID_SAVE_ERRORS[err.code]) || 'เปลี่ยนตำแหน่งไม่สำเร็จ กรุณาลองใหม่');
    } finally {
      setRoleSaving(null);
    }
  };

  const [activeTab, setActiveTab] = useState<'requests' | 'housekeepers'>('requests');
  const [filterStatus, setFilterStatus] = useState<string>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [savingId, setSavingId] = useState<string | null>(null);

  // Modals state
  const [showAddReqModal, setShowAddReqModal] = useState(false);
  const [showMaidModal, setShowMaidModal] = useState(false);
  const [editingMaid, setEditingMaid] = useState<Housekeeper | null>(null);
  const [assigningReq, setAssigningReq] = useState<CleaningRequest | null>(null);
  const [selectedMaidId, setSelectedMaidId] = useState('');
  const [completingReq, setCompletingReq] = useState<CleaningRequest | null>(null);
  const [completeNote, setCompleteNote] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  // Manual Add Request Form
  const [reqRoom, setReqRoom] = useState('');
  const [reqServiceType, setReqServiceType] = useState<CleaningServiceType>('general');
  const [reqDate, setReqDate] = useState('');
  const [reqTimeSlot, setReqTimeSlot] = useState('เช้า (09:00 - 12:00)');
  const [reqDesc, setReqDesc] = useState('');
  const [reqMaidId, setReqMaidId] = useState('');

  // Maid Form
  const [maidName, setMaidName] = useState('');
  const [maidPhone, setMaidPhone] = useState('');
  const [maidPasscode, setMaidPasscode] = useState('');
  const [maidIsActive, setMaidIsActive] = useState(true);
  const [maidRole, setMaidRole] = useState<StaffRole>('housekeeping');

  // Filter requests
  const filteredRequests = requests.filter(r => {
    if (filterStatus !== 'all') {
      if (filterStatus === 'pending' && r.status !== 'pending' && r.status !== 'open') return false;
      if (filterStatus === 'completed' && r.status !== 'completed' && r.status !== 'done') return false;
      if (filterStatus !== 'pending' && filterStatus !== 'completed' && r.status !== filterStatus) return false;
    }
    if (searchQuery.trim()) {
      const q = searchQuery.toLowerCase();
      const matchRoom = r.room_number?.toLowerCase().includes(q);
      const matchDesc = r.description?.toLowerCase().includes(q);
      const matchMaid = r.assigned_maid_name?.toLowerCase().includes(q);
      const matchTenant = r.tenant_name?.toLowerCase().includes(q);
      return matchRoom || matchDesc || matchMaid || matchTenant;
    }
    return true;
  });

  const counts = {
    all: requests.length,
    pending: requests.filter(r => r.status === 'pending' || r.status === 'open').length,
    in_progress: requests.filter(r => r.status === 'in_progress' || r.status === 'assigned').length,
    completed: requests.filter(r => r.status === 'completed' || r.status === 'done').length,
    cancelled: requests.filter(r => r.status === 'cancelled').length,
  };

  // Handlers
  const handleCreateRequest = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!reqRoom.trim()) return;
    setSavingId('create_req');
    try {
      const assignedMaid = housekeepers.find(m => m.id === reqMaidId);
      const pickedRoom = rooms.find(r => r.room_number === reqRoom.trim());
      await addRequest({
        ...(pickedRoom ? { room_id: pickedRoom.id } : {}),
        room_number: reqRoom.trim(),
        service_type: reqServiceType,
        preferred_date: reqDate || undefined,
        preferred_time_slot: reqTimeSlot,
        description: reqDesc.trim(),
        assigned_maid_id: assignedMaid?.id,
        assigned_maid_name: assignedMaid?.name,
        assigned_maid_phone: assignedMaid?.phone,
      });
      setShowAddReqModal(false);
      setReqRoom('');
      setReqDesc('');
      setReqDate('');
      setReqMaidId('');
    } finally {
      setSavingId(null);
    }
  };

  const handleOpenAssign = (req: CleaningRequest) => {
    setAssigningReq(req);
    setSelectedMaidId(req.assigned_maid_id || '');
  };

  const handleConfirmAssign = async () => {
    if (!assigningReq) return;
    setSavingId(assigningReq.id);
    try {
      const maid = housekeepers.find(m => m.id === selectedMaidId);
      if (maid) {
        await assignMaid(assigningReq.id, maid.id, maid.name, maid.phone);
      } else {
        await updateStatus(assigningReq.id, assigningReq.status);
      }
      setAssigningReq(null);
    } finally {
      setSavingId(null);
    }
  };

  const handleConfirmComplete = async () => {
    if (!completingReq) return;
    setSavingId(completingReq.id);
    try {
      await completeRequest(completingReq.id, completeNote);
      setCompletingReq(null);
      setCompleteNote('');
    } finally {
      setSavingId(null);
    }
  };

  const handleSaveMaid = async (e: React.FormEvent) => {
    e.preventDefault();
    // A new account (or one whose old plain-text passcode was removed) needs a passcode; otherwise blank keeps it.
    const passcodeRequired = !editingMaid || !!editingMaid.needs_passcode;
    if (!maidName.trim() || !maidPhone.trim() || (passcodeRequired && !maidPasscode.trim())) return;
    if (maidPasscode.trim() && !/^\d{6,8}$/.test(maidPasscode.trim())) {
      toast.error('รหัสผ่านต้องเป็นตัวเลข 6–8 หลัก');
      return;
    }
    setSavingId('maid_save');
    try {
      if (editingMaid) {
        await updateHousekeeper(editingMaid.id, {
          name: maidName.trim(),
          phone: maidPhone.trim(),
          passcode: maidPasscode.trim(),
          is_active: maidIsActive,
          role: maidRole,
        });
      } else {
        await addHousekeeper({
          name: maidName.trim(),
          phone: maidPhone.trim(),
          passcode: maidPasscode.trim(),
          is_active: maidIsActive,
          role: maidRole,
        });
      }
      setShowMaidModal(false);
      setEditingMaid(null);
      setMaidName('');
      setMaidPhone('');
      setMaidPasscode('');
      setMaidIsActive(true);
    } catch (err) {
      const code = err instanceof ApiError ? err.code : '';
      toast.error(MAID_SAVE_ERRORS[code] ?? 'บันทึกไม่สำเร็จ กรุณาลองใหม่');
    } finally {
      setSavingId(null);
    }
  };

  const openEditMaid = (m: Housekeeper) => {
    setEditingMaid(m);
    setMaidName(m.name);
    setMaidPhone(m.phone);
    setMaidPasscode(''); // passcodes are never readable; blank keeps the current one
    setMaidIsActive(m.is_active !== false);
    setMaidRole(accountRole(m));
    setShowMaidModal(true);
  };

  return (
    <div>
      {/* ── Top Header ────────────────────────────────────────────── */}
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: '1rem', marginBottom: '1.25rem' }}>
        <div>
          {embedded ? (
            <p style={{ margin: 0, fontSize: '0.85rem', color: 'var(--color-gray-500)' }}>คำขอทำความสะอาด มอบหมายงาน และบัญชีแม่บ้าน</p>
          ) : (
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.625rem' }}>
            <div style={{ width: 40, height: 40, borderRadius: 10, background: 'linear-gradient(135deg, #0A6CC2, #08589F)', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#fff', boxShadow: '0 4px 12px rgba(10, 108, 194, 0.25)' }}>
              <Sparkles size={22} />
            </div>
            <div>
              <h1 style={{ fontSize: '1.35rem', fontWeight: 700, margin: 0, color: 'var(--color-text)' }}>งานแม่บ้าน & ทำความสะอาด</h1>
              <p style={{ margin: 0, fontSize: '0.85rem', color: 'var(--color-gray-500)' }}>ระบบจัดการคำขอทำความสะอาด มอบหมายงาน และบัญชีแม่บ้านประจำหอพัก</p>
            </div>
          </div>
          )}
        </div>

        <div style={{ display: 'flex', gap: '0.625rem', alignItems: 'center' }}>
          {activeTab === 'requests' ? (
            <button
              onClick={() => setShowAddReqModal(true)}
              type="button"
              className="btn btn-primary"
              style={{ display: 'inline-flex', alignItems: 'center', gap: '0.4rem', fontSize: '0.875rem' }}
            >
              <Plus size={16} />
              สร้างงานทำความสะอาด
            </button>
          ) : (
            <button
              onClick={() => {
                setEditingMaid(null);
                setMaidName('');
                setMaidPhone('');
                setMaidPasscode('');
                setMaidIsActive(true);
                setMaidRole('housekeeping');
                setShowMaidModal(true);
              }}
              type="button"
              className="btn btn-primary"
              style={{ display: 'inline-flex', alignItems: 'center', gap: '0.4rem', fontSize: '0.875rem' }}
            >
              <Plus size={16} />
              + เพิ่มทีมงาน
            </button>
          )}
        </div>
      </div>

      {/* ── Housekeepers' requests to delete a room (the owner approves) ── */}
      {uid && buildingId && <RoomDeleteRequests uid={uid} buildingId={buildingId} rooms={rooms} unitName={unitName} />}

      {/* ── Main Tab Navigation ──────────────────────────────────── */}
      <div style={{ display: 'flex', gap: '0.5rem', borderBottom: '2px solid var(--color-gray-200)', marginBottom: '1.25rem' }}>
        <button
          onClick={() => setActiveTab('requests')}
          style={{
            padding: '0.75rem 1.25rem',
            background: 'none',
            border: 'none',
            borderBottom: activeTab === 'requests' ? '2px solid var(--color-primary)' : '2px solid transparent',
            marginBottom: '-2px',
            fontWeight: 600,
            fontSize: '0.925rem',
            color: activeTab === 'requests' ? 'var(--color-primary)' : 'var(--color-gray-500)',
            cursor: 'pointer',
            display: 'flex',
            alignItems: 'center',
            gap: '0.5rem',
          }}
        >
          <Sparkles size={16} />
          คิวงานทำความสะอาด
          {counts.pending > 0 && (
            <span style={{ background: '#DC2626', color: '#fff', fontSize: '0.725rem', padding: '0.1rem 0.45rem', borderRadius: 999, fontWeight: 700 }}>
              {counts.pending}
            </span>
          )}
        </button>

        <button
          onClick={() => setActiveTab('housekeepers')}
          style={{
            padding: '0.75rem 1.25rem',
            background: 'none',
            border: 'none',
            borderBottom: activeTab === 'housekeepers' ? '2px solid var(--color-primary)' : '2px solid transparent',
            marginBottom: '-2px',
            fontWeight: 600,
            fontSize: '0.925rem',
            color: activeTab === 'housekeepers' ? 'var(--color-primary)' : 'var(--color-gray-500)',
            cursor: 'pointer',
            display: 'flex',
            alignItems: 'center',
            gap: '0.5rem',
          }}
        >
          <UserCheck size={16} />
          ช่างและแม่บ้าน ({housekeepers.length})
        </button>
      </div>

      {/* ─────────────────────────────────────────────────────────────
          TAB 1: REQUESTS QUEUE
      ───────────────────────────────────────────────────────────── */}
      {activeTab === 'requests' && (
        <div>
          {/* Filters & Search */}
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.75rem', alignItems: 'center', justifyContent: 'space-between', marginBottom: '1rem' }}>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.4rem' }}>
              {[
                { id: 'all', label: 'ทั้งหมด', count: counts.all },
                { id: 'pending', label: 'รอดำเนินการ', count: counts.pending },
                { id: 'in_progress', label: 'กำลังดำเนินการ', count: counts.in_progress },
                { id: 'completed', label: 'เสร็จสิ้น', count: counts.completed },
                { id: 'cancelled', label: 'ยกเลิก', count: counts.cancelled },
              ].map(st => {
                const isSel = filterStatus === st.id;
                return (
                  <button
                    key={st.id}
                    onClick={() => setFilterStatus(st.id)}
                    style={{
                      padding: '0.35rem 0.75rem',
                      borderRadius: 20,
                      fontSize: '0.8rem',
                      fontWeight: 600,
                      cursor: 'pointer',
                      border: isSel ? '1px solid var(--color-primary)' : '1px solid var(--color-gray-300)',
                      background: isSel ? 'var(--color-primary)' : '#fff',
                      color: isSel ? '#fff' : 'var(--color-gray-700)',
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '0.35rem',
                    }}
                  >
                    <span>{st.label}</span>
                    <span style={{ fontSize: '0.725rem', opacity: isSel ? 0.9 : 0.6 }}>({st.count})</span>
                  </button>
                );
              })}
            </div>

            <div style={{ position: 'relative', minWidth: 220 }}>
              <Search size={15} style={{ position: 'absolute', left: 10, top: '50%', transform: 'translateY(-50%)', color: 'var(--color-gray-400)' }} />
              <input
                type="text"
                placeholder="ค้นหาห้อง, รายละเอียด, แม่บ้าน..."
                value={searchQuery}
                onChange={e => setSearchQuery(e.target.value)}
                style={{
                  width: '100%',
                  padding: '0.4rem 0.75rem 0.4rem 2rem',
                  fontSize: '0.825rem',
                  borderRadius: 8,
                  border: '1px solid var(--color-gray-300)',
                }}
              />
            </div>
          </div>

          {/* Cards List */}
          {requestsLoading ? (
            <div style={{ textAlign: 'center', padding: '3rem', color: 'var(--color-gray-500)' }}>
              กำลังโหลดข้อมูล...
            </div>
          ) : filteredRequests.length === 0 ? (
            <div style={{ textAlign: 'center', padding: '3.5rem 1rem', background: '#fff', borderRadius: 12, border: '1px dashed var(--color-gray-300)' }}>
              <Sparkles size={36} style={{ color: 'var(--color-gray-400)', marginBottom: '0.75rem' }} />
              <div style={{ fontWeight: 600, color: 'var(--color-gray-700)' }}>ยังไม่มีรายการงานทำความสะอาด</div>
              <div style={{ fontSize: '0.825rem', color: 'var(--color-gray-500)', marginTop: '0.25rem' }}>
                เมื่อผู้เช่าส่งคำขอผ่านพอร์ทัล หรือเจ้าของหอกดเพิ่มงาน รายการจะแสดงที่นี่
              </div>
            </div>
          ) : (
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(340px, 1fr))', gap: '1rem' }}>
              {filteredRequests.map(req => {
                const sType = CLEANING_SERVICE_CONFIG[req.service_type] || CLEANING_SERVICE_CONFIG.general;
                const statusCfg = CLEANING_STATUS_CONFIG[req.status] || CLEANING_STATUS_CONFIG.pending;
                const isSaving = savingId === req.id;

                return (
                  <div
                    key={req.id}
                    style={{
                      background: '#fff',
                      borderRadius: 12,
                      border: '1px solid var(--color-gray-200)',
                      padding: '1rem',
                      boxShadow: '0 1px 3px rgba(0,0,0,0.05)',
                      display: 'flex',
                      flexDirection: 'column',
                      justifyContent: 'space-between',
                      position: 'relative',
                    }}
                  >
                    <div>
                      {/* Card Header: Room & Status */}
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '0.625rem' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                          <span style={{ fontSize: '1.05rem', fontWeight: 800, color: 'var(--color-primary)' }}>
                            ห้อง {req.room_number}
                          </span>
                          {req.tenant_name && (
                            <span style={{ fontSize: '0.8rem', color: 'var(--color-gray-500)' }}>
                              ({req.tenant_name})
                            </span>
                          )}
                        </div>

                        <span
                          style={{
                            fontSize: '0.75rem',
                            fontWeight: 700,
                            padding: '0.2rem 0.6rem',
                            borderRadius: 20,
                            color: statusCfg.color,
                            background: statusCfg.bg,
                            border: `1px solid ${statusCfg.border}`,
                          }}
                        >
                          {statusCfg.label}
                        </span>
                      </div>

                      {/* Service Type Badge */}
                      <div style={{ marginBottom: '0.625rem' }}>
                        <span
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '0.3rem',
                            fontSize: '0.75rem',
                            fontWeight: 700,
                            padding: '0.25rem 0.6rem',
                            borderRadius: 6,
                            color: sType.color,
                            background: sType.bg,
                          }}
                        >
                          <Sparkles size={12} />
                          {sType.label}
                        </span>
                      </div>

                      {/* Details & Dates */}
                      <div style={{ fontSize: '0.825rem', color: 'var(--color-gray-600)', marginBottom: '0.625rem', lineHeight: 1.4 }}>
                        {req.description ? req.description : <span style={{ color: 'var(--color-gray-400)' }}>ไม่มีบันทึกเพิ่มเติม</span>}
                      </div>

                      {/* Preferred Time / Slot */}
                      {(req.preferred_date || req.preferred_time_slot) && (
                        <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', fontSize: '0.75rem', color: 'var(--color-gray-500)', marginBottom: '0.5rem' }}>
                          <Calendar size={13} />
                          <span>
                            {req.preferred_date ? new Date(req.preferred_date).toLocaleDateString('th-TH', { day: 'numeric', month: 'short' }) : 'ไม่ระบุวัน'}{' '}
                            {req.preferred_time_slot ? `(${req.preferred_time_slot})` : ''}
                          </span>
                        </div>
                      )}

                      {/* Photo if present */}
                      <CleaningPhoto uid={uid} buildingId={buildingId} req={req} />

                      {/* Assigned Maid */}
                      <div style={{ marginTop: '0.5rem', padding: '0.5rem 0.625rem', borderRadius: 8, background: '#F4F7FB', border: '1px solid #DCE5EF', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.5rem' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', fontSize: '0.8rem' }}>
                          <UserCheck size={15} style={{ color: req.assigned_maid_name ? '#0A6CC2' : 'var(--color-gray-400)' }} />
                          {req.assigned_maid_name ? (
                            <div>
                              <span style={{ fontWeight: 600, color: '#102A43' }}>{req.assigned_maid_name}</span>
                              {req.assigned_maid_phone && (
                                <span style={{ fontSize: '0.75rem', color: 'var(--color-gray-500)', marginLeft: '0.4rem' }}>
                                  ({req.assigned_maid_phone})
                                </span>
                              )}
                            </div>
                          ) : (
                            <span style={{ color: 'var(--color-gray-400)' }}>ยังไม่ได้มอบหมาย</span>
                          )}
                        </div>

                        <button
                          onClick={() => handleOpenAssign(req)}
                          type="button"
                          style={{
                            border: 'none',
                            background: 'none',
                            color: 'var(--color-primary)',
                            fontSize: '0.75rem',
                            fontWeight: 600,
                            cursor: 'pointer',
                            textDecoration: 'underline',
                          }}
                        >
                          {req.assigned_maid_name ? 'เปลี่ยน' : 'มอบหมาย'}
                        </button>
                      </div>

                      {/* Completed note if any */}
                      {(req.completed_note || req.completion_notes) && (
                        <div style={{ marginTop: '0.5rem', fontSize: '0.75rem', color: '#15803D', background: '#EFF8F2', padding: '0.4rem 0.6rem', borderRadius: 6 }}>
                          <strong>บันทึกปิดงาน:</strong> {req.completed_note || req.completion_notes}
                        </div>
                      )}
                      {req.completion_has_photo && <DonePhoto uid={uid} buildingId={buildingId} reqId={req.id} />}
                    </div>

                    {/* Card Footer: Timestamps & Action Buttons */}
                    <div style={{ marginTop: '1rem', paddingTop: '0.75rem', borderTop: '1px solid var(--color-gray-100)' }}>
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '0.625rem', fontSize: '0.725rem', color: 'var(--color-gray-400)' }}>
                        <span>แจ้งเมื่อ {fmtRelative(req.created_at)}</span>
                        {req.completed_at && <span>เสร็จเมื่อ {fmtRelative(req.completed_at)}</span>}
                      </div>

                      <div style={{ display: 'flex', gap: '0.4rem', justifyContent: 'flex-end', alignItems: 'center' }}>
                        {(req.status === 'pending' || req.status === 'open') && (
                          <button
                            onClick={() => updateStatus(req.id, 'in_progress')}
                            disabled={isSaving}
                            type="button"
                            style={{
                              display: 'inline-flex', alignItems: 'center', gap: '0.3rem',
                              padding: '0.3rem 0.65rem', borderRadius: 6, fontSize: '0.75rem', fontWeight: 600,
                              background: '#FDEBD3', color: '#C2410C', border: '1px solid #FBD9A8', cursor: 'pointer',
                            }}
                          >
                            <Clock size={13} />
                            เริ่มดำเนินการ
                          </button>
                        )}

                        {req.status !== 'completed' && req.status !== 'done' && req.status !== 'cancelled' && (
                          <button
                            onClick={() => {
                              setCompletingReq(req);
                              setCompleteNote('');
                            }}
                            disabled={isSaving}
                            type="button"
                            style={{
                              display: 'inline-flex', alignItems: 'center', gap: '0.3rem',
                              padding: '0.3rem 0.65rem', borderRadius: 6, fontSize: '0.75rem', fontWeight: 600,
                              background: '#DCF2E4', color: '#15803D', border: '1px solid #A7DDBB', cursor: 'pointer',
                            }}
                          >
                            <CheckCircle2 size={13} />
                            ปิดงานเสร็จสิ้น
                          </button>
                        )}

                        {req.status !== 'cancelled' && req.status !== 'completed' && req.status !== 'done' && (
                          <button
                            onClick={() => updateStatus(req.id, 'cancelled')}
                            disabled={isSaving}
                            type="button"
                            title="ยกเลิกคำขอ"
                            style={{
                              padding: '0.3rem 0.5rem', borderRadius: 6, fontSize: '0.75rem',
                              background: '#EBF1F7', color: '#557089', border: '1px solid #DCE5EF', cursor: 'pointer',
                            }}
                          >
                            <XCircle size={13} />
                          </button>
                        )}

                        {confirmDeleteId === req.id ? (
                          <div style={{ display: 'inline-flex', alignItems: 'center', gap: '0.25rem' }}>
                            <button
                              onClick={() => deleteRequest(req.id)}
                              type="button"
                              style={{ padding: '0.25rem 0.5rem', background: '#DC2626', color: '#fff', border: 'none', borderRadius: 4, fontSize: '0.725rem', cursor: 'pointer' }}
                            >
                              ยืนยันลบ
                            </button>
                            <button
                              onClick={() => setConfirmDeleteId(null)}
                              type="button"
                              style={{ padding: '0.25rem 0.4rem', background: '#DCE5EF', color: '#3E5872', border: 'none', borderRadius: 4, fontSize: '0.725rem', cursor: 'pointer' }}
                            >
                              ยกเลิก
                            </button>
                          </div>
                        ) : (
                          <button
                            onClick={() => setConfirmDeleteId(req.id)}
                            type="button"
                            title="ลบรายการนี้"
                            style={{
                              padding: '0.3rem 0.5rem', borderRadius: 6, fontSize: '0.75rem',
                              background: 'none', color: '#EF4444', border: 'none', cursor: 'pointer',
                            }}
                          >
                            <Trash2 size={14} />
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* ─────────────────────────────────────────────────────────────
          TAB 2: HOUSEKEEPERS DIRECTORY
      ───────────────────────────────────────────────────────────── */}
      {activeTab === 'housekeepers' && (
        <div>
          <div style={{ background: '#F2F7FC', border: '1px solid #CFE2F6', borderRadius: 10, padding: '0.875rem 1rem', marginBottom: '1.25rem', display: 'flex', alignItems: 'flex-start', gap: '0.75rem' }}>
            <KeyRound size={20} style={{ color: '#0A6CC2', flexShrink: 0, marginTop: 2 }} />
            <div style={{ fontSize: '0.85rem', color: '#08589F', lineHeight: 1.4 }}>
              <strong>บัญชีเข้าใช้งานของช่างและแม่บ้าน</strong>
              <div style={{ marginTop: '0.25rem', color: '#102A43' }}>
                ตั้งเบอร์โทรและรหัสผ่านให้แต่ละคน แล้วให้เขาเข้าสู่ระบบที่หน้าแรก จะเห็นเฉพาะ <strong>งานของตัวเอง</strong> และ <strong>จดมิเตอร์</strong> คนที่ใช้เมนู LINE ของทีมงานไม่ต้องมีรหัสผ่าน บัญชีจะขึ้นที่นี่เองเมื่อเขากดจดมิเตอร์ครั้งแรก ถ้าอยากให้คนไหนเพิ่มหรือแก้ไข{unitName}เองได้ ให้เปิดสวิตช์ในการ์ดของคนนั้น ทุกการแก้จะบันทึกไว้ในประวัติการใช้งาน
              </div>
            </div>
          </div>

          {maidsLoading ? (
            <div style={{ textAlign: 'center', padding: '3rem', color: 'var(--color-gray-500)' }}>
              กำลังโหลดรายชื่อทีมงาน...
            </div>
          ) : housekeepers.length === 0 ? (
            <div style={{ textAlign: 'center', padding: '3.5rem 1rem', background: '#fff', borderRadius: 12, border: '1px dashed var(--color-gray-300)' }}>
              <UserCheck size={36} style={{ color: 'var(--color-gray-400)', marginBottom: '0.75rem' }} />
              <div style={{ fontWeight: 600, color: 'var(--color-gray-700)' }}>ยังไม่มีรายชื่อทีมงานในระบบ</div>
              <div style={{ fontSize: '0.825rem', color: 'var(--color-gray-500)', marginTop: '0.25rem' }}>
                กดปุ่ม "+ เพิ่มทีมงาน" เพื่อกำหนดเบอร์โทรและรหัสผ่านสำหรับเข้าใช้งาน
              </div>
            </div>
          ) : (
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(320px, 1fr))', gap: '1rem' }}>
              {housekeepers.map(m => {
                return (
                  <div
                    key={m.id}
                    style={{
                      background: '#fff',
                      borderRadius: 12,
                      border: '1px solid var(--color-gray-200)',
                      padding: '1.25rem',
                      boxShadow: '0 1px 3px rgba(0,0,0,0.05)',
                      display: 'flex',
                      flexDirection: 'column',
                      justifyContent: 'space-between',
                    }}
                  >
                    <div>
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '0.75rem' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                          <div style={{ width: 36, height: 36, borderRadius: '50%', background: '#F2F7FC', border: '1px solid #CFE2F6', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#0A6CC2', fontWeight: 700 }}>
                            {m.name.slice(0, 1)}
                          </div>
                          <div>
                            <div style={{ fontWeight: 700, fontSize: '0.95rem', color: '#102A43' }}>{m.name}</div>
                            <div style={{ fontSize: '0.75rem', color: 'var(--color-gray-500)', display: 'flex', alignItems: 'center', gap: '0.3rem' }}>
                              <Phone size={11} /> {m.phone || 'ไม่มีเบอร์โทร'}
                            </div>
                          </div>
                        </div>

                        <span
                          style={{
                            fontSize: '0.725rem',
                            fontWeight: 700,
                            padding: '0.15rem 0.55rem',
                            borderRadius: 12,
                            background: m.is_active !== false ? '#DCF2E4' : '#EBF1F7',
                            color: m.is_active !== false ? '#15803D' : '#557089',
                            border: `1px solid ${m.is_active !== false ? '#A7DDBB' : '#DCE5EF'}`,
                          }}
                        >
                          {m.is_active !== false ? 'พร้อมทำงาน' : 'พักงาน'}
                        </span>
                      </div>

                      <div style={{ marginBottom: '0.75rem' }}>
                        <StaffRolePicker value={accountRole(m)} disabled={roleSaving === m.id} label={`ตำแหน่งของ ${m.name}`} onChange={r => void changeRole(m, r)} />
                      </div>

                      {/* Login Credential Box */}
                      <div style={{ background: '#F4F7FB', border: '1px solid #DCE5EF', borderRadius: 8, padding: '0.625rem 0.75rem', marginBottom: '0.75rem' }}>
                        <div style={{ fontSize: '0.75rem', color: 'var(--color-gray-500)', marginBottom: '0.35rem', display: 'flex', alignItems: 'center', gap: '0.3rem' }}>
                          <ShieldCheck size={13} style={{ color: '#0A6CC2' }} /> ข้อมูลสำหรับเข้าสู่ระบบ:
                        </div>
                        <div style={{ fontSize: '0.8rem', display: 'flex', justifyContent: 'space-between', alignItems: 'center', color: '#29435E' }}>
                          <span>เบอร์โทร: <strong>{m.phone || '-'}</strong></span>
                          {m.needs_passcode && m.via_line ? (
                            <span>เข้าผ่าน LINE <strong>ไม่ต้องใช้รหัส</strong></span>
                          ) : m.needs_passcode ? (
                            <span style={{ color: '#C2410C', fontWeight: 700 }}>ต้องตั้งรหัสใหม่ (กด "แก้ไข")</span>
                          ) : (
                            <span>รหัส: <strong>ตั้งไว้แล้ว</strong></span>
                          )}
                        </div>
                      </div>

                      {/* Room rights: off until the owner switches them on, one housekeeper at a time */}
                      <div style={{ border: '1px solid #DCE5EF', borderRadius: 8, padding: '0.625rem 0.75rem', marginBottom: '0.75rem' }}>
                        <div style={{ fontSize: '0.75rem', color: 'var(--color-gray-500)', marginBottom: '0.4rem' }}>
                          สิทธิ์ที่เจ้าของหอเปิดให้{isOwnerViewing ? '' : ' (เฉพาะเจ้าของหอเปลี่ยนได้)'}
                        </div>
                        {HOUSEKEEPER_GRANTS.map(g => {
                          const on = grantsOf(m).includes(g);
                          const busy = grantSaving === `${m.id}:${g}`;
                          return (
                            <label key={g} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.5rem', padding: '0.3rem 0', fontSize: '0.85rem', color: '#29435E', cursor: isOwnerViewing ? 'pointer' : 'default' }}>
                              <span>{g === 'room.create' ? `เพิ่ม${unitName}ได้` : g === 'room.edit' ? `แก้ไขข้อมูล${unitName}ได้` : HOUSEKEEPER_GRANT_LABELS[g]}</span>
                              <input
                                type="checkbox"
                                role="switch"
                                checked={on}
                                disabled={!isOwnerViewing || busy}
                                onChange={() => { void toggleGrant(m, g); }}
                                style={{ width: 20, height: 20, accentColor: '#15803D' }}
                              />
                            </label>
                          );
                        })}
                      </div>
                    </div>

                    <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.5rem', paddingTop: '0.75rem', borderTop: '1px solid var(--color-gray-100)' }}>
                      <button
                        onClick={() => openEditMaid(m)}
                        type="button"
                        className="btn btn-secondary"
                        style={{ padding: '0.3rem 0.65rem', fontSize: '0.75rem', display: 'inline-flex', alignItems: 'center', gap: '0.3rem' }}
                      >
                        <Edit2 size={13} />
                        แก้ไข
                      </button>

                      <button
                        onClick={() => {
                          if (window.confirm(`ต้องการลบ${STAFF_ROLE_LABELS_TH[accountRole(m)]} "${m.name}" ออกจากระบบหรือไม่?`)) {
                            deleteHousekeeper(m.id).catch(() => toast.error('ลบไม่สำเร็จ กรุณาลองใหม่'));
                          }
                        }}
                        type="button"
                        style={{
                          background: 'none', border: '1px solid #FEE2E2', borderRadius: 6,
                          color: '#EF4444', padding: '0.3rem 0.6rem', fontSize: '0.75rem', cursor: 'pointer',
                          display: 'inline-flex', alignItems: 'center', gap: '0.3rem',
                        }}
                      >
                        <Trash2 size={13} />
                        ลบ
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* ─────────────────────────────────────────────────────────────
          MODAL: ADD CLEANING REQUEST (LANDLORD)
      ───────────────────────────────────────────────────────────── */}
      {showAddReqModal && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.5)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000, padding: '1rem' }}>
          <div style={{ background: '#fff', borderRadius: 14, maxWidth: 480, width: '100%', overflow: 'hidden', boxShadow: '0 20px 25px -5px rgba(0,0,0,0.1)' }}>
            <div style={{ padding: '1.25rem 1.5rem', borderBottom: '1px solid var(--color-gray-200)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <div style={{ fontWeight: 700, fontSize: '1.1rem', color: 'var(--color-text)', display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                <Sparkles size={18} style={{ color: 'var(--color-primary)' }} />
                สร้างงานทำความสะอาดใหม่
              </div>
              <button onClick={() => setShowAddReqModal(false)} type="button" style={{ background: 'none', border: 'none', fontSize: '1.25rem', cursor: 'pointer', color: 'var(--color-gray-400)' }}>✕</button>
            </div>

            <form onSubmit={handleCreateRequest} style={{ padding: '1.25rem 1.5rem', display: 'flex', flexDirection: 'column', gap: '1rem' }}>
              <div>
                <label style={{ display: 'block', fontSize: '0.825rem', fontWeight: 600, marginBottom: '0.35rem' }}>{unitName} *</label>
                {sortedRooms.length > 0 ? (
                  <select
                    required
                    value={reqRoom}
                    onChange={e => setReqRoom(e.target.value)}
                    style={{ width: '100%', padding: '0.5rem 0.75rem', borderRadius: 8, border: '1px solid var(--color-gray-300)', fontSize: '0.9rem' }}
                  >
                    <option value="">— เลือก{unitName} —</option>
                    {sortedRooms.map(r => <option key={r.id} value={r.room_number}>{r.room_number}</option>)}
                  </select>
                ) : (
                <input
                  type="text"
                  required
                  placeholder="เช่น 101, A203"
                  value={reqRoom}
                  onChange={e => setReqRoom(e.target.value)}
                  style={{ width: '100%', padding: '0.5rem 0.75rem', borderRadius: 8, border: '1px solid var(--color-gray-300)', fontSize: '0.9rem' }}
                />
                )}
              </div>

              <div>
                <label style={{ display: 'block', fontSize: '0.825rem', fontWeight: 600, marginBottom: '0.35rem' }}>ประเภทบริการทำความสะอาด</label>
                <select
                  value={reqServiceType}
                  onChange={e => setReqServiceType(e.target.value as CleaningServiceType)}
                  style={{ width: '100%', padding: '0.5rem 0.75rem', borderRadius: 8, border: '1px solid var(--color-gray-300)', fontSize: '0.9rem' }}
                >
                  {Object.entries(CLEANING_SERVICE_CONFIG).filter(([k]) => ['general', 'deep', 'bathroom', 'balcony', 'checkout'].includes(k)).map(([key, val]) => (
                    <option key={key} value={key}>{val.label} - {val.desc}</option>
                  ))}
                </select>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.75rem' }}>
                <div>
                  <label style={{ display: 'block', fontSize: '0.825rem', fontWeight: 600, marginBottom: '0.35rem' }}>วันที่ต้องการ</label>
                  <input
                    type="date"
                    value={reqDate}
                    onChange={e => setReqDate(e.target.value)}
                    style={{ width: '100%', padding: '0.5rem 0.75rem', borderRadius: 8, border: '1px solid var(--color-gray-300)', fontSize: '0.875rem' }}
                  />
                </div>
                <div>
                  <label style={{ display: 'block', fontSize: '0.825rem', fontWeight: 600, marginBottom: '0.35rem' }}>ช่วงเวลา</label>
                  <select
                    value={reqTimeSlot}
                    onChange={e => setReqTimeSlot(e.target.value)}
                    style={{ width: '100%', padding: '0.5rem 0.75rem', borderRadius: 8, border: '1px solid var(--color-gray-300)', fontSize: '0.875rem' }}
                  >
                    <option value="เช้า (09:00 - 12:00)">เช้า (09:00 - 12:00)</option>
                    <option value="บ่าย (13:00 - 16:00)">บ่าย (13:00 - 16:00)</option>
                    <option value="เย็น (16:00 - 18:00)">เย็น (16:00 - 18:00)</option>
                    <option value="ตลอดทั้งวัน">ตลอดทั้งวัน</option>
                  </select>
                </div>
              </div>

              <div>
                <label style={{ display: 'block', fontSize: '0.825rem', fontWeight: 600, marginBottom: '0.35rem' }}>มอบหมายทันที (ถ้ามี)</label>
                <select
                  value={reqMaidId}
                  onChange={e => setReqMaidId(e.target.value)}
                  style={{ width: '100%', padding: '0.5rem 0.75rem', borderRadius: 8, border: '1px solid var(--color-gray-300)', fontSize: '0.9rem' }}
                >
                  <option value="">-- ยังไม่ระบุ --</option>
                  {housekeepers.filter(m => m.is_active !== false).map(m => (
                    <option key={m.id} value={m.id}>{m.name} · {STAFF_ROLE_LABELS_TH[accountRole(m)]}{m.phone ? ` (${m.phone})` : ''}</option>
                  ))}
                </select>
              </div>

              <div>
                <label style={{ display: 'block', fontSize: '0.825rem', fontWeight: 600, marginBottom: '0.35rem' }}>รายละเอียด / โน้ตเพิ่มเติม</label>
                <textarea
                  rows={3}
                  placeholder="เช่น ทำความสะอาดห้องน้ำเป็นพิเศษ, มีแมวอยู่ในห้อง..."
                  value={reqDesc}
                  onChange={e => setReqDesc(e.target.value)}
                  style={{ width: '100%', padding: '0.5rem 0.75rem', borderRadius: 8, border: '1px solid var(--color-gray-300)', fontSize: '0.875rem', resize: 'vertical' }}
                />
              </div>

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.75rem', marginTop: '0.5rem' }}>
                <button
                  type="button"
                  onClick={() => setShowAddReqModal(false)}
                  className="btn btn-secondary"
                  style={{ padding: '0.5rem 1rem' }}
                >
                  ยกเลิก
                </button>
                <button
                  type="submit"
                  disabled={savingId === 'create_req'}
                  className="btn btn-primary"
                  style={{ padding: '0.5rem 1.25rem' }}
                >
                  {savingId === 'create_req' ? 'กำลังบันทึก...' : 'สร้างงาน'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ─────────────────────────────────────────────────────────────
          MODAL: ADD / EDIT HOUSEKEEPER
      ───────────────────────────────────────────────────────────── */}
      {showMaidModal && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.5)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000, padding: '1rem' }}>
          <div style={{ background: '#fff', borderRadius: 14, maxWidth: 440, width: '100%', overflow: 'hidden', boxShadow: '0 20px 25px -5px rgba(0,0,0,0.1)' }}>
            <div style={{ padding: '1.25rem 1.5rem', borderBottom: '1px solid var(--color-gray-200)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <div style={{ fontWeight: 700, fontSize: '1.1rem', color: 'var(--color-text)', display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                <UserCheck size={18} style={{ color: 'var(--color-primary)' }} />
                {editingMaid ? 'แก้ไขข้อมูลทีมงาน' : 'เพิ่มทีมงาน'}
              </div>
              <button onClick={() => setShowMaidModal(false)} type="button" style={{ background: 'none', border: 'none', fontSize: '1.25rem', cursor: 'pointer', color: 'var(--color-gray-400)' }}>✕</button>
            </div>

            <form onSubmit={handleSaveMaid} style={{ padding: '1.25rem 1.5rem', display: 'flex', flexDirection: 'column', gap: '1rem' }}>
              <div>
                <span style={{ display: 'block', fontSize: '0.825rem', fontWeight: 600, marginBottom: '0.35rem' }}>ตำแหน่ง</span>
                <StaffRolePicker value={maidRole} onChange={setMaidRole} label="ตำแหน่ง" />
              </div>

              <div>
                <label style={{ display: 'block', fontSize: '0.825rem', fontWeight: 600, marginBottom: '0.35rem' }}>ชื่อ-นามสกุล หรือ ชื่อเรียก *</label>
                <input
                  type="text"
                  required
                  placeholder="เช่น ป้าสมศรี, พี่วรรณ"
                  value={maidName}
                  onChange={e => setMaidName(e.target.value)}
                  style={{ width: '100%', padding: '0.5rem 0.75rem', borderRadius: 8, border: '1px solid var(--color-gray-300)', fontSize: '0.9rem' }}
                />
              </div>

              <div>
                <label style={{ display: 'block', fontSize: '0.825rem', fontWeight: 600, marginBottom: '0.35rem' }}>เบอร์โทรศัพท์ (ใช้สำหรับเข้าสู่ระบบ) *</label>
                <input
                  type="tel"
                  required
                  placeholder="เช่น 0812345678"
                  value={maidPhone}
                  onChange={e => setMaidPhone(e.target.value)}
                  style={{ width: '100%', padding: '0.5rem 0.75rem', borderRadius: 8, border: '1px solid var(--color-gray-300)', fontSize: '0.9rem' }}
                />
              </div>

              <div>
                <label style={{ display: 'block', fontSize: '0.825rem', fontWeight: 600, marginBottom: '0.35rem' }}>
                  รหัสผ่าน Login (ตัวเลข 6–8 หลัก){!editingMaid || editingMaid.needs_passcode ? ' *' : ''}
                </label>
                <input
                  type="text"
                  inputMode="numeric"
                  autoComplete="off"
                  required={!editingMaid || !!editingMaid.needs_passcode}
                  pattern="\d{6,8}"
                  placeholder={editingMaid && !editingMaid.needs_passcode ? 'เว้นว่างเพื่อใช้รหัสเดิม' : 'เช่น 482915'}
                  value={maidPasscode}
                  onChange={e => setMaidPasscode(e.target.value.replace(/\D/g, '').slice(0, 8))}
                  style={{ width: '100%', padding: '0.5rem 0.75rem', borderRadius: 8, border: '1px solid var(--color-gray-300)', fontSize: '0.9rem' }}
                />
                <div style={{ fontSize: '0.725rem', color: 'var(--color-gray-500)', marginTop: '0.25rem' }}>
                  ระบบเก็บรหัสแบบเข้ารหัส จึงดูย้อนหลังไม่ได้ — จดไว้แล้วส่งให้เจ้าตัว การเปลี่ยนรหัสหรือปิดบัญชีจะทำให้เครื่องที่ล็อกอินอยู่ออกจากระบบทันที
                </div>
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', marginTop: '0.25rem' }}>
                <input
                  type="checkbox"
                  id="maid_status_active"
                  checked={maidIsActive}
                  onChange={e => setMaidIsActive(e.target.checked)}
                  style={{ width: 16, height: 16, cursor: 'pointer' }}
                />
                <label htmlFor="maid_status_active" style={{ fontSize: '0.85rem', cursor: 'pointer', fontWeight: 500 }}>
                  สถานะพร้อมรับงาน (Active)
                </label>
              </div>

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.75rem', marginTop: '0.5rem' }}>
                <button
                  type="button"
                  onClick={() => setShowMaidModal(false)}
                  className="btn btn-secondary"
                  style={{ padding: '0.5rem 1rem' }}
                >
                  ยกเลิก
                </button>
                <button
                  type="submit"
                  disabled={savingId === 'maid_save'}
                  className="btn btn-primary"
                  style={{ padding: '0.5rem 1.25rem' }}
                >
                  {savingId === 'maid_save' ? 'กำลังบันทึก...' : 'บันทึก'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ─────────────────────────────────────────────────────────────
          MODAL: ASSIGN MAID
      ───────────────────────────────────────────────────────────── */}
      {assigningReq && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.5)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000, padding: '1rem' }}>
          <div style={{ background: '#fff', borderRadius: 14, maxWidth: 400, width: '100%', overflow: 'hidden', boxShadow: '0 20px 25px -5px rgba(0,0,0,0.1)' }}>
            <div style={{ padding: '1.25rem 1.5rem', borderBottom: '1px solid var(--color-gray-200)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <div style={{ fontWeight: 700, fontSize: '1rem', color: 'var(--color-text)' }}>
                มอบหมายงานห้อง {assigningReq.room_number}
              </div>
              <button onClick={() => setAssigningReq(null)} type="button" style={{ background: 'none', border: 'none', fontSize: '1.25rem', cursor: 'pointer', color: 'var(--color-gray-400)' }}>✕</button>
            </div>

            <div style={{ padding: '1.25rem 1.5rem', display: 'flex', flexDirection: 'column', gap: '1rem' }}>
              <div>
                <label style={{ display: 'block', fontSize: '0.825rem', fontWeight: 600, marginBottom: '0.35rem' }}>เลือกผู้รับผิดชอบ</label>
                <select
                  value={selectedMaidId}
                  onChange={e => setSelectedMaidId(e.target.value)}
                  style={{ width: '100%', padding: '0.5rem 0.75rem', borderRadius: 8, border: '1px solid var(--color-gray-300)', fontSize: '0.9rem' }}
                >
                  <option value="">-- ไม่ระบุ --</option>
                  {housekeepers.map(m => (
                    <option key={m.id} value={m.id}>{m.name} · {STAFF_ROLE_LABELS_TH[accountRole(m)]}{m.phone ? ` (${m.phone})` : ''} {m.is_active !== false ? '' : '[พักงาน]'}</option>
                  ))}
                </select>
              </div>

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.75rem', marginTop: '0.5rem' }}>
                <button
                  type="button"
                  onClick={() => setAssigningReq(null)}
                  className="btn btn-secondary"
                  style={{ padding: '0.5rem 1rem' }}
                >
                  ยกเลิก
                </button>
                <button
                  type="button"
                  onClick={handleConfirmAssign}
                  disabled={savingId === assigningReq.id}
                  className="btn btn-primary"
                  style={{ padding: '0.5rem 1.25rem' }}
                >
                  {savingId === assigningReq.id ? 'กำลังบันทึก...' : 'ยืนยันมอบหมาย'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ─────────────────────────────────────────────────────────────
          MODAL: COMPLETE REQUEST
      ───────────────────────────────────────────────────────────── */}
      {completingReq && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.5)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000, padding: '1rem' }}>
          <div style={{ background: '#fff', borderRadius: 14, maxWidth: 420, width: '100%', overflow: 'hidden', boxShadow: '0 20px 25px -5px rgba(0,0,0,0.1)' }}>
            <div style={{ padding: '1.25rem 1.5rem', borderBottom: '1px solid var(--color-gray-200)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <div style={{ fontWeight: 700, fontSize: '1rem', color: '#15803D', display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
                <CheckCircle2 size={18} />
                ปิดงานทำความสะอาดห้อง {completingReq.room_number}
              </div>
              <button onClick={() => setCompletingReq(null)} type="button" style={{ background: 'none', border: 'none', fontSize: '1.25rem', cursor: 'pointer', color: 'var(--color-gray-400)' }}>✕</button>
            </div>

            <div style={{ padding: '1.25rem 1.5rem', display: 'flex', flexDirection: 'column', gap: '1rem' }}>
              <div>
                <label style={{ display: 'block', fontSize: '0.825rem', fontWeight: 600, marginBottom: '0.35rem' }}>บันทึกปิดงาน / ผลการทำความสะอาด (ถ้ามี)</label>
                <textarea
                  rows={3}
                  placeholder="เช่น ทำความสะอาดเรียบร้อย, ล้างห้องน้ำและระเบียงสะอาดพร้อมใช้งาน..."
                  value={completeNote}
                  onChange={e => setCompleteNote(e.target.value)}
                  style={{ width: '100%', padding: '0.5rem 0.75rem', borderRadius: 8, border: '1px solid var(--color-gray-300)', fontSize: '0.875rem' }}
                />
              </div>

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.75rem', marginTop: '0.5rem' }}>
                <button
                  type="button"
                  onClick={() => setCompletingReq(null)}
                  className="btn btn-secondary"
                  style={{ padding: '0.5rem 1rem' }}
                >
                  ยกเลิก
                </button>
                <button
                  type="button"
                  onClick={handleConfirmComplete}
                  disabled={savingId === completingReq.id}
                  className="btn btn-primary"
                  style={{ padding: '0.5rem 1.25rem', background: '#15803D', borderColor: '#15803D' }}
                >
                  {savingId === completingReq.id ? 'กำลังบันทึก...' : 'ยืนยันเสร็จสิ้น'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
