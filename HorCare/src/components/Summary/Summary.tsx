import { rentOnMeterBill } from '../../utils/workspaceTerminology';
import { useState, useRef, useMemo } from 'react';
import { useBankAccounts } from '../../hooks/useBankAccounts';
import {
    CheckCircle, XCircle, AlertTriangle,
    FileText, Send, Lock, Download, Eye, Printer, BarChart3,
    Home, Zap, Droplets, Banknote, ClipboardList, Calendar, MapPin,
    MessageCircle, Building2, Pencil, Image as ImageIcon, Receipt
} from 'lucide-react';
import toast from 'react-hot-toast';
import app from '../../firebase/config';
import type { MonthlyBill, DormConfig, Room, BillLanguage } from '../../types';
import { formatCurrency, formatMonthThai, getEffectiveRates } from '../../utils/calculations';
import { LANGUAGE_OPTIONS } from '../../utils/i18n/billTranslations';
import { resolveDueDate } from '../../shared/billDue';
import BulkInvoiceExport from './BulkInvoiceExport';
import { DocumentViewer } from '../Documents/DocumentViewer';
import { InvoiceDocument } from '../Documents/InvoiceDocument';
import { invoiceNumber } from '../../shared/invoice';
import { useTenantProfile } from '../../hooks/useTenantProfiles';
import { categoryOf, UNIT_CATEGORY_LABELS } from '../../shared/unitCategory';
import { issuerFor } from '../../shared/billIssuer';
import PrintBillSlip from './PrintBillSlip';
import BillEditModal from './BillEditModal';
import { BillReceiptViewer } from '../Documents/BillReceiptViewer';
import RentBillModal from './RentBillModal';
import { adjustmentsTotal } from '../../shared/billAdjustments';
import type { BillAdjustment } from '../../types';
import type { InvoiceHeader } from '../../shared/invoiceTemplate';
import MonthlyReport from './MonthlyReport';
import AutoBillCard from './AutoBillCard';
import BillSendStatusPanel, { SendStateBadge, type SendFilter } from './BillSendStatus';
import { billSendState, billingWayOf, lastTryFailed, MISSING_STATES, NO_BILL_HINT, summarizeSendStates, type BillSendState } from '../../shared/billSendStatus';
import { unitHasMeters } from '../../shared/unitCategory';
import { useRoomOccupancy } from '../../hooks/useRoomOccupancy';
import { useMonthTenancy } from '../../hooks/useMonthTenancy';
import { decideTenancy } from '../../shared/monthTenancy';
import { collectionStyleOf } from '../../utils/workspaceTerminology';
import VacantBills from './VacantBills';
import jsPDF from 'jspdf';
import { toPng } from 'html-to-image';

interface SummaryProps {
    bills: MonthlyBill[];
    /** Vacant rooms' meter readings (shared/meterReading.ts): shown as usage, never as money. */
    readings?: MonthlyBill[];
    rooms: Room[];
    config: DormConfig;
    currentMonth: string;
    stats: {
        savedCount: number;
        totalRooms: number;
        totalRevenue: number;
        isAllSaved: boolean;
        progress: number;
    };
    onCloseMonth: (month: string) => void;
    onUnlockMonth: (month: string) => void;
    uid?: string;
    buildingId?: string;

    canSendLine?: boolean;
    /** This account may send bills on LINE (owner, property manager, finance). The buttons are hidden otherwise. */
    canSendBills?: boolean;
    onUpgrade?: () => void;
    /** Add extra charges / discounts and a note to a bill; omitted when this account may not edit bills. */
    onEditBillExtras?: (billId: string, adjustments: BillAdjustment[], note: string, dueDate?: string | null) => Promise<void>;
    /** Change one bill's own invoice header (title, issuer, footer…); omitted when this account may not edit bills. */
    onEditBillHeader?: (billId: string, header: InvoiceHeader | null) => Promise<void>;
    /** Issue rent-only bills (no meters) for units with no bill this month; omitted when this account may not. */
    onCreateRentBills?: (items: { room: Room; rent: number; prorate?: MonthlyBill['rent_prorate'] }[], month: string) => Promise<{ created: number; skipped: number }>;
    unitName?: string;
    /** What this account may read to tell an empty room (no bill needed) from one still waiting; off = no room counts as empty. */
    occupancyAccess?: { leasing: boolean; tenants: boolean };
    /** Open the meter page at one room; omitted when this account does not record meters. */
    onRecordRoom?: (room: Room) => void;
    /** May turn the bill of an empty room into a reading only (whoever may edit bills). */
    canClearBills?: boolean;
    /** The owner: may set the day bills go out by themselves. */
    canSetAutoBills?: boolean;
}

const NO_READINGS: MonthlyBill[] = [];

