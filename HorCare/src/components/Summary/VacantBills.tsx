// Bills saved on rooms that have no tenant this month: turned into a meter reading only, in one go or room by room.
// The server decides and audits each one (api/_room-tenancy.ts to_reading).
import { useState } from 'react';
import { DoorOpen, Loader2 } from 'lucide-react';
import toast from 'react-hot-toast';
import type { MonthlyBill } from '../../types';
import { apiPost } from '../../utils/api';
import { formatCurrency, formatMonthThai } from '../../utils/calculations';
import { TENANCY_WHY_TH, type TenancyDecision } from '../../shared/monthTenancy';

const REFUSED_TH: Record<string, string> = {
    paid: 'มีการรับชำระแล้ว', slip_pending: 'มีสลิปรอตรวจ', locked: 'เดือนนี้ปิดยอดแล้ว', fine_paid: 'มีค่าปรับที่จ่ายแล้วหรือรอตรวจ',
    has_tenant: 'ระบบมีข้อมูลผู้เช่าหรือ LINE ของห้องนี้', already_reading: 'เปลี่ยนไปแล้ว', not_found: 'ไม่พบบิล', failed: 'ลองใหม่อีกครั้ง',
};

interface Result { id: string; room_number: string; ok: boolean; error?: string; in_books?: boolean }

export default function VacantBills({ rows, unitName, canClear, ownerUid, buildingId, month, onDone }: {
    /** `sure` = the records say the room was empty; the others only have no tenant on file. */
    rows: { bill: MonthlyBill; why: TenancyDecision['why']; sure: boolean }[];
    unitName: string;
    /** This account may edit bills; otherwise it only sees which rooms to tell the owner about. */
    canClear: boolean;
    ownerUid: string;
    buildingId: string;
    month: string;
    onDone: () => void;
}) {
    // ticked to begin with only where the records say the room was empty: a room with nothing on file may have a tenant
    const [ticks, setTicks] = useState<Record<string, boolean>>({});
    const isTicked = (r: { bill: MonthlyBill; sure: boolean }) => ticks[r.bill.id] ?? r.sure;
    const tick = (ids: string[], on: boolean) => { setConfirming(false); setTicks(p => ({ ...p, ...Object.fromEntries(ids.map(id => [id, on])) })); };
    const [confirming, setConfirming] = useState(false);
    const [busy, setBusy] = useState(false);
    const [refused, setRefused] = useState<string[]>([]);
    const sorted = [...rows].sort((a, b) => a.bill.room_number.localeCompare(b.bill.room_number, 'th', { numeric: true }));
    const chosen = sorted.filter(isTicked);
    const sum = (list: typeof rows) => list.reduce((s, r) => s + (Number(r.bill.total_bill) || 0), 0);
    const sent = chosen.filter(r => r.bill.is_notified || r.bill.line_sent_at);

    const clear = async () => {
        setBusy(true);
        try {
            const { results } = await apiPost<{ results: Result[] }>('room-tenancy', {
                action: 'to_reading', owner_uid: ownerUid, building_id: buildingId, bill_ids: chosen.map(r => r.bill.id),
            });
            const ok = results.filter(r => r.ok);
            const books = ok.filter(r => r.in_books).map(r => r.room_number);
            setRefused([
                ...results.filter(r => !r.ok).map(r => `${unitName} ${r.room_number || sorted.find(x => x.bill.id === r.id)?.bill.room_number || ''}: ${REFUSED_TH[r.error ?? 'failed'] ?? REFUSED_TH.failed}`),
                ...(books.length ? [`${unitName} ${books.join(', ')} ลงบัญชีไปแล้ว ให้กด "กลับรายการ" ในสมุดรายวันด้วย`] : []),
            ]);
            if (ok.length) toast.success(`เปลี่ยน ${ok.length} ${unitName}เป็นจดเลขอย่างเดียวแล้ว ยอดรวมปรับให้แล้ว`);
            setConfirming(false);
            onDone();
        } catch (err) {
            toast.error(`เปลี่ยนไม่สำเร็จ: ${(err as Error).message}`);
        } finally {
            setBusy(false);
        }
    };

    return (
        <section className="card mb-6 vacant-bills" aria-labelledby="vb-title">
            <h3 id="vb-title" className="card-title"><DoorOpen size={20} aria-hidden /> {rows.length} {unitName}มีบิล แต่ไม่พบผู้เช่าเดือนนี้</h3>
            <p className="vacant-bills-lead">
                รวมอยู่ในยอด {formatMonthThai(month)} ตอนนี้ {formatCurrency(sum(sorted))} ถ้าเป็นห้องว่าง เปลี่ยนเป็น "จดเลขอย่างเดียว" ได้ เลขมิเตอร์ยังอยู่ แต่ไม่มีบิลและไม่นับในยอด
            </p>
            {canClear && rows.length > 1 && (
                <label className="vacant-bills-all">
                    <input type="checkbox" checked={chosen.length === rows.length} disabled={busy} onChange={e => tick(rows.map(r => r.bill.id), e.target.checked)} />
                    เลือกทั้งหมด
                </label>
            )}
            <ul className="vacancy-list">
                {sorted.map(({ bill, why, sure }) => (
                    <li key={bill.id}>
                        <label>
                            {canClear && (
                                <input type="checkbox" checked={isTicked({ bill, sure })} disabled={busy} onChange={e => tick([bill.id], e.target.checked)} />
                            )}
                            <span><strong>{bill.room_number}</strong> <small>{TENANCY_WHY_TH[why]}</small></span>
                        </label>
                        <span className="mono">{formatCurrency(bill.total_bill)}</span>
                    </li>
                ))}
            </ul>
            {refused.length > 0 && <ul className="vacant-bills-refused" role="status">{refused.map(t => <li key={t}>{t}</li>)}</ul>}
            {!canClear ? (
                <p className="form-hint">บัญชีนี้แก้บิลไม่ได้ ให้เจ้าของเป็นคนเปลี่ยน</p>
            ) : confirming ? (
                <div className="vacancy-line is-ask">
                    <p>
                        <strong>ยกเลิกบิล {chosen.length} {unitName} รวม {formatCurrency(sum(chosen))}?</strong> เก็บไว้แค่เลขมิเตอร์ และบันทึกในประวัติการใช้งาน
                        {sent.length > 0 && ` บิลของ${unitName} ${sent.map(r => r.bill.room_number).join(', ')} ส่งทาง LINE ไปแล้ว ผู้รับจะยังเห็นข้อความเดิม`}
                    </p>
                    <div className="vacancy-actions">
                        <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={() => void clear()}>{busy && <Loader2 size={15} className="pp-spin" aria-hidden />} ยืนยัน เป็นห้องว่าง</button>
                        <button type="button" className="btn btn-outline btn-sm" disabled={busy} onClick={() => setConfirming(false)}>ยังไม่เปลี่ยน</button>
                    </div>
                </div>
            ) : (
                <button type="button" className="btn btn-primary btn-sm" disabled={chosen.length === 0} onClick={() => setConfirming(true)}>
                    {chosen.length === 0 ? `เลือก${unitName}ที่ว่างก่อน` : `เปลี่ยน ${chosen.length} ${unitName}เป็นจดเลขอย่างเดียว`}
                </button>
            )}
        </section>
    );
}
