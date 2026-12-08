import { useState, useMemo, useEffect } from 'react';
import {
    CheckCircle2, Receipt, Search, Landmark, QrCode, MoreHorizontal,
    Image as ImageIcon, Check, RotateCcw, Loader2, X,
    CalendarDays, User, Banknote, Download, CheckSquare, Square, TriangleAlert, ShieldCheck,
    ChevronLeft, ChevronRight, ExternalLink, Plus,
} from 'lucide-react';
import toast from 'react-hot-toast';
import type { MonthlyBill, Room, DormConfig, PaymentStatus, Fine, PaymentMethod } from '../../types';
import PaymentMethodModal from './PaymentMethodModal';
import { BillReceiptViewer } from '../Documents/BillReceiptViewer';
import { fxNote } from '../../shared/currency';
import BankAccountsModal from './BankAccountsModal';
import ReconciliationModal from './ReconciliationModal';
import { useBankTransactions } from '../../hooks/useBankTransactions';
import { useBuildingPayments } from '../../hooks/useAccountingData';
import BankLogo from './BankLogo';
import SlipChecksPanel from './SlipChecksPanel';
import CollectionReceiptsPanel from './CollectionReceiptsPanel';
import { useBankAccounts } from '../../hooks/useBankAccounts';
import { maskAccountNumber } from '../../shared/banks';
import { PAYMENT_METHOD_LABELS, resolvePaymentMethod, type PaymentRecordFields } from '../../utils/paymentMethods';
import { formatCurrency, getPreviousMonth, getNextMonth } from '../../utils/calculations';
import { getWorkspaceTerms } from '../../utils/workspaceTerminology';
import { logActivity } from '../../utils/auditLog';
import { ref, getDownloadURL } from 'firebase/storage';
import { doc, getDoc, collection, query, onSnapshot, updateDoc } from 'firebase/firestore';
import { apiPost } from '../../utils/api';
import { storage, db, auth } from '../../firebase/config';
import './PaymentsPage.css';

interface PaymentsPageProps {
    bills: MonthlyBill[];
    rooms: Room[];
    config: DormConfig;
    currentMonth: string;             // 'YYYY-MM'
    onMonthChange: (month: string) => void;
    onUpdatePayment: (billId: string, fields: Partial<MonthlyBill>) => Promise<void>;
    uid?: string;
    buildingId?: string;
    /** Open with this status filter (the branch page's ค้างชำระ badge opens on unpaid). */
    initialFilter?: PaymentStatus;
}

const THAI_MONTHS = ['', 'ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.', 'ก.ค.', 'ส.ค.', 'ก.ย.', 'ต.ค.', 'พ.ย.', 'ธ.ค.'];
function monthLabel(m: string): string {
    const [y, mo] = m.split('-');
    return `${THAI_MONTHS[parseInt(mo)]} ${parseInt(y) + 543}`;
}

const CHANNEL_ICONS: Record<PaymentMethod, React.ElementType> = {
    bank_transfer: Landmark,
    cash: Banknote,
    qr_gateway: QrCode,
    other: MoreHorizontal,
};

const DISPLAY_METHODS: PaymentMethod[] = ['bank_transfer', 'cash', 'qr_gateway', 'other'];

type FilterKey = 'all' | PaymentStatus;

type PayableItem = {
    id: string;
    type: 'bill' | 'fine';
    room_number: string;
    room_id: string;
    month: string;
    total_amount: number;
    payment_status: PaymentStatus;
    slip_submitted_at?: string;
    slip_ref?: string;
    slip_amount?: number;
    slip_sender?: string;
    verify_note?: string;
    slip_image?: boolean;
    slip_path?: string;
    paid_at?: string;
    payment_method?: PaymentMethod;
    paid_amount?: number;
    received_by?: string;
    transaction_ref?: string;
    verification_status?: MonthlyBill['verification_status'];
    paid_method?: 'auto' | 'manual';
    bank_account_id?: string;
    bank_account?: string;
    slip_receiver_name?: string;
    slip_receiver_account?: string;
    slip_datetime?: string;
    slip_account_id?: string;
    slip_checks?: MonthlyBill['slip_checks'];
    title: string;
    originalBill?: MonthlyBill;
    originalFine?: Fine;
};