export default function Summary({
    bills,
    readings = NO_READINGS,
    rooms,
    config,
    currentMonth,
    stats,
    onCloseMonth,
    onUnlockMonth,
    uid,
    buildingId,

    canSendLine = true,
    canSendBills = true,
    onUpgrade,
    onEditBillExtras,
    onEditBillHeader,
    onCreateRentBills,
    unitName = 'ห้อง',
    occupancyAccess = { leasing: false, tenants: false },
    onRecordRoom,
    canClearBills = false,
    canSetAutoBills = false,
}: SummaryProps) {
    const [editingBillId, setEditingBillId] = useState<string | null>(null);
    const [editFocusHeader, setEditFocusHeader] = useState(false);
    const [receiptOf, setReceiptOf] = useState<MonthlyBill | null>(null);
    const [issuingRent, setIssuingRent] = useState(false);
    const [showConfirm, setShowConfirm] = useState(false);
    const [isSending, setIsSending] = useState(false);
    const [lineStatus, setLineStatus] = useState<'idle' | 'sending' | 'done' | 'error'>('idle');
    const [lineResult, setLineResult] = useState<{ sent: number; skipped: number; failed?: number; message?: string; results?: string[] } | null>(null);
    const [sendFilter, setSendFilter] = useState<SendFilter>('all');
    const [remindStatus, setRemindStatus] = useState<'idle' | 'sending' | 'done' | 'error'>('idle');
    const [remindResult, setRemindResult] = useState<{ sent: number; skipped: number; message?: string; results?: string[] } | null>(null);
    const [showLineUpgradeModal, setShowLineUpgradeModal] = useState(false);
    const [billDate, setBillDate] = useState(() => {
        const now = new Date();
        return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    });
    const [selectedBill, setSelectedBill] = useState<MonthlyBill | null>(null);
    const [previewLang, setPreviewLang] = useState<BillLanguage | null>(null);
    const [bulk, setBulk] = useState<null | { ids?: string[]; auto?: boolean }>(null);
    const { profile: selectedTenant } = useTenantProfile(uid ?? null, buildingId ?? null, selectedBill?.room_id ?? null);
    const closeBill = () => { setSelectedBill(null); setPreviewLang(null); };
    const [showAllInvoices, setShowAllInvoices] = useState(false);
    const [showMonthlyReport, setShowMonthlyReport] = useState(false);
    const [isExportingReport, setIsExportingReport] = useState(false);
    const printRef = useRef<HTMLDivElement>(null);
    const monthlyReportRef = useRef<HTMLDivElement>(null);
    const hiddenReportRef = useRef<HTMLDivElement>(null);

    const billCustomization = config.bill_customization;
    // The printed/shared bill's QR pays into the default active receiving account.
    const { activeAccounts } = useBankAccounts(uid ?? null, buildingId ?? null);
    const payTo = activeAccounts.find(a => a.is_default) ?? activeAccounts[0] ?? null;

    const monthBills = bills.filter(b => b.month === currentMonth);
    const monthReadings = readings.filter(b => b.month === currentMonth);
    const isLocked = monthBills.some(b => b.is_locked) || monthReadings.some(b => b.is_locked);

    // Count rooms in this month's bills that have no LINE user linked
    const unlinkedLineCount = monthBills.filter(bill => {
        const room = rooms.find(r => r.id === bill.room_id);
        return !room?.line_user_id;
    }).length;

    // ── Has every room had this month's bill? (src/shared/billSendStatus.ts) ──
    const activeRooms = useMemo(() => rooms.filter(r => r.is_active), [rooms]);
    // empty rooms need no bill: read occupancy only when some room has none, so a fully billed month costs no extra reads
    const someWithoutBill = activeRooms.some(r => !monthBills.some(b => b.room_id === r.id && b.is_saved));
    const { byRoom: occupancy } = useRoomOccupancy(uid, buildingId, someWithoutBill ? activeRooms : [], {
        leasing: someWithoutBill && occupancyAccess.leasing,
        tenants: someWithoutBill && occupancyAccess.tenants,
    });
    // Which rooms had a tenant this month: a bill on an empty room, or an empty room's reading that now needs a bill
    const tenancy = useMonthTenancy(uid, buildingId, currentMonth, activeRooms.length > 0 && collectionStyleOf(config) === 'monthly',
        !!config.prorate_rent && !!onCreateRentBills);
    const tenancyOf = (roomId: string) => {
        if (tenancy.status !== 'ready') return null;
        const previous = [...bills, ...readings].filter(b => b.room_id === roomId && b.month < currentMonth).sort((a, b) => b.month.localeCompare(a.month))[0];
        return decideTenancy(tenancy.rooms[roomId], { keepsTenants: tenancy.keepsTenants, previous });
    };
    // offered for turning into a reading only: billed, not paid, and the records show no tenant (or do not say)
    const vacantBills = isLocked ? [] : monthBills.filter(b => {
        if (b.is_locked || b.payment_status === 'paid' || b.payment_status === 'pending') return false;
        if (!activeRooms.some(r => r.id === b.room_id)) return false;
        const d = tenancyOf(b.room_id);
        return !!d && d.mode !== 'tenant' && d.why !== 'unchecked';
    }).map(bill => { const d = tenancyOf(bill.room_id)!; return { bill, why: d.why, sure: d.mode === 'vacant' }; });
    const sendRows = useMemo(() => {
        const out = new Map<string, { state: BillSendState; onLine: boolean; hint?: string }>();
        for (const room of activeRooms) {
            const bill = monthBills.find(b => b.room_id === room.id);
            const reading = bill ? undefined : monthReadings.find(b => b.room_id === room.id);
            if (reading) {
                const t = tenancy.status === 'ready' ? tenancy.rooms[room.id] : undefined;
                const arrived = t?.state === 'tenant' && t.why !== 'line';
                out.set(room.id, {
                    state: arrived ? 'no_bill' : 'vacant', onLine: !!room.line_user_id,
                    hint: arrived ? 'จดเลขไว้ตอนห้องว่าง ตอนนี้มีผู้เช่าแล้ว' : 'จดมิเตอร์แล้ว ไม่คิดเงิน',
                });
                continue;
            }
            const occ = occupancy[room.id];
            // empty only on real evidence (a contract, a profile or a hand-set status) and nobody on the room's LINE
            const vacant = !room.line_user_id && occ?.status === 'vacant' && occ.source !== 'none';
            const state = billSendState(bill, room, { vacant });
            let hint: string | undefined;
            if (state === 'no_bill') {
                const r = getEffectiveRates(room, config);
                hint = NO_BILL_HINT[billingWayOf(unitHasMeters(room, config.building_type), r.electricityConfig, r.waterConfig)];
            } else if (state === 'failed' && bill?.line_send_error) hint = bill.line_send_error;
            else if (state === 'changed' && bill?.line_sent_total != null) hint = `ส่งไป ${formatCurrency(bill.line_sent_total)} ตอนนี้ ${formatCurrency(bill.total_bill)}`;
            else if (state === 'sent' && bill?.line_sent_at) hint = `ส่งเมื่อ ${new Date(bill.line_sent_at).toLocaleString('th-TH', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}`;
            if (bill && state === 'sent' && lastTryFailed(bill)) hint = `ส่งซ้ำล่าสุดไม่สำเร็จ${bill.line_send_error ? `: ${bill.line_send_error}` : ''}`;
            if (room.line_unreachable && room.line_user_id && state !== 'vacant') hint = [hint, 'ผู้เช่าบล็อกหรือยังไม่เพิ่มเพื่อน OA บิลอาจไม่ถึง'].filter(Boolean).join(' · ');
            out.set(room.id, { state, onLine: !!room.line_user_id, hint });
        }
        return out;
    }, [activeRooms, monthBills, monthReadings, occupancy, config, tenancy]);
    const sendSummary = useMemo(() => summarizeSendStates([...sendRows.values()]), [sendRows]);
    const shownRooms = activeRooms.filter(room => {
        if (sendFilter === 'all') return true;
        const st = sendRows.get(room.id)?.state;
        return sendFilter === 'missing' ? !!st && MISSING_STATES.includes(st) : st === sendFilter;
    });
    const sendCell = (roomId: string, short?: boolean) => {
        const row = sendRows.get(roomId);
        if (!row) return null;
        return (
            <>
                <SendStateBadge state={row.state} short={short} />
                {row.hint && <span className="send-state-hint">{row.hint}</span>}
            </>
        );
    };

    /** An empty room owes no rent, so its row shows none. */
    const noRent = (roomId: string) => sendRows.get(roomId)?.state === 'vacant';
    /** A tenant came after the empty room's meters were read: the bill is made from that reading on the meter page. */
    const billFromReading = (room: Room, reading?: MonthlyBill) => reading && onRecordRoom && !isLocked && sendRows.get(room.id)?.state === 'no_bill' && (
        <button type="button" className="btn btn-outline btn-sm" onClick={() => onRecordRoom(room)}><FileText size={14} aria-hidden /> ไปออกบิล</button>
    );

    /** onlyUnsent (default): the rooms still waiting; a room that has this bill already is never sent it twice. */
    const handleSendLineBills = async (onlyUnsent = true) => {
        if (!uid || !buildingId) return;
        setLineStatus('sending');
        setLineResult(null);
        try {
            const { getAuth } = await import('firebase/auth');
            const auth = getAuth(app);
            const token = await auth.currentUser?.getIdToken();
            if (!token) throw new Error('Not authenticated');

            const res = await fetch('/api/send-line-bills', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': `Bearer ${token}`
                },
                body: JSON.stringify({
                    owner_uid: uid,
                    building_id: buildingId,
                    month: currentMonth,
                    only_unsent: onlyUnsent,
                })
            });

            const json = await res.json();
            if (!res.ok) throw new Error(res.status === 403 ? NO_SEND_RIGHT : json?.message || json?.error || `HTTP ${res.status}`);
            setLineResult(json.data);
            setLineStatus('done');
        } catch (error) {
            console.error('Send LINE bills error:', error);
            setLineStatus('error');
            toast.error(`ส่งบิลไม่สำเร็จ: ${(error as Error).message}`);
        }
    };

    const NO_SEND_RIGHT = 'บัญชีนี้ไม่มีสิทธิ์ส่งหรือทวงบิล (ทำได้เฉพาะเจ้าของ ผู้จัดการ และการเงิน)';
    // One room's bill, sent (or sent again) to that room's LINE — after a correction, or for a room that linked late.
    const [sendingBillId, setSendingBillId] = useState<string | null>(null);
    const roomSendTitle = (room: Room | undefined, bill: MonthlyBill | undefined) =>
        !bill ? 'ยังไม่มีบิลของเดือนนี้'
            : !canSendLine ? 'ส่งบิลผ่าน LINE ใช้ได้ในแพ็กเกจที่สูงขึ้น'
            : !room?.line_user_id ? `${unitName ?? 'ห้อง'}นี้ยังไม่ลงทะเบียน LINE จึงส่งบิลไม่ได้`
            : bill.is_notified ? 'ส่งบิลนี้ทาง LINE อีกครั้ง' : `ส่งบิลนี้ให้${unitName ?? 'ห้อง'}นี้ทาง LINE`;
    const handleSendRoomBill = async (bill: MonthlyBill) => {
        if (!uid || !buildingId || sendingBillId) return;
        if (!canSendLine) { setShowLineUpgradeModal(true); return; }
        if (bill.is_notified && !window.confirm(`บิล${unitName ?? 'ห้อง'} ${bill.room_number} ส่งทาง LINE ไปแล้ว ต้องการส่งอีกครั้งหรือไม่?`)) return;
        setSendingBillId(bill.id);
        try {
            const { getAuth } = await import('firebase/auth');
            const token = await getAuth(app).currentUser?.getIdToken();
            if (!token) throw new Error('Not authenticated');
            const res = await fetch('/api/send-line-bills', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
                body: JSON.stringify({ owner_uid: uid, building_id: buildingId, bill_id: bill.id }),
            });
            const json = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(res.status === 403 ? NO_SEND_RIGHT : json?.message || json?.error || `HTTP ${res.status}`);
            if (json.data?.sent) toast.success(`ส่งบิล${unitName ?? 'ห้อง'} ${bill.room_number} ทาง LINE แล้ว`);
            else toast.error(`${unitName ?? 'ห้อง'} ${bill.room_number} ยังไม่ลงทะเบียน LINE จึงยังไม่ได้ส่ง`);
        } catch (error) {
            console.error('Send room bill error:', error);
            toast.error(`ส่งบิลไม่สำเร็จ: ${(error as Error).message}`);
        } finally {
            setSendingBillId(null);
        }
    };

    const handleRemindManualBills = async () => {
        if (!uid || !buildingId) return;
        setRemindStatus('sending');
        setRemindResult(null);
        try {
            const { getAuth } = await import('firebase/auth');
            const auth = getAuth(app);
            const token = await auth.currentUser?.getIdToken();
            if (!token) throw new Error('Not authenticated');

            const res = await fetch('/api/remind-manual', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': `Bearer ${token}`
                },
                body: JSON.stringify({
                    owner_uid: uid,
                    building_id: buildingId,
                    month: currentMonth
                })
            });

            const json = await res.json();
            if (!res.ok) throw new Error(res.status === 403 ? NO_SEND_RIGHT : json?.message || json?.error || `HTTP ${res.status}`);
            setRemindResult(json.data);
            setRemindStatus('done');
        } catch (error) {
            console.error('Manual remind LINE bills error:', error);
            setRemindStatus('error');
            toast.error(`ทวงบิลไม่สำเร็จ: ${(error as Error).message}`);
        }
    };

    const handleCloseMonth = async () => {
        setIsSending(true);
        await onCloseMonth(currentMonth);
        setIsSending(false);
        setShowConfirm(false);
    };



    const generatePDFFromElement = async (element: HTMLElement, filename: string) => {
        const dataUrl = await toPng(element, {
            pixelRatio: 3,
            backgroundColor: '#ffffff',
        });

        const img = new Image();
        img.src = dataUrl;
        await new Promise<void>(resolve => { img.onload = () => resolve(); });

        const pdf = new jsPDF('p', 'mm', 'a4');
        const pdfWidth = pdf.internal.pageSize.getWidth();
        const pdfHeight = pdf.internal.pageSize.getHeight();
        const imgWidth = pdfWidth;
        const imgHeight = (img.height * imgWidth) / img.width;

        let heightLeft = imgHeight;
        let position = 0;

        pdf.addImage(dataUrl, 'PNG', 0, position, imgWidth, imgHeight);
        heightLeft -= pdfHeight;

        while (heightLeft >= 0) {
            position = heightLeft - imgHeight;
            pdf.addPage();
            pdf.addImage(dataUrl, 'PNG', 0, position, imgWidth, imgHeight);
            heightLeft -= pdfHeight;
        }

        pdf.save(filename);
    };


    const generateMonthlyReportPDF = async () => {
        // Use the off-screen unconstrained copy — not the one inside the scrollable modal
        if (!hiddenReportRef.current) return;
        setIsExportingReport(true);
        try {
            await generatePDFFromElement(
                hiddenReportRef.current,
                `HorCare_MonthlyReport_${currentMonth}.pdf`
            );
        } catch (error) {
            console.error('Monthly Report PDF failed:', error);
            alert('เกิดข้อผิดพลาดในการสร้าง PDF');
        } finally {
            setIsExportingReport(false);
        }
    };

    const handlePrintAll = () => {
        setShowAllInvoices(true);
        setTimeout(() => {
            window.print();
        }, 300);
    };

    // pictures / PDF of one bill or many: the bulk window draws the A4 invoices and, on a phone, hands them to the
    // share sheet (iPhone: "บันทึกรูปภาพ" puts them in Photos)
    const handleDownloadBill = (bill: MonthlyBill) => setBulk({ ids: [bill.id], auto: true });
    const handleDownloadAllBills = () => setBulk({});

    return (
        <div>
            <div className="page-header summary-head">
                <div>
                    <h1 className="page-title" style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}><BarChart3 size={28} /> สรุปยอดรายเดือน</h1>
                    <p className="page-subtitle">
                        รอบเดือน {formatMonthThai(currentMonth)}
                    </p>
                </div>
                {onCreateRentBills && !isLocked && (
                    <button type="button" className="btn btn-primary" onClick={() => setIssuingRent(true)} title={`ออกบิลค่าเช่าโดยไม่ต้องจดมิเตอร์ ให้${unitName}ที่ยังไม่มีบิลเดือนนี้`}>
                        <FileText size={16} /> ออกบิลค่าเช่า
                    </button>
                )}
            </div>

            {issuingRent && onCreateRentBills && (
                <RentBillModal rooms={rooms} bills={[...bills, ...readings]} vacantIds={tenancy.status === 'ready' ? new Set(activeRooms.filter(r => { const d = tenancyOf(r.id); return !!d && d.mode !== 'tenant'; }).map(r => r.id)) : undefined} config={config} month={currentMonth} tenancy={tenancy}
                    unitName={unitName} onCreate={onCreateRentBills} onClose={() => setIssuingRent(false)} />
            )}

            {/* Bill Date Selector */}
            <div className="card mb-6">
                <div className="card-header">
                    <span className="card-title" style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}><Calendar size={16} /> วันที่ในบิล</span>
                </div>
                {/* Row 1: Date input */}
                <div style={{ marginBottom: '1rem' }}>
                    <input
                        type="date"
                        className="form-input mono"
                        style={{ maxWidth: '180px' }}
                        value={billDate}
                        onChange={e => setBillDate(e.target.value)}
                    />
                    <p className="form-hint" style={{ marginTop: '0.25rem' }}>วันที่ที่จะแสดงในใบแจ้งยอด</p>
                </div>

                {/* Row 2: Action buttons */}
                {monthBills.length > 0 && (
                    <div style={{ display: 'flex', gap: '0.625rem', flexWrap: 'wrap', alignItems: 'center' }}>
                        <button className="btn btn-outline btn-sm" onClick={handlePrintAll}>
                            <Printer size={15} /> พิมพ์ใบแจ้งยอด
                        </button>
                        <button
                            className="btn btn-outline btn-sm"
                            onClick={handleDownloadAllBills}
                            title="บันทึกใบแจ้งหนี้หลายรายการเป็นรูปหรือ PDF — บน iPhone บันทึกลงอัลบั้มรูปได้"
                        >
                            <Download size={15} /> ดาวน์โหลดหลายบิล
                        </button>
                        {canSendBills && uid && buildingId && config.dorm_code && (
                            <button
                                    className={`btn btn-sm ${canSendLine ? 'btn-line' : 'btn-outline'}`}
                                    onClick={canSendLine ? () => handleSendLineBills(true) : () => setShowLineUpgradeModal(true)}
                                    disabled={canSendLine && (lineStatus === 'sending' || remindStatus === 'sending' || sendSummary.sendableNow === 0)}
                                    style={canSendLine ? undefined : { opacity: 0.75 }}
                                    title={sendSummary.sendableNow === 0
                                        ? `ทุก${unitName}ที่ผูก LINE ได้รับบิลเดือนนี้แล้ว ส่งซ้ำรายห้องได้ที่ปุ่ม "ส่งอีกครั้ง"`
                                        : `ส่งบิลทาง LINE ให้ ${sendSummary.sendableNow} ${unitName}ที่ยังไม่ได้รับ ${unitName}ที่ได้รับแล้วไม่ถูกส่งซ้ำ`}
                                >
                                    {canSendLine ? <MessageCircle size={15} /> : <Lock size={15} />}
                                    {lineStatus === 'sending' ? 'กำลังส่ง...' : sendSummary.counts.sent > 0 && sendSummary.sendableNow > 0 ? `ส่งบิลผ่าน LINE (${sendSummary.sendableNow} ${unitName}ที่เหลือ)` : 'ส่งบิลผ่าน LINE'}
                                </button>
                        )}
                        {canSendBills && uid && buildingId && config.dorm_code && (
                            <>
                                <button
                                    className={`btn btn-sm ${canSendLine ? 'btn-line' : 'btn-outline'}`}
                                    onClick={canSendLine ? handleRemindManualBills : () => setShowLineUpgradeModal(true)}
                                    disabled={canSendLine && (remindStatus === 'sending' || lineStatus === 'sending')}
                                    style={canSendLine ? { backgroundColor: '#EF4444', borderColor: '#EF4444' } : { opacity: 0.75 }}
                                >
                                    {canSendLine ? <AlertTriangle size={15} /> : <Lock size={15} />}
                                    {remindStatus === 'sending' ? 'กำลังทวง...' : 'ทวงบิลค้างชำระ'}
                                </button>
                            </>
                        )}
                        <button className="btn btn-primary btn-sm" onClick={() => setShowMonthlyReport(true)}>
                            <BarChart3 size={15} /> สรุปรายเดือน
                        </button>
                    </div>
                )}

                {/* Row 3: Status / warnings */}
                <div style={{ marginTop: '0.625rem', display: 'flex', flexWrap: 'wrap', gap: '0.5rem', alignItems: 'center' }}>
                    {lineStatus === 'done' && lineResult && (
                        <div className="line-send-result success">
                            <CheckCircle size={14} />
                            {lineResult.message ?? `ส่งสำเร็จ ${lineResult.sent} ห้อง`}
                            {lineResult.skipped > 0 && ` · ข้าม ${lineResult.skipped} ห้อง`}
                            {(lineResult.failed ?? 0) > 0 && ` · ไม่สำเร็จ ${lineResult.failed} ห้อง`}
                            {lineResult.results && lineResult.results.length > 0 && (
                                <span style={{ fontSize: '0.72rem', opacity: 0.85 }}> · {lineResult.results.join(' · ')}</span>
                            )}
                        </div>
                    )}
                    {lineStatus === 'error' && (
                        <div className="line-send-result error">
                            <XCircle size={14} /> เกิดข้อผิดพลาดในการส่งบิล กรุณาลองใหม่
                        </div>
                    )}
                    {remindStatus === 'done' && remindResult && (
                        <div className="line-send-result success">
                            <CheckCircle size={14} />
                            ทวงบิลสำเร็จ {remindResult.sent} ห้อง
                            {remindResult.skipped > 0 && ` · ข้าม ${remindResult.skipped} ห้อง`}
                            {remindResult.message && ` · ${remindResult.message}`}
                            {remindResult.results && remindResult.results.length > 0 && (
                                <span style={{ fontSize: '0.72rem', opacity: 0.85 }}> · {remindResult.results.join(' · ')}</span>
                            )}
                        </div>
                    )}
                    {remindStatus === 'error' && (
                        <div className="line-send-result error">
                            <XCircle size={14} /> เกิดข้อผิดพลาดในการทวงบิล กรุณาลองใหม่
                        </div>
                    )}
                    {canSendLine && unlinkedLineCount > 0 && lineStatus === 'idle' && (
                        <div style={{
                            display: 'flex', alignItems: 'center', gap: '0.35rem',
                            fontSize: '0.75rem', color: '#9A3412',
                            background: '#FDEBD3', borderRadius: 6, padding: '0.25rem 0.6rem',
                            border: '1px solid #FBD9A8',
                        }}>
                            <AlertTriangle size={12} />
                            {unlinkedLineCount} ห้องยังไม่ลงทะเบียน LINE จะถูกข้าม
                        </div>
                    )}
                </div>
            </div>

            {/* Status Card */}
            <div className={`card mb-6 ${isLocked ? 'saved' : ''}`}>
                <div className="flex items-center justify-between">
                    <div>
                        <h3 className="card-title flex items-center gap-2">
                            {isLocked ? (
                                <>
                                    <Lock size={20} color="#15803D" />
                                    เดือนนี้ปิดยอดแล้ว
                                </>
                            ) : stats.isAllSaved ? (
                                <>
                                    <CheckCircle size={20} color="#15803D" />
                                    จดครบทุกห้องแล้ว พร้อมส่งบิล!
                                </>
                            ) : (
                                <>
                                    <AlertTriangle size={20} color="#F59E2E" />
                                    ยังจดไม่ครบ ({stats.savedCount}/{stats.totalRooms} ห้อง)
                                </>
                            )}
                        </h3>
                    </div>
                    <div className="stat-value text-success">
                        {formatCurrency(stats.totalRevenue)}
                    </div>
                </div>
                {monthReadings.length > 0 && (
                    <p className="form-hint" style={{ marginTop: '0.375rem' }}>
                        ยอดนี้นับเฉพาะ{unitName}ที่ออกบิล {monthBills.length} {unitName} · {unitName}ว่างจดมิเตอร์แล้ว {monthReadings.length} {unitName} ไม่นับในยอด
                    </p>
                )}
            </div>

            {vacantBills.length > 0 && uid && buildingId && (
                <VacantBills key={`${buildingId}:${currentMonth}`} rows={vacantBills} unitName={unitName} canClear={canClearBills}
                    ownerUid={uid} buildingId={buildingId} month={currentMonth} onDone={tenancy.reload} />
            )}

            {activeRooms.length > 0 && (
                <BillSendStatusPanel
                    summary={sendSummary}
                    filter={sendFilter}
                    onFilter={setSendFilter}
                    unitName={unitName}
                    onSendMissing={canSendBills && uid && buildingId && config.dorm_code
                        ? (canSendLine ? () => handleSendLineBills(true) : () => setShowLineUpgradeModal(true))
                        : undefined}
                    sending={lineStatus === 'sending'}
                    lineLocked={!canSendLine}
                />
            )}

            {canSetAutoBills && uid && buildingId && config.dorm_code && (
                <AutoBillCard key={buildingId} ownerUid={uid} buildingId={buildingId} due={billCustomization}
                    canSendLine={canSendLine} onLocked={() => setShowLineUpgradeModal(true)} />
            )}

            {/* Summary Table */}
            <div className="card mb-6">
                <div className="card-header">
                    <span className="card-title" style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}><ClipboardList size={18} /> รายการบิลทั้งหมด</span>
                </div>

                {monthBills.length + monthReadings.length === 0 ? (
                    <div className="empty-state">
                        <FileText size={48} />
                        <h3>ยังไม่มีข้อมูลบิล</h3>
                        <p>{onCreateRentBills ? `จดมิเตอร์ หรือกด "ออกบิลค่าเช่า" เพื่อออกบิลโดยไม่ต้องจดมิเตอร์` : 'กรุณาจดมิเตอร์และบันทึกข้อมูลก่อน'}</p>
                        {onCreateRentBills && !isLocked && (
                            <button type="button" className="btn btn-primary" style={{ marginTop: '0.75rem' }} onClick={() => setIssuingRent(true)}>
                                <FileText size={16} /> ออกบิลค่าเช่า
                            </button>
                        )}
                    </div>
                ) : (
                    <>
                        {shownRooms.length === 0 && (
                            <p className="text-muted" style={{ padding: '1rem', textAlign: 'center' }}>
                                ไม่มี{unitName}ในสถานะนี้ <button type="button" className="btn btn-outline btn-sm" onClick={() => setSendFilter('all')}>ดูทั้งหมด</button>
                            </p>
                        )}
                        {/* Desktop Table */}
                        <div className="table-container summary-table-desktop">
                            <table className="table">
                                <thead>
                                    <tr>
                                        <th>ห้อง</th>
                                        <th className="text-center">ไฟฟ้า</th>
                                        <th className="text-center">น้ำประปา</th>
                                        <th className="text-right">ค่าห้อง</th>
                                        <th className="text-right">ส่วนกลาง</th>
                                        <th className="text-right">ยอดรวม</th>
                                        <th className="text-center">สถานะ</th>
                                        <th className="text-center">ใบแจ้งยอด</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {shownRooms.map(room => {
                                        const bill = monthBills.find(b => b.room_id === room.id);
                                        const hasBill = !!bill;
                                        const reading = hasBill ? undefined : monthReadings.find(b => b.room_id === room.id);
                                        return (
                                        <tr key={room.id}>
                                            <td className="mono font-bold">{room.room_number}</td>
                                            <td className="text-center">
                                                {hasBill && !bill.rent_only ? (
                                                    <>
                                                        <div className="mono">{bill.elec_units} หน่วย</div>
                                                        <div className="text-muted" style={{ fontSize: '0.75rem' }}>
                                                            {formatCurrency(bill.elec_bill)}
                                                        </div>
                                                    </>
                                                ) : <div className="text-muted mono">{reading ? `${reading.elec_units} หน่วย` : '-'}</div>}
                                            </td>
                                            <td className="text-center">
                                                {hasBill && !bill.rent_only ? (
                                                    <>
                                                        <div className="mono">{bill.water_units} หน่วย</div>
                                                        <div className="text-muted" style={{ fontSize: '0.75rem' }}>
                                                            {bill.water_excess_units > 0
                                                                ? `เกิน ${bill.water_excess_units} หน่วย`
                                                                : 'เหมาจ่าย'
                                                            }
                                                        </div>
                                                        <div className="text-muted" style={{ fontSize: '0.75rem' }}>
                                                            {formatCurrency(bill.water_bill)}
                                                        </div>
                                                    </>
                                                ) : <div className="text-muted mono">{reading ? `${reading.water_units} หน่วย` : '-'}</div>}
                                            </td>
                                            <td className="text-right mono">
                                                {hasBill ? formatCurrency(bill.room_rent) : noRent(room.id) ? <span className="text-muted">-</span> : formatCurrency(rentOnMeterBill(config, room))}
                                            </td>
                                            <td className="text-right mono">
                                                {hasBill && bill.common_fee ? (
                                                    <span style={{ color: 'var(--color-primary)' }}>+{formatCurrency(bill.common_fee)}</span>
                                                ) : !(hasBill && adjustmentsTotal(bill)) ? <span className="text-muted">-</span> : null}
                                                {hasBill && adjustmentsTotal(bill) !== 0 && (
                                                    <div className="summary-extra" title={bill.adjustments!.map(a => `${a.label} ${formatCurrency(a.amount)}`).join('\n')}>
                                                        อื่นๆ {adjustmentsTotal(bill) > 0 ? '+' : '−'}{formatCurrency(Math.abs(adjustmentsTotal(bill)))}
                                                    </div>
                                                )}
                                            </td>
                                            <td className="text-right mono font-bold">
                                                {hasBill ? formatCurrency(bill.total_bill) : <span className="text-muted">-</span>}
                                            </td>
                                            <td className="text-center">
                                                {hasBill ? (
                                                    <div className="flex flex-col gap-1 items-center">
                                                        {bill.is_locked ? (
                                                            <span className="badge badge-success">
                                                                <Lock size={12} />
                                                                ปิดยอดแล้ว
                                                            </span>
                                                        ) : null}
                                                        {sendCell(room.id)}
                                                    </div>
                                                ) : (
                                                    <div className="flex flex-col gap-1 items-center">{sendCell(room.id)}{billFromReading(room, reading)}</div>
                                                )}
                                            </td>
                                            <td className="text-center">
                                                <div className="flex gap-2 justify-center">
                                                    <button
                                                        className="btn btn-outline btn-sm"
                                                        onClick={() => bill && setSelectedBill(bill)}
                                                        title="ดูใบแจ้งยอด"
                                                        disabled={!hasBill}
                                                    >
                                                        <Eye size={14} />
                                                        ดูบิล
                                                    </button>
                                                    {onEditBillExtras && (
                                                        <button
                                                            className="btn btn-outline btn-sm"
                                                            onClick={() => bill && setEditingBillId(bill.id)}
                                                            title="แก้ไขบิล: เพิ่มค่าใช้จ่ายหรือส่วนลด"
                                                            disabled={!hasBill}
                                                        >
                                                            <Pencil size={14} />
                                                            แก้ไข
                                                        </button>
                                                    )}
{canSendBills && uid && buildingId && config.dorm_code && (
                                                        <button
                                                            className="btn btn-outline btn-sm"
                                                            onClick={() => bill && handleSendRoomBill(bill)}
                                                            title={roomSendTitle(room, bill)}
                                                            disabled={!hasBill || sendingBillId !== null || (canSendLine && !room.line_user_id)}
                                                            style={hasBill && canSendLine && room.line_user_id ? { color: '#06C755', borderColor: '#06C755' } : undefined}
                                                        >
                                                            {canSendLine ? <Send size={14} /> : <Lock size={14} />}
                                                            {sendingBillId === bill?.id ? 'กำลังส่ง...' : bill?.is_notified ? 'ส่งอีกครั้ง' : 'ส่ง LINE'}
                                                        </button>
                                                    )}
                                                    <button
                                                        className="btn btn-outline btn-sm"
                                                        onClick={() => bill && handleDownloadBill(bill)}
                                                        title="ดาวน์โหลดรูปบิล"
                                                        disabled={!hasBill}
                                                    >
                                                        <Download size={14} />
                                                    </button>
                                                </div>
                                            </td>
                                        </tr>
                                    );
                                    })}
                                </tbody>
                                <tfoot>
                                    <tr style={{ background: 'var(--color-gray-50)' }}>
                                        <td colSpan={5} className="text-right font-bold">รวมทั้งสิ้น</td>
                                        <td className="text-right mono font-bold" style={{ fontSize: '1.125rem', color: 'var(--color-primary)' }}>
                                            {formatCurrency(stats.totalRevenue)}
                                        </td>
                                        <td colSpan={2}></td>
                                    </tr>
                                </tfoot>
                            </table>
                        </div>

                        {/* Mobile Cards */}
                        <div className="summary-cards-mobile">
                            {shownRooms.map(room => {
                                const bill = monthBills.find(b => b.room_id === room.id);
                                const hasBill = !!bill;
                                const reading = hasBill ? undefined : monthReadings.find(b => b.room_id === room.id);
                                return (
                                <div key={room.id} className="summary-bill-card">
                                    <div className="summary-bill-card-header">
                                        <span className="mono font-bold" style={{ fontSize: '1.125rem', display: 'flex', alignItems: 'center', gap: '0.25rem' }}><Home size={18} /> {room.room_number}</span>
                                        <div className="flex flex-wrap justify-end gap-1">
                                            {hasBill ? (
                                                <>
                                                    {bill.is_locked ? (
                                                        <span className="badge badge-success"><Lock size={12} /> ปิดยอด</span>
                                                    ) : null}
                                                    {sendCell(room.id, true)}
                                                </>
                                            ) : sendCell(room.id, true)}
                                        </div>
                                    </div>
                                    <div className="summary-bill-card-body">
                                        <div className="summary-bill-card-row">
                                            <span style={{ display: 'flex', alignItems: 'center', gap: '0.25rem' }}><Zap size={14} color="#E8740C" /> ไฟฟ้า</span>
                                            <span className="mono">{hasBill && !bill.rent_only ? `${bill.elec_units} หน่วย = ${formatCurrency(bill.elec_bill)}` : reading ? `${reading.elec_units} หน่วย` : '-'}</span>
                                        </div>
                                        <div className="summary-bill-card-row">
                                            <span style={{ display: 'flex', alignItems: 'center', gap: '0.25rem' }}><Droplets size={14} color="#0A6CC2" /> น้ำประปา</span>
                                            <span className="mono">{hasBill && !bill.rent_only ? `${bill.water_units} หน่วย = ${formatCurrency(bill.water_bill)}` : reading ? `${reading.water_units} หน่วย` : '-'}</span>
                                        </div>
                                        <div className="summary-bill-card-row">
                                            <span style={{ display: 'flex', alignItems: 'center', gap: '0.25rem' }}><Home size={14} color="#15803D" /> ค่าห้อง</span>
                                            <span className="mono">{hasBill ? formatCurrency(bill.room_rent) : noRent(room.id) ? '-' : formatCurrency(rentOnMeterBill(config, room))}</span>
                                        </div>
                                        {hasBill && bill.common_fee ? (
                                            <div className="summary-bill-card-row">
                                                <span style={{ display: 'flex', alignItems: 'center', gap: '0.25rem' }}><Building2 size={14} color="#0A6CC2" /> ส่วนกลาง</span>
                                                <span className="mono" style={{ color: 'var(--color-primary)' }}>+{formatCurrency(bill.common_fee)}</span>
                                            </div>
                                        ) : null}
                                        {hasBill && (bill.adjustments ?? []).map(a => (
                                            <div key={a.id} className="summary-bill-card-row">
                                                <span style={{ display: 'flex', alignItems: 'center', gap: '0.25rem' }}><Pencil size={14} color="#E8740C" /> {a.label}</span>
                                                <span className="mono" style={{ color: a.amount < 0 ? 'var(--color-success)' : 'var(--color-accent, #C2410C)' }}>{a.amount < 0 ? '−' : '+'}{formatCurrency(Math.abs(a.amount))}</span>
                                            </div>
                                        ))}
                                    </div>
                                    <div className="summary-bill-card-footer">
                                        <div className="summary-bill-card-total">
                                            <span>รวม</span>
                                            <span className="mono font-bold" style={{ color: 'var(--color-primary)', fontSize: '1.125rem' }}>
                                                {hasBill ? formatCurrency(bill.total_bill) : '-'}
                                            </span>
                                        </div>
                                        {billFromReading(room, reading)}
                                        <div className="summary-bill-card-actions">
                                            <button
                                                className="btn btn-outline btn-sm"
                                                onClick={() => bill && setSelectedBill(bill)}
                                                disabled={!hasBill}
                                            >
                                                <Eye size={14} />
                                                ดูบิล
                                            </button>
                                            {onEditBillExtras && (
                                                <button
                                                    className="btn btn-outline btn-sm"
                                                    onClick={() => bill && setEditingBillId(bill.id)}
                                                    disabled={!hasBill}
                                                >
                                                    <Pencil size={14} />
                                                    แก้ไข
                                                </button>
                                            )}
                                            <button
                                                className="btn btn-outline btn-sm"
                                                onClick={() => bill && handleDownloadBill(bill)}
                                                disabled={!hasBill}
                                                title="ดาวน์โหลดรูปบิล"
                                            >
                                                <Download size={14} />
                                                รูปบิล
                                            </button>
                                            {canSendBills && uid && buildingId && config.dorm_code && (
                                                <button
                                                    className={`btn btn-sm summary-bill-card-send ${hasBill && canSendLine && room.line_user_id ? 'is-ready' : 'btn-outline'}`}
                                                    onClick={() => bill && handleSendRoomBill(bill)}
                                                    title={roomSendTitle(room, bill)}
                                                    disabled={!hasBill || sendingBillId !== null || (canSendLine && !room.line_user_id)}
                                                >
                                                    {canSendLine ? <Send size={15} /> : <Lock size={15} />}
                                                    {sendingBillId === bill?.id ? 'กำลังส่ง...'
                                                        : hasBill && canSendLine && !room.line_user_id ? 'ยังไม่ลงทะเบียน LINE'
                                                        : bill?.is_notified ? 'ส่งบิลทาง LINE อีกครั้ง' : 'ส่งบิลทาง LINE'}
                                                </button>
                                            )}
                                        </div>
                                    </div>
                                </div>
                            );
                            })}
                            <div className="summary-total-card">
                                <span className="font-bold">รวมทั้งสิ้น</span>
                                <span className="mono font-bold" style={{ fontSize: '1.25rem', color: 'var(--color-primary)' }}>
                                    {formatCurrency(stats.totalRevenue)}
                                </span>
                            </div>
                        </div>
                    </>
                )}
            </div>

            {/* Action Buttons */}
            <div style={{ display: 'flex', justifyContent: 'center', marginBottom: '1.5rem' }}>
                <div className={`card text-center ${isLocked ? 'saved' : ''}`} style={{ display: 'flex', flexDirection: 'column', justifyContent: 'center', maxWidth: '400px', width: '100%' }}>
                    <h3 className="card-title mb-2 flex justify-center items-center gap-2">
                        <Send size={20} color={isLocked ? "var(--color-success)" : "#22A35A"} />
                        ระบบส่งบิล
                    </h3>
                    <p className="text-muted mb-2" style={{ fontSize: '0.875rem' }}>
                        ล็อคข้อมูลบิลทั้งหมดของเดือนนี้ เพื่อป้องกันการแก้ไข
                    </p>
                    
                    {!isLocked ? (
                        <>
                            {!stats.isAllSaved && (
                                <p className="text-warning mb-4" style={{ fontSize: '0.875rem', fontWeight: 'bold' }}>
                                    *กรุณาจดมิเตอร์ให้ครบทุกห้องก่อนส่งบิล
                                </p>
                            )}
                            <button
                                className="btn w-full mt-auto"
                                disabled={!stats.isAllSaved || isSending}
                                onClick={() => setShowConfirm(true)}
                                style={{ background: '#22A35A', borderColor: '#22A35A', color: 'white' }}
                            >
                                <Send size={18} />
                                ส่งบิล
                            </button>
                        </>
                    ) : (
                        <div>
                            <div className="text-success font-bold mb-3 flex justify-center items-center gap-2">
                                <CheckCircle size={18} /> ส่งบิลและปิดยอดเรียบร้อยแล้ว
                            </div>
                            <button
                                className="btn btn-outline btn-danger w-full"
                                onClick={async () => {
                                    if (confirm('คุณต้องการยกเลิกการปิดยอดใช่หรือไม่? (สถานะของบิลทั้งหมดจะกลับไปเป็น "รอบันทึก" และคุณจะสามารถแก้ไขได้)')) {
                                        await onUnlockMonth(currentMonth);
                                    }
                                }}
                            >
                                <XCircle size={18} />
                                ยกเลิกการปิดยอด
                            </button>
                        </div>
                    )}
                </div>
            </div>

            {/* Edit a bill: extra charges / discounts and a note (always the live copy of the bill) */}
            {editingBillId && onEditBillExtras && (() => {
                const live = monthBills.find(b => b.id === editingBillId);
                if (!live) return null;
                const autoDue = resolveDueDate({ ...live, due_date: null }, billCustomization, rooms.find(r => r.id === live.room_id));
                const liveRoom = rooms.find(r => r.id === live.room_id);
                return (
                    <BillEditModal
                        bill={live} onSave={onEditBillExtras} autoDue={autoDue}
                        onSaveHeader={onEditBillHeader}
                        template={billCustomization?.invoice_template}
                        issuer={issuerFor(billCustomization, liveRoom?.building_name)}
                        focusHeader={editFocusHeader}
                        onClose={() => { setEditingBillId(null); setEditFocusHeader(false); }}
                    />
                );
            })()}

            {/* Invoice Modal */}
            {/* ใบแจ้งหนี้ — the same A4 document the tenant sees in the portal, in the tenant's language */}
            {selectedBill && (() => {
                const room = rooms.find(r => r.id === selectedBill.room_id);
                const lang: BillLanguage = previewLang || room?.language || billCustomization?.default_language || 'th';
                const second: BillLanguage | null = billCustomization?.bilingual_mode ? billCustomization.secondary_language || 'en' : null;
                const unitWord = room?.unit_category ? UNIT_CATEGORY_LABELS[categoryOf(room, config.building_type)] : unitName;
                return (
                    <DocumentViewer
                        title={`ใบแจ้งหนี้ ${unitName} ${selectedBill.room_number} · ${formatMonthThai(selectedBill.month)}`}
                        filename={invoiceNumber(selectedBill)}
                        onClose={closeBill}
                        actions={<>
                            <select
                                className="doc-viewer-btn doc-viewer-select"
                                value={lang}
                                onChange={e => setPreviewLang(e.target.value as BillLanguage)}
                                aria-label="ภาษาของใบแจ้งหนี้"
                                title="ภาษาของใบแจ้งหนี้"
                            >
                                {LANGUAGE_OPTIONS.map(o => <option key={o.code} value={o.code}>{o.flag} {o.nativeName}</option>)}
                            </select>
                            {onEditBillExtras && (
                                <button type="button" className="doc-viewer-btn" onClick={() => { setEditFocusHeader(false); setEditingBillId(selectedBill.id); closeBill(); }} title="แก้ไขบิล">
                                    <Pencil size={16} /> <span className="doc-viewer-label">แก้ไขบิล</span>
                                </button>
                            )}
                            {onEditBillExtras && onEditBillHeader && !selectedBill.is_locked && (
                                <button type="button" className="doc-viewer-btn" onClick={() => { setEditFocusHeader(true); setEditingBillId(selectedBill.id); closeBill(); }} title="แก้หัวใบแจ้งหนี้ของบิลนี้ (ชื่อเอกสาร ผู้ออกบิล ข้อความท้าย)">
                                    <FileText size={16} /> <span className="doc-viewer-label">แก้หัวบิล</span>
                                </button>
                            )}
                            {canSendBills && uid && buildingId && config.dorm_code && (
                                <button
                                    type="button" className="doc-viewer-btn" onClick={() => handleSendRoomBill(selectedBill)}
                                    title={roomSendTitle(room, selectedBill)}
                                    disabled={sendingBillId !== null || (canSendLine && !room?.line_user_id)}
                                >
                                    {canSendLine ? <Send size={16} /> : <Lock size={16} />}
                                    <span className="doc-viewer-label">{sendingBillId === selectedBill.id ? 'กำลังส่ง...' : 'ส่ง LINE'}</span>
                                </button>
                            )}
                            {selectedBill.payment_status === 'paid' && (
                                <button type="button" className="doc-viewer-btn" onClick={() => { setReceiptOf(selectedBill); closeBill(); }} title="ใบเสร็จรับเงินของบิลนี้">
                                    <Receipt size={16} /> <span className="doc-viewer-label">ใบเสร็จ</span>
                                </button>
                            )}
                            <button type="button" className="doc-viewer-btn" onClick={() => handleDownloadBill(selectedBill)} title="บันทึกเป็นรูป สำหรับส่งทาง LINE หรือเก็บในอัลบั้ม">
                                <ImageIcon size={16} /> <span className="doc-viewer-label">รูปภาพ</span>
                            </button>
                        </>}
                    >
                        <InvoiceDocument
                            bill={selectedBill}
                            issuer={issuerFor(billCustomization, room?.building_name)}
                            tenantName={selectedTenant?.full_name}
                            unitWord={unitWord}
                            placeName={room?.building_name}
                            due={billCustomization}
                            room={room}
                            payTo={payTo}
                            lang={lang}
                            secondLang={second}
                            template={billCustomization?.invoice_template}
                        />
                    </DocumentViewer>
                );
            })()}

            {receiptOf && (
                <BillReceiptViewer
                    bill={monthBills.find(b => b.id === receiptOf.id) ?? receiptOf}
                    config={config}
                    room={rooms.find(r => r.id === receiptOf.room_id)}
                    unitName={unitName}
                    onClose={() => setReceiptOf(null)}
                />
            )}

            {bulk && (
                <BulkInvoiceExport
                    bills={monthBills}
                    rooms={rooms}
                    config={config}
                    payTo={payTo}
                    uid={uid}
                    buildingId={buildingId}
                    month={currentMonth}
                    unitName={unitName}
                    initialIds={bulk.ids}
                    autoStart={bulk.auto}
                    onClose={() => setBulk(null)}
                />
            )}

            {/* Confirmation Modal */}
            {showConfirm && (
                <div className="modal-overlay" onClick={() => setShowConfirm(false)}>
                    <div className="modal" onClick={e => e.stopPropagation()}>
                        <div className="modal-header">
                            <h3 className="modal-title" style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}><AlertTriangle size={20} color="var(--color-warning)" /> ยืนยันการปิดยอด</h3>
                        </div>
                        <div className="modal-body">
                            <p style={{ marginBottom: 'var(--space-4)' }}>
                                คุณกำลังจะปิดรอบเดือน <strong>{formatMonthThai(currentMonth)}</strong>
                            </p>
                            <div className="card" style={{ background: 'var(--color-gray-50)', padding: 'var(--space-4)' }}>
                                <p style={{ display: 'flex', alignItems: 'center', gap: '0.375rem' }}><MapPin size={16} /> จำนวนห้อง: <strong>{stats.totalRooms} ห้อง</strong></p>
                                <p style={{ display: 'flex', alignItems: 'center', gap: '0.375rem' }}><Banknote size={16} /> ยอดรวม: <strong>{formatCurrency(stats.totalRevenue)}</strong></p>
                            </div>
                            <p className="text-muted mt-4" style={{ fontSize: '0.875rem' }}>
                                หลังจากปิดยอดแล้ว จะไม่สามารถแก้ไขข้อมูลเดือนนี้ได้
                            </p>
                        </div>
                        <div className="modal-footer">
                            <button className="btn btn-secondary" onClick={() => setShowConfirm(false)}>
                                <XCircle size={18} />
                                ยกเลิก
                            </button>
                            <button className="btn btn-success" onClick={handleCloseMonth}>
                                <Send size={18} />
                                ยืนยัน ส่งบิลเลย!
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {/* Hidden print area — compact Thai slip grid (2-up per row) */}
            {showAllInvoices && (
                <div className="print-only-area" ref={printRef}>
                    <div className="print-slip-grid">
                        {monthBills.map(bill => {
                            const room = rooms.find(r => r.id === bill.room_id);
                            const rates = room ? getEffectiveRates(room, config) : null;
                            const roomLang = room?.language || billCustomization?.default_language || 'th';
                            return (
                                <PrintBillSlip
                                    key={bill.id}
                                    bill={bill}
                                    config={config}
                                    billDate={billDate}
                                    effectiveElecRate={rates?.electricityRate}
                                    effectiveWaterConfig={rates?.waterConfig}
                                    billCustomization={billCustomization}
                                    room={room}
                                    language={roomLang}
                                />
                            );
                        })}
                    </div>
                </div>
            )}


            {/* Off-screen MonthlyReport for unconstrained PDF capture (no scroll/clip) */}
            {showMonthlyReport && (
                <div style={{ position: 'fixed', top: '-9999px', left: '-9999px', width: '900px', padding: '2rem', background: '#fff', pointerEvents: 'none', zIndex: -1 }}>
                    <MonthlyReport
                        ref={hiddenReportRef}
                        bills={bills}
                        currentMonth={currentMonth}
                        config={config}
                        billCustomization={billCustomization}
                    />
                </div>
            )}

            {/* Monthly Report Modal */}
            {showMonthlyReport && (
                <div className="modal-overlay" onClick={() => setShowMonthlyReport(false)}>
                    <div className="modal invoice-modal" onClick={e => e.stopPropagation()} style={{ maxWidth: '900px' }}>
                        <div className="modal-header">
                            <h3 className="modal-title" style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}><BarChart3 size={18} /> สรุปรายรับประจำเดือน</h3>
                            <button
                                className="btn btn-outline btn-sm btn-icon"
                                onClick={() => setShowMonthlyReport(false)}
                            >
                                <XCircle size={20} />
                            </button>
                        </div>
                        <div className="modal-body" style={{ maxHeight: '70vh', overflow: 'auto' }}>
                            <MonthlyReport
                                ref={monthlyReportRef}
                                bills={bills}
                                currentMonth={currentMonth}
                                config={config}
                                billCustomization={billCustomization}
                            />
                        </div>
                        <div className="modal-footer">
                            <button className="btn btn-secondary" onClick={() => setShowMonthlyReport(false)}>
                                ปิด
                            </button>
                            <button
                                className="btn btn-outline"
                                onClick={generateMonthlyReportPDF}
                                disabled={isExportingReport}
                            >
                                <Download size={18} />
                                {isExportingReport ? 'กำลังสร้าง PDF...' : 'ดาวน์โหลด PDF'}
                            </button>
                            <button className="btn btn-primary" onClick={() => window.print()}>
                                <Printer size={18} />
                                พิมพ์
                            </button>
                        </div>
                    </div>
                </div>
            )}
            {/* LINE Upgrade Modal — shown when free plan user clicks "ส่งบิลผ่าน LINE" */}
            {showLineUpgradeModal && (
                <div
                    className="modal-overlay"
                    onClick={() => setShowLineUpgradeModal(false)}
                    style={{ zIndex: 600 }}
                >
                    <div
                        className="modal"
                        onClick={e => e.stopPropagation()}
                        style={{
                            maxWidth: '420px',
                            width: '92vw',
                            borderRadius: '20px',
                            overflow: 'hidden',
                            padding: 0,
                            border: 'none',
                        }}
                    >
                        {/* Modal Header — LINE green gradient */}
                        <div style={{
                            background: 'linear-gradient(135deg, #00B900 0%, #00C300 50%, #22A35A 100%)',
                            padding: '2rem 1.75rem 1.5rem',
                            textAlign: 'center',
                            position: 'relative',
                        }}>
                            <button
                                onClick={() => setShowLineUpgradeModal(false)}
                                style={{
                                    position: 'absolute', top: '1rem', right: '1rem',
                                    background: 'rgba(255,255,255,0.2)', border: 'none',
                                    borderRadius: '50%', width: 32, height: 32,
                                    display: 'flex', alignItems: 'center', justifyContent: 'center',
                                    cursor: 'pointer', color: '#fff',
                                }}
                            >
                                <XCircle size={18} />
                            </button>
                            <div style={{
                                width: 72, height: 72, borderRadius: '50%',
                                background: 'rgba(255,255,255,0.2)',
                                display: 'flex', alignItems: 'center', justifyContent: 'center',
                                margin: '0 auto 1rem',
                                boxShadow: '0 4px 20px rgba(0,0,0,0.15)',
                            }}>
                                <MessageCircle size={36} color="#fff" />
                            </div>
                            <h3 style={{ color: '#fff', fontWeight: 800, fontSize: '1.25rem', margin: '0 0 0.375rem' }}>
                                ส่งบิลผ่าน LINE
                            </h3>
                            <p style={{ color: 'rgba(255,255,255,0.85)', fontSize: '0.875rem', margin: 0 }}>
                                ฟีเจอร์สำหรับแพ็กเกจที่ชำระเงินแล้วเท่านั้น
                            </p>
                        </div>

                        {/* Modal Body */}
                        <div style={{ padding: '1.5rem 1.75rem', background: 'var(--color-surface, #fff)' }}>
                            <p style={{ color: 'var(--color-text-muted, #557089)', fontSize: '0.9rem', lineHeight: 1.65, marginBottom: '1.25rem' }}>
                                การส่งบิลอัตโนมัติผ่าน LINE ช่วยให้คุณแจ้งยอดให้ผู้เช่าได้ง่าย ๆ เพียงปลายนิ้ว ไม่ต้องส่งทีละห้อง
                            </p>

                            {/* Feature list */}
                            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.625rem', marginBottom: '1.5rem' }}>
                                {[
                                    'ส่งบิลหาผู้เช่าทุกห้องพร้อมกันในคลิกเดียว',
                                    'แสดงรายละเอียดค่าน้ำ-ไฟ-ค่าห้องในข้อความ LINE',
                                    'ติดตามสถานะ "ส่งแล้ว" ในระบบได้ทันที',
                                ].map((feat, i) => (
                                    <div key={i} style={{ display: 'flex', alignItems: 'flex-start', gap: '0.625rem' }}>
                                        <div style={{
                                            width: 20, height: 20, borderRadius: '50%', flexShrink: 0,
                                            background: 'linear-gradient(135deg, #00B900, #22A35A)',
                                            display: 'flex', alignItems: 'center', justifyContent: 'center',
                                            marginTop: '0.1rem',
                                        }}>
                                            <CheckCircle size={12} color="#fff" />
                                        </div>
                                        <span style={{ fontSize: '0.85rem', color: 'var(--color-text, #102A43)', lineHeight: 1.5 }}>{feat}</span>
                                    </div>
                                ))}
                            </div>

                            {/* Pricing hint */}
                            <div style={{
                                background: 'linear-gradient(135deg, rgba(15, 76, 129,0.08), rgba(232, 116, 12,0.06))',
                                border: '1px solid rgba(15, 76, 129,0.2)',
                                borderRadius: '12px', padding: '0.875rem 1rem',
                                marginBottom: '1.25rem',
                                display: 'flex', alignItems: 'center', gap: '0.625rem',
                            }}>
                                <Zap size={18} color="#0F4C81" style={{ flexShrink: 0 }} />
                                <span style={{ fontSize: '0.8125rem', color: 'var(--color-text, #102A43)', lineHeight: 1.5 }}>
                                    เริ่มต้นเพียง <strong style={{ color: '#0F4C81' }}>฿399/เดือน</strong> สำหรับแพ็กเกจ HorCare
                                </span>
                            </div>

                            {/* Action buttons */}
                            <div style={{ display: 'flex', gap: '0.75rem' }}>
                                <button
                                    className="btn btn-outline"
                                    onClick={() => setShowLineUpgradeModal(false)}
                                    style={{ flex: 1 }}
                                >
                                    ปิด
                                </button>
                                <button
                                    className="btn btn-primary"
                                    onClick={() => {
                                        setShowLineUpgradeModal(false);
                                        onUpgrade?.();
                                    }}
                                    style={{
                                        flex: 2,
                                        background: 'linear-gradient(135deg, #0F4C81, #E8740C)',
                                        border: 'none',
                                        fontWeight: 700,
                                        boxShadow: '0 4px 16px rgba(15, 76, 129,0.35)',
                                    }}
                                >
                                    <Zap size={16} />
                                    ดูแพ็กเกจ
                                </button>
                            </div>
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
}