function formatShortTime(iso?: string): string | null {
    if (!iso) return null;
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return null;
    return d.toLocaleString('th-TH', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
}

function billBreakdownText(b?: MonthlyBill): string | null {
    if (!b) return null;
    const parts: string[] = [];
    if (b.room_rent > 0) parts.push(`ค่าเช่า ฿${b.room_rent.toLocaleString()}`);
    if (b.elec_bill > 0) parts.push(`ไฟ ฿${b.elec_bill.toLocaleString()}`);
    const water = (b.water_bill ?? 0) + (b.water_flat_amount ?? 0) + (b.water_excess_amount ?? 0);
    if (water > 0) parts.push(`น้ำ ฿${water.toLocaleString()}`);
    if ((b.common_fee ?? 0) > 0) parts.push(`ส่วนกลาง ฿${b.common_fee.toLocaleString()}`);
    return parts.length > 0 ? parts.join(' · ') : null;
}

export default function PaymentsPage({
    bills, rooms, config, currentMonth, onMonthChange, onUpdatePayment, uid, buildingId, initialFilter,
}: PaymentsPageProps) {
    const terms = getWorkspaceTerms(config.building_type);
    const unitLabel = terms.unitName;
    const [fines, setFines] = useState<Fine[]>([]);

    useEffect(() => {
        if (!uid || !buildingId) return;
        const q = query(collection(db, `users/${uid}/buildings/${buildingId}/fines`));
        const unsub = onSnapshot(q, snap => {
            setFines(snap.docs.map(d => ({ ...d.data(), id: d.id } as Fine)));
        });
        return unsub;
    }, [uid, buildingId]);

    const [filter, setFilter] = useState<FilterKey>(initialFilter ?? 'all');
    const [methodFilter, setMethodFilter] = useState<'all' | PaymentMethod>('all');
    const [payModal, setPayModal] = useState<PayableItem[] | null>(null);
    const [receiptBill, setReceiptBill] = useState<MonthlyBill | null>(null);
    const [search, setSearch] = useState('');
    const [processingId, setProcessingId] = useState<string | null>(null);
    const [undoConfirmId, setUndoConfirmId] = useState<string | null>(null);
    const [slipView, setSlipView] = useState<{ url?: string; loading: boolean; error?: string; item: PayableItem } | null>(null);
    const [selected, setSelected] = useState<Set<string>>(new Set());
    const [bulkProcessing, setBulkProcessing] = useState(false);
    const [showAccounts, setShowAccounts] = useState(false);
    const [showRecon, setShowRecon] = useState(false);
    const [showAllArrears, setShowAllArrears] = useState(false);

    const { accounts, activeAccounts, loading: accountsLoading } = useBankAccounts(uid ?? null, buildingId ?? null);
    const { transactions: bankTxs, loading: bankTxsLoading } = useBankTransactions(uid ?? null, buildingId ?? null);
    const { payments: recordedPayments } = useBuildingPayments(uid ?? null, buildingId ?? null);
    const reconPending = bankTxs.filter(t => t.status !== 'reconciled').length;
    const accountById = useMemo(() => new Map(accounts.map(a => [a.id, a])), [accounts]);
    const canManageAccounts = !!uid && auth.currentUser?.uid === uid;

    const dormName = config.bill_customization?.dorm_name || terms.facilityType || 'หอพัก';

    const monthItems = useMemo(() => {
        const items: PayableItem[] = [];
        const list = bills.filter(b => b.month === currentMonth && b.is_saved);
        list.forEach(b => items.push({
            id: b.id, type: 'bill', room_number: b.room_number, room_id: b.room_id, month: b.month,
            total_amount: b.total_bill, payment_status: b.payment_status || 'unpaid',
            slip_submitted_at: b.slip_submitted_at, slip_ref: b.slip_ref, slip_amount: b.slip_amount,
            slip_sender: b.slip_sender, verify_note: b.verify_note, slip_image: b.slip_image, slip_path: b.slip_path,
            paid_at: b.paid_at, payment_method: b.payment_method, paid_amount: b.paid_amount, received_by: b.received_by,
            transaction_ref: b.transaction_ref, verification_status: b.verification_status, paid_method: b.paid_method,
            bank_account_id: b.bank_account_id, bank_account: b.bank_account,
            slip_receiver_name: b.slip_receiver_name, slip_receiver_account: b.slip_receiver_account, slip_datetime: b.slip_datetime,
            slip_account_id: b.slip_account_id, slip_checks: b.slip_checks,
            title: `ค่าเช่ารอบ ${monthLabel(b.month)}`, originalBill: b,
        }));

        const fineList = fines.filter(f => f.date.startsWith(currentMonth));
        fineList.forEach(f => items.push({
            id: f.id, type: 'fine', room_number: f.room_number, room_id: f.room_id, month: f.date.substring(0, 7),
            total_amount: f.amount, payment_status: f.status || 'unpaid',
            slip_submitted_at: f.slip_submitted_at, slip_ref: f.slip_ref, slip_amount: f.slip_amount,
            slip_sender: f.slip_sender, verify_note: f.verify_note, slip_image: f.slip_image,
            paid_at: f.paid_at, payment_method: f.payment_method, paid_amount: f.paid_amount, received_by: f.received_by,
            transaction_ref: f.transaction_ref, verification_status: f.verification_status, paid_method: f.paid_method,
            bank_account_id: f.bank_account_id, bank_account: f.bank_account,
            slip_receiver_name: f.slip_receiver_name, slip_receiver_account: f.slip_receiver_account, slip_datetime: f.slip_datetime,
            slip_account_id: f.slip_account_id, slip_checks: f.slip_checks,
            title: `ค่าปรับ · ${f.reason}`, originalFine: f,
        }));

        const orderOf = new Map(rooms.map((r, i) => [r.id, i]));
        return items.sort((a, b) =>
            (orderOf.get(a.room_id) ?? 999) - (orderOf.get(b.room_id) ?? 999) ||
            a.room_number.localeCompare(b.room_number, undefined, { numeric: true }) ||
            a.type.localeCompare(b.type)
        );
    }, [bills, fines, rooms, currentMonth]);

    const stats = useMemo(() => {
        let paid = 0, pending = 0, unpaid = 0, collected = 0, pendingAmt = 0, unpaidAmt = 0, expected = 0;
        for (const b of monthItems) {
            expected += b.total_amount;
            const s = b.payment_status;
            if (s === 'paid') {
                paid++;
                collected += b.paid_amount ?? b.total_amount;
            } else if (s === 'pending') {
                pending++;
                pendingAmt += b.total_amount;
            } else {
                unpaid++;
                unpaidAmt += b.total_amount;
            }
        }
        const rate = expected > 0 ? Math.min(100, Math.round((collected / expected) * 100)) : 0;
        return { paid, pending, unpaid, collected, pendingAmt, unpaidAmt, expected, rate, total: monthItems.length };
    }, [monthItems]);

    const methodTotals = useMemo(() => {
        const totals: Record<PaymentMethod, { amount: number; count: number }> = {
            cash: { amount: 0, count: 0 }, bank_transfer: { amount: 0, count: 0 },
            qr_gateway: { amount: 0, count: 0 }, other: { amount: 0, count: 0 },
        };
        for (const b of monthItems) {
            if (b.payment_status !== 'paid') continue;
            const m = resolvePaymentMethod(b);
            totals[m].amount += b.paid_amount ?? b.total_amount;
            totals[m].count++;
        }
        return totals;
    }, [monthItems]);

    const accountTotals = useMemo(() => {
        const map = new Map<string, { key: string; short: string | null; label: string; amount: number; count: number }>();
        for (const b of monthItems) {
            if (b.payment_status !== 'paid' || resolvePaymentMethod(b) !== 'bank_transfer') continue;
            const acc = b.bank_account_id ? accountById.get(b.bank_account_id) : undefined;
            const key = acc?.id ?? (b.bank_account ? `text:${b.bank_account}` : 'unspecified');
            const row = map.get(key) ?? {
                key, short: acc?.bank_short ?? null,
                label: acc ? `${acc.nickname || acc.bank_short} · ${maskAccountNumber(acc.account_number).slice(-4)}` : (b.bank_account || 'ไม่ระบุบัญชี'),
                amount: 0, count: 0,
            };
            row.amount += b.paid_amount ?? b.total_amount;
            row.count++;
            map.set(key, row);
        }
        return [...map.values()].sort((a, b) => b.amount - a.amount);
    }, [monthItems, accountById]);

    const filtered = useMemo(() => {
        const q = search.trim().toLowerCase();
        return monthItems.filter(b => {
            if (filter !== 'all' && b.payment_status !== filter) return false;
            if (methodFilter !== 'all' && (b.payment_status !== 'paid' || resolvePaymentMethod(b) !== methodFilter)) return false;
            if (q) {
                const hay = [b.room_number, b.title, b.slip_sender, b.transaction_ref, b.slip_ref, b.received_by]
                    .filter(Boolean)
                    .join(' ')
                    .toLowerCase();
                if (!hay.includes(q)) return false;
            }
            return true;
        });
    }, [monthItems, filter, methodFilter, search]);

    const overdueItems = useMemo(() => {
        const items: PayableItem[] = [];
        bills.filter(b => b.is_saved && b.month < currentMonth && (b.payment_status || 'unpaid') !== 'paid').forEach(b => {
            items.push({ id: b.id, type: 'bill', room_number: b.room_number, room_id: b.room_id, month: b.month, total_amount: b.total_bill, payment_status: b.payment_status || 'unpaid', title: 'บิลค่าเช่า' });
        });
        fines.filter(f => f.date.substring(0, 7) < currentMonth && (f.status || 'unpaid') !== 'paid').forEach(f => {
            items.push({ id: f.id, type: 'fine', room_number: f.room_number, room_id: f.room_id, month: f.date.substring(0, 7), total_amount: f.amount, payment_status: f.status || 'unpaid', title: 'ค่าปรับ: ' + f.reason });
        });
        return items.sort((a, b) => a.month.localeCompare(b.month) || a.room_number.localeCompare(b.room_number, undefined, { numeric: true }));
    }, [bills, fines, currentMonth]);

    const overdueTotal = useMemo(() => overdueItems.reduce((s, i) => s + i.total_amount, 0), [overdueItems]);

    const selectableItems = filtered.filter(b => b.payment_status !== 'paid');
    const allSelected = selectableItems.length > 0 && selectableItems.every(b => selected.has(b.id));
    const selectedItems = useMemo(
        () => [...selected].map(id => monthItems.find(x => x.id === id)).filter((x): x is PayableItem => !!x && x.payment_status !== 'paid'),
        [selected, monthItems]
    );
    const selectedTotal = useMemo(() => selectedItems.reduce((s, i) => s + i.total_amount, 0), [selectedItems]);

    const toggleSelectAll = () => {
        if (allSelected) setSelected(new Set());
        else setSelected(new Set(selectableItems.map(b => b.id)));
    };
    const toggleSelect = (id: string) => {
        setSelected(prev => {
            const next = new Set(prev);
            if (next.has(id)) next.delete(id); else next.add(id);
            return next;
        });
    };

    const bulkConfirmPaid = () => {
        if (selectedItems.length > 0) setPayModal(selectedItems);
    };

    const applyPayment = async (items: PayableItem[], fields: PaymentRecordFields) => {
        const bulk = items.length > 1;
        setBulkProcessing(bulk);
        if (!bulk) setProcessingId(items[0].id);
        try {
            await Promise.all(items.map(async item => {
                const record = { ...fields, paid_amount: fields.paid_amount ?? item.total_amount };
                if (item.type === 'bill') {
                    await onUpdatePayment(item.id, { ...record, payment_status: 'paid' });
                    void notifyTenantPaid(item.originalBill!);
                } else {
                    await updateDoc(doc(db, `users/${uid}/buildings/${buildingId}/fines/${item.id}`), { ...record, status: 'paid' });
                    logActivity({
                        action: 'PAYMENT_MODIFY', resourceType: 'payment', resourceId: item.id,
                        resourceLabel: `Room ${item.room_number} ${item.title}`,
                        before: { status: item.payment_status },
                        after: { status: 'paid', payment_method: record.payment_method, paid_amount: record.paid_amount },
                    });
                }
            }));
            if (uid && buildingId) void apiPost('auto-post', { owner_uid: uid, building_id: buildingId }).catch(() => undefined);
            setSelected(new Set());
            setPayModal(null);
            setSlipView(null);
            toast.success(bulk ? `บันทึกรับชำระเรียบร้อย ${items.length} รายการ` : `บันทึกรับชำระ${unitLabel} ${items[0].room_number} เรียบร้อยแล้ว`);
        } finally {
            setBulkProcessing(false);
            setProcessingId(null);
        }
    };

    const exportCSV = () => {
        const THAI_STATUS: Record<PaymentStatus, string> = { paid: 'ชำระแล้ว', pending: 'รอตรวจสลิป', unpaid: 'ค้างชำระ' };
        const rows = [
            ['เดือน', unitLabel, 'ประเภท', 'รายการ', 'ค่าไฟ (หน่วย)', 'ค่าไฟ (บาท)', 'ค่าน้ำ (หน่วย)', 'ค่าน้ำ (บาท)', 'ค่าเช่า (บาท)', 'ค่าส่วนกลาง (บาท)', 'รวม (บาท)', 'สถานะ', 'ยอดสลิป', 'วันที่ชำระ', 'วิธีชำระเงิน', 'ยอดที่รับ', 'ผู้รับเงิน', 'เลขอ้างอิง'],
            ...monthItems.map(b => [
                monthLabel(b.month),
                b.room_number,
                b.type === 'bill' ? 'บิลรายเดือน' : 'ค่าปรับ',
                b.title,
                b.type === 'bill' ? b.originalBill?.elec_units : '',
                b.type === 'bill' ? b.originalBill?.elec_bill : '',
                b.type === 'bill' ? b.originalBill?.water_units : '',
                b.type === 'bill' ? b.originalBill?.water_bill : '',
                b.type === 'bill' ? b.originalBill?.room_rent : '',
                b.type === 'bill' ? (b.originalBill?.common_fee || 0) : '',
                b.total_amount,
                THAI_STATUS[b.payment_status],
                b.slip_amount ?? '',
                b.paid_at ? new Date(b.paid_at).toLocaleDateString('th-TH') : '',
                b.payment_status === 'paid' ? PAYMENT_METHOD_LABELS[resolvePaymentMethod(b)] : '',
                b.payment_status === 'paid' ? (b.paid_amount ?? b.total_amount) : '',
                b.received_by ?? '',
                b.transaction_ref ?? b.slip_ref ?? '',
            ]),
        ];
        const csv = rows.map(r => r.map(v => `"${String(v ?? '').replace(/"/g, '""')}"`).join(',')).join('\n');
        const blob = new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8' });
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = `payments_${currentMonth}_${dormName}.csv`;
        a.click();
        logActivity({ action: 'EXPORT', resourceType: 'payment', resourceLabel: `Payments ${currentMonth}`, note: `${monthItems.length} rows` });
    };

    const notifyTenantPaid = async (b: MonthlyBill) => {
        if (!uid || !buildingId) return;
        try {
            const token = await auth.currentUser?.getIdToken();
            if (!token) return;
            await fetch('/api/notify-payment', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
                body: JSON.stringify({ owner_uid: uid, building_id: buildingId, bill_id: b.id }),
            });
        } catch (err) {
            console.warn('notify-payment failed:', err);
        }
    };

    const confirmPaid = (item: PayableItem) => {
        setUndoConfirmId(null);
        setPayModal([item]);
    };

    const undoPaid = async (item: PayableItem) => {
        setUndoConfirmId(null);
        setProcessingId(item.id);
        try {
            const status = item.slip_submitted_at ? 'pending' : 'unpaid';
            if (item.type === 'bill') {
                await onUpdatePayment(item.id, { payment_status: status, paid_at: '', paid_method: 'manual' });
            } else {
                await updateDoc(doc(db, `users/${uid}/buildings/${buildingId}/fines/${item.id}`), { status, paid_at: '', paid_method: 'manual' });
                logActivity({
                    action: 'PAYMENT_MODIFY', resourceType: 'payment', resourceId: item.id,
                    resourceLabel: `Room ${item.room_number} ${item.title}`,
                    before: { status: 'paid', payment_method: item.payment_method }, after: { status }, note: 'undo paid',
                });
            }
            toast.success(`ยกเลิกสถานะการรับชำระ${unitLabel} ${item.room_number} แล้ว`);
        } finally {
            setProcessingId(null);
        }
    };

    const openSlip = async (item: PayableItem) => {
        if (!item.slip_image && !item.slip_path) return;
        setSlipView({ loading: true, item });
        try {
            if (item.slip_image && uid && buildingId) {
                const snap = await getDoc(doc(db, `users/${uid}/buildings/${buildingId}/slip_images/${item.id}`));
                const url = snap.data()?.data_url as string | undefined;
                if (url) { setSlipView({ url, loading: false, item }); return; }
            }
            if (item.slip_path) {
                const url = await getDownloadURL(ref(storage, item.slip_path));
                setSlipView({ url, loading: false, item });
                return;
            }
            setSlipView({ loading: false, error: 'ไม่พบรูปสลิปในระบบ', item });
        } catch {
            setSlipView({ loading: false, error: 'ไม่สามารถโหลดรูปสลิปได้', item });
        }
    };

    const filterTabs: { key: FilterKey; label: string; count: number }[] = [
        { key: 'all', label: 'ทั้งหมด', count: stats.total },
        { key: 'pending', label: 'รอตรวจสลิป', count: stats.pending },
        { key: 'unpaid', label: 'ค้างชำระ', count: stats.unpaid },
        { key: 'paid', label: 'ชำระแล้ว', count: stats.paid },
    ];

    return (
        <div className="pay-page">
            {/* ── Ledger Header ── */}
            <header className="pay-head">
                <div>
                    <h1 className="pay-title">การรับชำระเงิน</h1>
                    <p className="pay-subtitle">
                        {dormName} · งวดประจำเดือน {monthLabel(currentMonth)}
                    </p>
                </div>

                <div className="pay-head-actions">
                    <div className="pay-month-stepper" role="group" aria-label="เลือกรอบเดือน">
                        <button
                            type="button"
                            className="pay-month-step"
                            onClick={() => onMonthChange(getPreviousMonth(currentMonth))}
                            aria-label="เดือนก่อนหน้า"
                            title="เดือนก่อนหน้า"
                        >
                            <ChevronLeft size={16} />
                        </button>
                        <label
                            className="pay-month-field"
                            title="คลิกเพื่อเลือกรอบเดือน"
                            onClick={e => {
                                const inp = e.currentTarget.querySelector('input');
                                if (inp && 'showPicker' in inp) {
                                    try { (inp as HTMLInputElement & { showPicker: () => void }).showPicker(); } catch { /* fallback to native click */ }
                                }
                            }}
                        >
                            <CalendarDays size={14} color="var(--color-gray-500, #557089)" />
                            <span>{monthLabel(currentMonth)}</span>
                            <input
                                type="month"
                                value={currentMonth}
                                onChange={e => e.target.value && onMonthChange(e.target.value)}
                                aria-label="รอบเดือน"
                            />
                        </label>
                        <button
                            type="button"
                            className="pay-month-step"
                            onClick={() => onMonthChange(getNextMonth(currentMonth))}
                            aria-label="เดือนถัดไป"
                            title="เดือนถัดไป"
                        >
                            <ChevronRight size={16} />
                        </button>
                    </div>

                    <button
                        type="button"
                        className="btn btn-outline btn-sm"
                        onClick={() => setShowAccounts(true)}
                        title="จัดการบัญชีธนาคารและพร้อมเพย์สำหรับรับเงิน"
                    >
                        <Landmark size={15} /> บัญชีรับเงิน{activeAccounts.length > 0 ? ` (${activeAccounts.length})` : ''}
                    </button>

                    <button
                        type="button"
                        className="btn btn-outline btn-sm"
                        onClick={() => setShowRecon(true)}
                        title="กระทบยอดสลิปกับรายการเดินบัญชีธนาคาร"
                    >
                        <ShieldCheck size={15} /> กระทบยอดบัญชี
                        {reconPending > 0 && <span className="pay-btn-dot" aria-hidden />}
                        {reconPending > 0 ? ` (${reconPending})` : ''}
                    </button>

                    {monthItems.length > 0 && (
                        <button
                            type="button"
                            className="btn btn-outline btn-sm"
                            onClick={exportCSV}
                            title="ดาวน์โหลดรายงานการรับชำระเงินเป็นไฟล์ CSV"
                        >
                            <Download size={15} /> ส่งออก CSV
                        </button>
                    )}
                </div>
            </header>

            {/* ── POS / On-site Receipts (shown automatically for properties using daily/stall collections) ── */}
            {uid && buildingId && <CollectionReceiptsPanel ownerUid={uid} buildingId={buildingId} month={currentMonth} accounts={accounts} />}

            {/* ── Prior-Month Arrears Alert ── */}
            {overdueItems.length > 0 && (
                <section className="pay-arrears" aria-label="ยอดค้างชำระจากงวดก่อน">
                    <div style={{ flex: 1, minWidth: 240 }}>
                        <div className="pay-arrears-title" style={{ justifyContent: 'space-between', flexWrap: 'wrap' }}>
                            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                                <TriangleAlert size={16} color="var(--color-danger, #C62828)" />
                                <span>ยอดค้างสะสมจากงวดก่อน {overdueItems.length} รายการ · รวม {formatCurrency(overdueTotal)}</span>
                            </span>
                            {overdueItems.length > 5 && (
                                <button
                                    type="button"
                                    className="link-btn"
                                    onClick={() => setShowAllArrears(v => !v)}
                                    style={{ minHeight: 24, padding: '2px 6px', fontSize: '0.75rem' }}
                                >
                                    {showAllArrears ? 'ย่อรายการ' : `ดูทั้งหมด (+${overdueItems.length - 5} รายการ)`}
                                </button>
                            )}
                        </div>
                        <div className="pay-arrears-chips">
                            {(showAllArrears ? overdueItems : overdueItems.slice(0, 5)).map(b => (
                                <button
                                    key={b.id}
                                    type="button"
                                    className="pay-arrears-chip"
                                    onClick={() => { setFilter('unpaid'); onMonthChange(b.month); }}
                                    title={`คลิกเพื่อเปิดดูงวด ${monthLabel(b.month)}`}
                                >
                                    <span>{unitLabel} {b.room_number}</span>
                                    <span style={{ color: 'var(--color-gray-400, #8FA3B8)' }}>·</span>
                                    <span>{b.type === 'fine' ? 'ค่าปรับ' : monthLabel(b.month)}</span>
                                    <strong>{formatCurrency(b.total_amount)}</strong>
                                </button>
                            ))}
                        </div>
                    </div>
                </section>
            )}

            {/* ── Calm Ledger Summary Grid (8 + 4) ── */}
            <div className="pay-overview-grid">
                {/* Left: Hero Collection Progress + Cycle Bar + Hairline Figures */}
                <section className="pay-panel pay-span-8" aria-labelledby="pay-summary-heading">
                    <div className="pay-panel-head">
                        <h2 id="pay-summary-heading" className="pay-panel-title">สรุปยอดรับชำระประจำงวด</h2>
                        <span className="pay-panel-meta">{stats.total} รายการทั้งหมด</span>
                    </div>

                    <div className="pay-hero-row">
                        <div className="pay-hero-main">
                            <span className="pay-hero-label">รับชำระแล้วสุทธิ</span>
                            <span className="pay-hero-value">{formatCurrency(stats.collected)}</span>
                            <span className="pay-hero-sub">
                                {stats.total > 0 ? (
                                    <>จากยอดเรียกเก็บรวม {formatCurrency(stats.expected)} · <strong>{stats.rate}%</strong></>
                                ) : (
                                    <>ยังไม่มีบิลที่ออกในรอบเดือนนี้</>
                                )}
                            </span>
                        </div>
                        {stats.pending > 0 && (
                            <button
                                type="button"
                                className="btn btn-secondary btn-sm"
                                onClick={() => setFilter(filter === 'pending' ? 'all' : 'pending')}
                                style={{ borderColor: 'var(--status-pending, #F59E2E)' }}
                            >
                                <span className="pay-btn-dot" aria-hidden /> รอตรวจสลิป {stats.pending} รายการ
                            </button>
                        )}
                    </div>

                    <div
                        className="cycle-bar"
                        role="img"
                        aria-label={`ชำระแล้ว ${formatCurrency(stats.collected)}, รอตรวจสลิป ${formatCurrency(stats.pendingAmt)}, ค้างชำระ ${formatCurrency(stats.unpaidAmt)}`}
                    >
                        {stats.expected > 0 ? (
                            <>
                                {stats.collected > 0 && <span className="cycle-seg paid" style={{ flexGrow: stats.collected }} />}
                                {stats.pendingAmt > 0 && <span className="cycle-seg pending" style={{ flexGrow: stats.pendingAmt }} />}
                                {stats.unpaidAmt > 0 && <span className="cycle-seg unpaid" style={{ flexGrow: stats.unpaidAmt }} />}
                            </>
                        ) : (
                            <span className="cycle-seg empty" style={{ flexGrow: 1 }} />
                        )}
                    </div>

                    <div className="pay-figures">
                        <button
                            type="button"
                            className={`pay-fig-cell ${filter === 'paid' ? 'is-active' : ''}`}
                            onClick={() => setFilter(filter === 'paid' ? 'all' : 'paid')}
                        >
                            <span className="pay-fig-head">
                                <span className="status-dot paid" aria-hidden /> ชำระแล้ว
                            </span>
                            <span className="pay-fig-val">{formatCurrency(stats.collected)}</span>
                            <span className="pay-fig-sub">{stats.paid} รายการ</span>
                        </button>

                        <button
                            type="button"
                            className={`pay-fig-cell ${filter === 'pending' ? 'is-active' : ''}`}
                            onClick={() => setFilter(filter === 'pending' ? 'all' : 'pending')}
                        >
                            <span className="pay-fig-head">
                                <span className="status-dot pending" aria-hidden /> รอตรวจสลิป
                            </span>
                            <span className="pay-fig-val">{formatCurrency(stats.pendingAmt)}</span>
                            <span className="pay-fig-sub">{stats.pending} รายการ</span>
                        </button>

                        <button
                            type="button"
                            className={`pay-fig-cell ${filter === 'unpaid' ? 'is-active' : ''}`}
                            onClick={() => setFilter(filter === 'unpaid' ? 'all' : 'unpaid')}
                        >
                            <span className="pay-fig-head">
                                <span className="status-dot unpaid" aria-hidden /> ค้างชำระงวดนี้
                            </span>
                            <span className="pay-fig-val">{formatCurrency(stats.unpaidAmt)}</span>
                            <span className="pay-fig-sub">{stats.unpaid} รายการ</span>
                        </button>
                    </div>
                </section>

                {/* Right: Channels & Receiving Accounts Breakdown */}
                <section className="pay-panel pay-span-4" aria-labelledby="pay-channels-heading">
                    <div className="pay-panel-head">
                        <h2 id="pay-channels-heading" className="pay-panel-title">ช่องทางรับเงิน</h2>
                        {methodFilter !== 'all' ? (
                            <button type="button" className="link-btn" onClick={() => setMethodFilter('all')}>
                                ล้างตัวกรอง <X size={13} />
                            </button>
                        ) : (
                            <button type="button" className="link-btn" onClick={() => setShowAccounts(true)}>
                                บัญชีรับเงิน <ChevronRight size={14} />
                            </button>
                        )}
                    </div>

                    <ul className="pay-channel-list">
                        {DISPLAY_METHODS.map(m => {
                            const Icon = CHANNEL_ICONS[m];
                            const active = methodFilter === m;
                            const row = methodTotals[m];
                            if (m === 'qr_gateway' && row.count === 0 && !active) return null;
                            if (m === 'other' && row.count === 0 && !active) return null;
                            return (
                                <li key={m}>
                                    <button
                                        type="button"
                                        className={`pay-channel-row ${active ? 'is-active' : ''}`}
                                        aria-pressed={active}
                                        onClick={() => {
                                            setMethodFilter(active ? 'all' : m);
                                            if (!active) setFilter('paid');
                                        }}
                                    >
                                        <span className="pay-channel-icon"><Icon size={15} /></span>
                                        <span>{PAYMENT_METHOD_LABELS[m]}</span>
                                        <span className="pay-channel-count">{row.count} รายการ</span>
                                        <span className="pay-channel-amt">{formatCurrency(row.amount)}</span>
                                    </button>
                                </li>
                            );
                        })}
                    </ul>

                    <div className="pay-bank-sublist">
                        <div className="pay-bank-subhead">
                            <span>บัญชีธนาคารที่รับโอน</span>
                            {activeAccounts.length === 0 && canManageAccounts && (
                                <button type="button" className="link-btn" onClick={() => setShowAccounts(true)} style={{ minHeight: 24, padding: '2px 6px', fontSize: '0.75rem' }}>
                                    <Plus size={12} /> เพิ่มบัญชี
                                </button>
                            )}
                        </div>
                        {accountTotals.length > 0 ? (
                            accountTotals.map(r => (
                                <div key={r.key} className="pay-bank-item">
                                    <BankLogo short={r.short} size={22} />
                                    <span className="pay-bank-name" title={r.label}>{r.label}</span>
                                    <span className="pay-channel-count">{r.count}</span>
                                    <span className="pay-bank-amt">{formatCurrency(r.amount)}</span>
                                </div>
                            ))
                        ) : activeAccounts.length > 0 ? (
                            activeAccounts.slice(0, 2).map(acc => (
                                <div key={acc.id} className="pay-bank-item">
                                    <BankLogo short={acc.bank_short} size={22} />
                                    <span className="pay-bank-name">{acc.nickname || acc.bank_short} · {maskAccountNumber(acc.account_number).slice(-4)}</span>
                                    <span className="pay-bank-amt" style={{ color: 'var(--color-gray-400, #8FA3B8)', fontWeight: 400 }}>฿0</span>
                                </div>
                            ))
                        ) : (
                            <div style={{ fontSize: '0.8125rem', color: 'var(--color-gray-500, #557089)', lineHeight: 1.5 }}>
                                ยังไม่ได้ผูกบัญชีรับเงิน — เพิ่มเลขบัญชี/พร้อมเพย์เพื่อตรวจสลิปอัตโนมัติ
                            </div>
                        )}
                    </div>
                </section>
            </div>

            {/* ── Main Financial Ledger Table Panel ── */}
            <section className="pay-ledger-panel" aria-label="ทะเบียนรายการรับชำระเงิน">
                <div className="pay-toolbar">
                    <div className="pay-toolbar-left">
                        <div className="seg" role="tablist" aria-label="กรองตามสถานะการชำระ">
                            {filterTabs.map(t => (
                                <button
                                    key={t.key}
                                    type="button"
                                    role="tab"
                                    aria-selected={filter === t.key}
                                    className={`seg-item ${filter === t.key ? 'active' : ''}`}
                                    onClick={() => setFilter(t.key)}
                                >
                                    {t.key === 'pending' && t.count > 0 && <span className="pay-btn-dot" aria-hidden />}
                                    <span>{t.label}</span>
                                    <span style={{ opacity: 0.65, fontVariantNumeric: 'tabular-nums', marginLeft: 3 }}>({t.count})</span>
                                </button>
                            ))}
                        </div>

                        {methodFilter !== 'all' && (
                            <button
                                type="button"
                                className="btn btn-secondary btn-sm"
                                onClick={() => setMethodFilter('all')}
                                style={{ height: 34, fontSize: '0.75rem' }}
                            >
                                ช่องทาง: {PAYMENT_METHOD_LABELS[methodFilter]} <X size={13} />
                            </button>
                        )}
                    </div>

                    <div className="pay-search">
                        <Search size={15} />
                        <input
                            type="text"
                            placeholder={`ค้นหาเลข${unitLabel}, ชื่อผู้โอน, เลขอ้างอิง...`}
                            value={search}
                            onChange={e => setSearch(e.target.value)}
                            aria-label="ค้นหารายการชำระเงิน"
                        />
                        {search && (
                            <button type="button" className="pay-search-clear" onClick={() => setSearch('')} aria-label="ล้างคำค้นหา">
                                <X size={14} />
                            </button>
                        )}
                    </div>
                </div>

                {/* Contextual Bulk Selection Bar */}
                {selectedItems.length > 0 && (
                    <div className="pay-bulk-bar">
                        <div className="pay-bulk-info">
                            <button
                                type="button"
                                className="pay-check-btn is-on"
                                onClick={toggleSelectAll}
                                title={allSelected ? 'ยกเลิกเลือกทั้งหมด' : 'เลือกทั้งหมดในหน้านี้'}
                            >
                                <CheckSquare size={17} />
                            </button>
                            <span>
                                เลือกแล้ว <strong>{selectedItems.length} รายการ</strong> · ยอดรวม <strong>{formatCurrency(selectedTotal)}</strong>
                            </span>
                            <button type="button" className="link-btn" onClick={() => setSelected(new Set())} style={{ fontSize: '0.75rem', minHeight: 26 }}>
                                ยกเลิกที่เลือก
                            </button>
                        </div>
                        <button
                            type="button"
                            className="pay-btn-confirm is-approve"
                            onClick={bulkConfirmPaid}
                            disabled={bulkProcessing}
                        >
                            {bulkProcessing ? <Loader2 size={14} className="spin" /> : <Check size={14} />}
                            บันทึกรับเงิน ({selectedItems.length} รายการ)
                        </button>
                    </div>
                )}

                {monthItems.length === 0 ? (
                    <div style={{ padding: '3.25rem 1.5rem', textAlign: 'center', color: 'var(--color-gray-500, #557089)' }}>
                        <Receipt size={34} style={{ margin: '0 auto 0.625rem', opacity: 0.45 }} />
                        <div style={{ fontWeight: 600, color: 'var(--color-gray-800, #1A3350)', marginBottom: 4 }}>
                            ยังไม่มีรายการเรียกเก็บในงวด {monthLabel(currentMonth)}
                        </div>
                        <div style={{ fontSize: '0.8125rem' }}>
                            เมื่อบันทึกมิเตอร์หรือออกบิลประจำเดือนแล้ว รายการรับชำระเงินจะแสดงในทะเบียนนี้โดยอัตโนมัติ
                        </div>
                    </div>
                ) : filtered.length === 0 ? (
                    <div style={{ padding: '2.5rem 1.5rem', textAlign: 'center', color: 'var(--color-gray-500, #557089)', fontSize: '0.875rem' }}>
                        ไม่พบรายการที่ตรงกับตัวกรองในขณะนี้
                    </div>
                ) : (
                    <table className="pay-table">
                        <thead>
                            <tr>
                                <th className="is-check">
                                    {selectableItems.length > 0 && (
                                        <button
                                            type="button"
                                            className={`pay-check-btn ${allSelected ? 'is-on' : ''}`}
                                            onClick={toggleSelectAll}
                                            aria-label={allSelected ? 'ยกเลิกเลือกทั้งหมด' : 'เลือกรายการค้างชำระทั้งหมด'}
                                            title={allSelected ? 'ยกเลิกเลือกทั้งหมด' : 'เลือกรายการค้างชำระทั้งหมด'}
                                        >
                                            {allSelected ? <CheckSquare size={16} /> : <Square size={16} />}
                                        </button>
                                    )}
                                </th>
                                <th>{unitLabel} / รายการ</th>
                                <th>ช่องทางและหลักฐานการชำระ</th>
                                <th>สถานะ</th>
                                <th className="is-right">ยอดเรียกเก็บ</th>
                                <th className="is-right">การจัดการ</th>
                            </tr>
                        </thead>
                        <tbody>
                            {filtered.map(b => {
                                const s = b.payment_status;
                                const busy = processingId === b.id;
                                const isSelectable = s !== 'paid';
                                const isSelected = selected.has(b.id);
                                const breakdown = b.type === 'bill' ? billBreakdownText(b.originalBill) : null;
                                const method = resolvePaymentMethod(b);
                                const acc = b.bank_account_id ? accountById.get(b.bank_account_id) : undefined;
                                const hasSlip = Boolean(b.slip_image || b.slip_path);
                                const paidTime = formatShortTime(b.paid_at || b.slip_submitted_at);

                                return (
                                    <tr
                                        key={b.id}
                                        className={`${isSelected ? 'is-selected' : ''} ${s === 'pending' ? 'is-pending' : ''}`.trim()}
                                    >
                                        <td className="is-check">
                                            {isSelectable ? (
                                                <button
                                                    type="button"
                                                    className={`pay-check-btn ${isSelected ? 'is-on' : ''}`}
                                                    onClick={() => toggleSelect(b.id)}
                                                    aria-label={`เลือก${unitLabel} ${b.room_number}`}
                                                >
                                                    {isSelected ? <CheckSquare size={17} /> : <Square size={17} />}
                                                </button>
                                            ) : (
                                                <span style={{ display: 'inline-block', width: 17 }} />
                                            )}
                                        </td>

                                        {/* Room & Breakdown */}
                                        <td className="col-room">
                                            <div className="pay-room-cell">
                                                <span className="pay-room-badge">{b.room_number}</span>
                                                <div className="pay-item-info">
                                                    <div className="pay-item-title">
                                                        <span>{b.title}</span>
                                                        {b.type === 'fine' && (
                                                            <span className="pay-chip neutral" style={{ padding: '1px 6px', fontSize: '0.6875rem' }}>ค่าปรับ</span>
                                                        )}
                                                    </div>
                                                    {breakdown && <div className="pay-item-breakdown">{breakdown}</div>}
                                                </div>
                                            </div>
                                        </td>

                                        {/* Evidence / Payment Channel */}
                                        <td className="col-evidence">
                                            <div className="pay-evidence">
                                                {s === 'paid' ? (
                                                    <>
                                                        <div className="pay-method-line">
                                                            {method === 'bank_transfer' && acc ? (
                                                                <BankLogo short={acc.bank_short} size={18} />
                                                            ) : (
                                                                (() => {
                                                                    const MIcon = CHANNEL_ICONS[method];
                                                                    return <MIcon size={14} color="var(--color-gray-500, #557089)" />;
                                                                })()
                                                            )}
                                                            <span>
                                                                {PAYMENT_METHOD_LABELS[method]}
                                                                {acc ? ` · ${acc.nickname || acc.bank_short} (${maskAccountNumber(acc.account_number).slice(-4)})` : b.bank_account ? ` · ${b.bank_account}` : ''}
                                                            </span>
                                                            {b.verification_status === 'verified' && (
                                                                <span
                                                                    className="pay-chip paid"
                                                                    style={{ padding: '1px 6px', fontSize: '0.6875rem' }}
                                                                    title="กระทบยอดกับรายการเดินบัญชีธนาคารจริงแล้ว"
                                                                >
                                                                    <ShieldCheck size={11} /> ยืนยันบัญชีแล้ว
                                                                </span>
                                                            )}
                                                        </div>
                                                        <div className="pay-meta-line">
                                                            {paidTime && <span>{paidTime}</span>}
                                                            {b.received_by && <span>ผู้รับ: {b.received_by}</span>}
                                                            {(b.transaction_ref || b.slip_ref) && (
                                                                <span>อ้างอิง: {(b.transaction_ref || b.slip_ref || '').slice(0, 16)}</span>
                                                            )}
                                                        </div>
                                                    </>
                                                ) : b.slip_submitted_at || hasSlip ? (
                                                    <>
                                                        <div className="pay-meta-line" style={{ color: 'var(--color-gray-800, #1A3350)', fontWeight: 500 }}>
                                                            {b.slip_sender && (
                                                                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                                                                    <User size={12} color="var(--color-gray-500)" /> {b.slip_sender}
                                                                </span>
                                                            )}
                                                            {b.slip_amount != null && (
                                                                <span>ยอดในสลิป <strong>{formatCurrency(b.slip_amount)}</strong></span>
                                                            )}
                                                            {paidTime && <span style={{ color: 'var(--color-gray-500)' }}>{paidTime}</span>}
                                                        </div>
                                                        {b.slip_checks && <SlipChecksPanel checks={b.slip_checks} compact />}
                                                        {b.verify_note && (
                                                            <div style={{
                                                                fontSize: '0.75rem',
                                                                color: b.verify_note.startsWith('ตรวจ QR ผ่าน') ? 'var(--color-success, #15803D)' : 'var(--color-warning, #C2410C)',
                                                                display: 'inline-flex', alignItems: 'center', gap: 4,
                                                            }}>
                                                                {b.verify_note.startsWith('ตรวจ QR ผ่าน') ? <CheckCircle2 size={12} /> : <TriangleAlert size={12} />}
                                                                <span>{b.verify_note}</span>
                                                            </div>
                                                        )}
                                                    </>
                                                ) : (
                                                    <span style={{ fontSize: '0.8125rem', color: 'var(--color-gray-400, #8FA3B8)' }}>
                                                        ยังไม่มีหลักฐานการชำระ
                                                    </span>
                                                )}
                                            </div>
                                        </td>

                                        {/* Status Badge */}
                                        <td className="col-status">
                                            {s === 'paid' ? (
                                                <span className="pay-chip paid">
                                                    <span className="pay-chip-dot" aria-hidden /> ชำระแล้ว
                                                </span>
                                            ) : s === 'pending' ? (
                                                <span className="pay-chip pending">
                                                    <span className="pay-chip-dot" aria-hidden /> รอตรวจสลิป
                                                </span>
                                            ) : (
                                                <span className="pay-chip unpaid">
                                                    <span className="pay-chip-dot" aria-hidden /> ค้างชำระ
                                                </span>
                                            )}
                                        </td>

                                        {/* Amount */}
                                        <td className="is-right col-amount">
                                            <div className="pay-amount">{formatCurrency(b.total_amount)}</div>
                                            {s === 'paid' && b.paid_amount != null && b.paid_amount !== b.total_amount && (
                                                <div className="pay-amount-sub">รับจริง {formatCurrency(b.paid_amount)}</div>
                                            )}
                                            {s === 'paid' && b.originalBill && fxNote(b.originalBill) && (
                                                <div className="pay-amount-sub" title={fxNote(b.originalBill)}>รับเป็น {b.originalBill.paid_currency} {b.originalBill.paid_foreign_amount?.toLocaleString('en-US')}</div>
                                            )}
                                        </td>

                                        {/* Actions */}
                                        <td className="is-right col-actions">
                                            <div className="pay-actions">
                                                {hasSlip && (
                                                    <button
                                                        type="button"
                                                        className="btn btn-outline btn-sm"
                                                        onClick={() => openSlip(b)}
                                                        style={{ height: 32, padding: '0 10px', fontSize: '0.8125rem' }}
                                                    >
                                                        <ImageIcon size={14} /> {s === 'pending' ? 'ตรวจสลิป' : 'ดูสลิป'}
                                                    </button>
                                                )}

                                                {s === 'paid' && b.type === 'bill' && b.originalBill && (
                                                    <button
                                                        type="button"
                                                        className="btn btn-outline btn-sm"
                                                        onClick={() => setReceiptBill(b.originalBill!)}
                                                        title="ดู / บันทึกใบเสร็จรับเงิน (PDF หรือรูปภาพ)"
                                                        style={{ height: 32, padding: '0 10px', fontSize: '0.8125rem' }}
                                                    >
                                                        <Receipt size={14} /> ใบเสร็จ
                                                    </button>
                                                )}

                                                {s !== 'paid' ? (
                                                    <button
                                                        type="button"
                                                        className={`pay-btn-confirm ${s === 'pending' ? 'is-approve' : ''}`}
                                                        onClick={() => confirmPaid(b)}
                                                        disabled={busy}
                                                    >
                                                        {busy ? <Loader2 size={14} className="spin" /> : <Check size={14} />}
                                                        {s === 'pending' ? 'อนุมัติยอด' : 'รับชำระ'}
                                                    </button>
                                                ) : undoConfirmId === b.id ? (
                                                    <>
                                                        <button
                                                            type="button"
                                                            className="btn btn-outline btn-sm"
                                                            onClick={() => setUndoConfirmId(null)}
                                                            style={{ height: 30, padding: '0 8px', fontSize: '0.75rem' }}
                                                        >
                                                            ปิด
                                                        </button>
                                                        <button
                                                            type="button"
                                                            className="btn btn-sm"
                                                            onClick={() => void undoPaid(b)}
                                                            disabled={busy}
                                                            style={{
                                                                height: 30, padding: '0 10px', fontSize: '0.75rem',
                                                                background: 'var(--color-danger-ultra-light, rgba(198, 40, 40, 0.08))',
                                                                color: 'var(--color-danger, #C62828)',
                                                                border: '1px solid rgba(198, 40, 40, 0.25)',
                                                            }}
                                                        >
                                                            {busy ? <Loader2 size={13} className="spin" /> : 'ยืนยันยกเลิก'}
                                                        </button>
                                                    </>
                                                ) : (
                                                    <button
                                                        type="button"
                                                        className="btn btn-ghost btn-sm"
                                                        onClick={() => setUndoConfirmId(b.id)}
                                                        disabled={busy}
                                                        title="ยกเลิกสถานะการรับชำระเงิน"
                                                        style={{ height: 32, padding: '0 8px', fontSize: '0.75rem', color: 'var(--color-gray-500)' }}
                                                    >
                                                        <RotateCcw size={13} /> ยกเลิก
                                                    </button>
                                                )}
                                            </div>
                                        </td>
                                    </tr>
                                );
                            })}
                        </tbody>
                    </table>
                )}
            </section>

            {/* ── Record Payment Modal ── */}
            {receiptBill && (
                <BillReceiptViewer
                    bill={bills.find(x => x.id === receiptBill.id) ?? receiptBill}
                    config={config}
                    room={rooms.find(r => r.id === receiptBill.room_id)}
                    unitName={unitLabel}
                    onClose={() => setReceiptBill(null)}
                />
            )}

            {payModal && (
                <PaymentMethodModal
                    acceptedCurrencies={config.currency_settings?.accepted}
                    labels={payModal.map(i => `${unitLabel} ${i.room_number} · ${i.title}`)}
                    amount={payModal.length === 1 ? payModal[0].total_amount : undefined}
                    defaultMethod={payModal.length === 1 && (payModal[0].slip_image || payModal[0].slip_path) ? 'bank_transfer' : 'cash'}
                    defaultReference={payModal.length === 1 ? (payModal[0].slip_ref ?? '') : ''}
                    receiverName={auth.currentUser?.displayName || auth.currentUser?.email || ''}
                    accounts={activeAccounts}
                    defaultAccountId={payModal.length === 1 ? payModal[0].slip_account_id : undefined}
                    onConfirm={fields => applyPayment(payModal, fields)}
                    onClose={() => setPayModal(null)}
                />
            )}

            {/* ── Bank Accounts Setup Modal ── */}
            {showAccounts && uid && buildingId && (
                <BankAccountsModal
                    ownerUid={uid}
                    buildingId={buildingId}
                    accounts={accounts}
                    loading={accountsLoading}
                    canManage={canManageAccounts}
                    legacyPromptPay={config.bill_customization?.promptpay_number}
                    onClose={() => setShowAccounts(false)}
                />
            )}

            {/* ── Bank Statement Reconciliation Modal ── */}
            {showRecon && uid && buildingId && (
                <ReconciliationModal
                    ownerUid={uid}
                    buildingId={buildingId}
                    accounts={activeAccounts}
                    transactions={bankTxs}
                    loading={bankTxsLoading}
                    payments={recordedPayments}
                    onClose={() => setShowRecon(false)}
                />
            )}

            {/* ── Split-View Bank Slip Inspector Modal ── */}
            {slipView && (
                <div className="modal-overlay" onClick={() => setSlipView(null)}>
                    <div
                        className="slip-inspector-modal"
                        role="dialog"
                        aria-modal="true"
                        aria-label={`หลักฐานสลิป ${unitLabel} ${slipView.item.room_number}`}
                        onClick={e => e.stopPropagation()}
                    >
                        <div className="modal-header" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '14px 20px', borderBottom: '1px solid var(--color-gray-200, #DCE5EF)' }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                                <span className="pay-room-badge">{slipView.item.room_number}</span>
                                <div>
                                    <div style={{ fontWeight: 600, fontSize: '0.9375rem', color: 'var(--color-gray-900, #102A43)' }}>
                                        ตรวจสอบหลักฐานการโอนเงิน
                                    </div>
                                    <div style={{ fontSize: '0.75rem', color: 'var(--color-gray-500, #557089)' }}>
                                        {slipView.item.title}
                                    </div>
                                </div>
                            </div>
                            <button type="button" className="btn-icon" onClick={() => setSlipView(null)} aria-label="ปิดหน้าต่าง">
                                <X size={18} />
                            </button>
                        </div>

                        <div className="slip-inspector-body">
                            <div className="slip-inspector-media">
                                {slipView.loading ? (
                                    <div style={{ padding: '3rem', textAlign: 'center', color: 'var(--color-gray-500)' }}>
                                        <Loader2 size={26} className="spin" style={{ color: 'var(--color-primary, #0A6CC2)', margin: '0 auto 8px' }} />
                                        <div style={{ fontSize: '0.8125rem' }}>กำลังโหลดรูปสลิป...</div>
                                    </div>
                                ) : slipView.error ? (
                                    <div style={{ padding: '2rem', textAlign: 'center', color: 'var(--color-danger, #C62828)', fontSize: '0.875rem' }}>
                                        {slipView.error}
                                    </div>
                                ) : (
                                    <>
                                        <img src={slipView.url} alt={`สลิป ${unitLabel} ${slipView.item.room_number}`} />
                                        {slipView.url && (
                                            <a
                                                href={slipView.url}
                                                target="_blank"
                                                rel="noopener noreferrer"
                                                className="link-btn"
                                                style={{ marginTop: 10, fontSize: '0.75rem' }}
                                            >
                                                เปิดภาพขนาดเต็ม <ExternalLink size={12} />
                                            </a>
                                        )}
                                    </>
                                )}
                            </div>

                            <div className="slip-inspector-details">
                                <div className="slip-compare-box">
                                    <div className="slip-compare-cell">
                                        <span className="slip-compare-label">ยอดเรียกเก็บตามบิล</span>
                                        <span className="slip-compare-val">{formatCurrency(slipView.item.total_amount)}</span>
                                    </div>
                                    <div className="slip-compare-cell">
                                        <span className="slip-compare-label">ยอดที่อ่านได้จากสลิป</span>
                                        <span
                                            className="slip-compare-val"
                                            style={{
                                                color: slipView.item.slip_amount == null
                                                    ? 'var(--color-gray-400, #8FA3B8)'
                                                    : Math.abs(slipView.item.slip_amount - slipView.item.total_amount) < 0.01
                                                        ? 'var(--color-success, #15803D)'
                                                        : 'var(--color-danger, #C62828)',
                                            }}
                                        >
                                            {slipView.item.slip_amount != null ? formatCurrency(slipView.item.slip_amount) : 'รอตรวจสอบ'}
                                        </span>
                                    </div>
                                </div>

                                {slipView.item.slip_checks ? (
                                    <SlipChecksPanel
                                        checks={slipView.item.slip_checks}
                                        expectedAmount={slipView.item.total_amount}
                                        read={{
                                            amount: slipView.item.slip_amount,
                                            sender: slipView.item.slip_sender,
                                            receiverName: slipView.item.slip_receiver_name,
                                            receiverAccount: slipView.item.slip_receiver_account,
                                            datetime: slipView.item.slip_datetime,
                                        }}
                                    />
                                ) : (
                                    <div style={{ fontSize: '0.8125rem', color: 'var(--color-gray-500, #557089)', lineHeight: 1.6 }}>
                                        กรุณาตรวจสอบชื่อบัญชีผู้รับ จำนวนเงิน และวันเวลาบนรูปสลิปเทียบกับยอดเงินเข้าบัญชีธนาคารของคุณก่อนกดอนุมัติ
                                    </div>
                                )}

                                {slipView.item.verify_note && (
                                    <div style={{
                                        padding: '10px 12px',
                                        borderRadius: '8px',
                                        border: '1px solid var(--color-gray-200, #DCE5EF)',
                                        background: 'var(--color-gray-50, #F4F7FB)',
                                        fontSize: '0.8125rem',
                                        color: 'var(--color-gray-700, #29435E)',
                                        lineHeight: 1.5,
                                    }}>
                                        {slipView.item.verify_note}
                                    </div>
                                )}

                                <div style={{ marginTop: 'auto', paddingTop: 12, borderTop: '1px solid var(--color-gray-200, #DCE5EF)', display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                                    <button type="button" className="btn btn-outline btn-sm" onClick={() => setSlipView(null)}>
                                        ปิด
                                    </button>
                                    {slipView.item.payment_status !== 'paid' && (
                                        <button
                                            type="button"
                                            className="pay-btn-confirm is-approve"
                                            onClick={() => {
                                                const target = slipView.item;
                                                setSlipView(null);
                                                confirmPaid(target);
                                            }}
                                        >
                                            <Check size={15} /> อนุมัติรับยอดรายการนี้
                                        </button>
                                    )}
                                </div>
                            </div>
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
}
