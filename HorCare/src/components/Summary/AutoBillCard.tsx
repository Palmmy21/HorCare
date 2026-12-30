// ส่งบิลอัตโนมัติ: the owner picks the day of the month this branch's bills go out on LINE by themselves.
// Dates and wording come from src/shared/autoBill.ts, the same rules the cron runs on (api/_auto-send-bills.ts).
import { useEffect, useState } from 'react';
import { CalendarClock, Loader2, Lock } from 'lucide-react';
import toast from 'react-hot-toast';
import { apiPost } from '../../utils/api';
import {
    addDays, ATTENTION, ATTENTION_LABEL, LATE_DAYS, nextSendDate, previewAutoBill, roomList, thDay, thMonth,
    type AutoBillInput, type AutoBillMonth, type AutoBillRun, type AutoBillSettings,
} from '../../shared/autoBill';
import type { DueSettings } from '../../shared/billDue';

export interface AutoBillState { settings: AutoBillSettings | null; last_run: AutoBillRun | null; today: string }

/** day 0 = not picked yet: the owner chooses, there is no default to save by accident. */
type Form = AutoBillInput;
const EMPTY: Form = { enabled: false, day: 0, bill_month: 'same', late_rooms: true };
const formOf = (s: AutoBillSettings | null): Form =>
    s ? { enabled: s.enabled, day: s.day, bill_month: s.bill_month, late_rooms: s.late_rooms } : EMPTY;

const dayLabel = (d: number) => (d === 31 ? 'วันสุดท้ายของเดือน' : `วันที่ ${d}`);
const ERRORS: Record<string, string> = {
    owner_only: 'ตั้งค่านี้ได้เฉพาะเจ้าของหอ',
    plan_required: 'ส่งบิลทาง LINE ใช้ได้ในแพ็กเกจที่ชำระเงินหรือช่วงทดลองใช้',
    license_expired: 'แพ็กเกจหมดอายุแล้ว ต่ออายุก่อนเปิดใช้',
};

interface CardProps {
    ownerUid: string;
    buildingId: string;
    due?: DueSettings | null;
    canSendLine: boolean;
    /** The plan has no LINE sending: open the upgrade instead of the form. */
    onLocked: () => void;
}

export default function AutoBillCard(props: CardProps) {
    const { ownerUid, buildingId } = props;
    const [state, setState] = useState<AutoBillState | null>(null);
    const [failed, setFailed] = useState(false);
    useEffect(() => {
        let live = true;
        apiPost<AutoBillState>('auto-bills', { action: 'get', owner_uid: ownerUid, building_id: buildingId })
            .then(s => { if (live) setState(s); })
            .catch(() => { if (live) setFailed(true); });
        return () => { live = false; };
    }, [ownerUid, buildingId]);

    if (failed) return <div className="card mb-6 auto-bill"><p className="auto-bill-sub">โหลดการตั้งค่าส่งบิลอัตโนมัติไม่สำเร็จ ลองรีเฟรชหน้านี้</p></div>;
    if (!state) return null;
    const save = async (settings: AutoBillInput) => {
        const next = await apiPost<AutoBillState>('auto-bills', { action: 'save', owner_uid: ownerUid, building_id: buildingId, settings });
        setState(next);
    };
    return <AutoBillView {...props} state={state} onSave={save} />;
}

export function AutoBillView({ state, due, canSendLine, onLocked, onSave, startOpen = false }:
    Omit<CardProps, 'ownerUid' | 'buildingId'> & { state: AutoBillState; onSave: (s: AutoBillInput) => Promise<void>; startOpen?: boolean }) {
    const { settings, last_run: run, today } = state;
    const [open, setOpen] = useState(startOpen);
    const [form, setForm] = useState<Form>(() => formOf(settings));
    const [saving, setSaving] = useState(false);
    const set = (patch: Partial<Form>) => setForm(f => ({ ...f, ...patch }));

    const on = !!settings?.enabled;
    // what is in force: from its first day on, or from tomorrow once today's run is done
    const inForceFrom = on ? [settings.starts_on, run?.date === today && run.completed ? addDays(today, 1) : today].sort().pop()! : '';
    const saved = JSON.stringify(formOf(settings)) === JSON.stringify(form);
    // a new day counts from tomorrow; one already in force keeps its place
    const sameDay = on && settings.day === form.day && settings.bill_month === form.bill_month;
    const preview = form.day ? previewAutoBill(form, sameDay ? inForceFrom : addDays(today, 1), due) : null;

    const submit = async () => {
        if (form.enabled && !form.day) { toast.error('เลือกวันที่จะส่งบิลก่อน'); return; }
        setSaving(true);
        try {
            await onSave(form);
            toast.success(form.enabled ? 'เปิดส่งบิลอัตโนมัติแล้ว' : 'ปิดส่งบิลอัตโนมัติแล้ว');
            setOpen(false);
        } catch (err) {
            toast.error(ERRORS[(err as { code?: string }).code ?? ''] ?? `บันทึกไม่สำเร็จ: ${(err as Error).message}`);
        } finally {
            setSaving(false);
        }
    };

    return (
        <div className={`card mb-6 auto-bill ${on ? 'is-on' : ''}`}>
            <div className="auto-bill-head">
                <div>
                    <h3 className="card-title"><CalendarClock size={20} /> ส่งบิลอัตโนมัติ</h3>
                    <p className="auto-bill-sub">
                        {on
                            ? <>เปิดอยู่ · ส่งทุก{dayLabel(settings.day)} · ครั้งต่อไป <strong>{thDay(nextSendDate(settings.day, inForceFrom))}</strong></>
                            : 'ปิดอยู่ · ตั้งวันให้ระบบส่งบิลทาง LINE ให้ทุกเดือน โดยไม่ต้องกดเอง'}
                    </p>
                </div>
                {!open && (
                    <button type="button" className="btn btn-outline btn-sm" aria-expanded={false}
                        onClick={() => { if (!canSendLine && !on) { onLocked(); return; } setForm(formOf(settings)); setOpen(true); }}>
                        {!canSendLine && !on && <Lock size={15} aria-hidden />} {on ? 'แก้ไข' : 'ตั้งค่า'}
                    </button>
                )}
            </div>

            {on && !canSendLine && <p className="auto-bill-warn" style={{ marginTop: '0.6rem' }}>แพ็กเกจตอนนี้ส่ง LINE ไม่ได้ ถึงวันแล้วระบบจะยังไม่ส่งบิล จนกว่าจะต่ออายุ</p>}

            {open && (
                <div className="auto-bill-form">
                    <div className="auto-bill-row">
                        <div>
                            <strong id="auto-bill-on">เปิดส่งบิลอัตโนมัติ</strong>
                            <span className="form-hint">ใช้กับสาขานี้สาขาเดียว ส่งเฉพาะห้องที่จดมิเตอร์หรือออกบิลแล้ว</span>
                        </div>
                        <button type="button" role="switch" aria-checked={form.enabled} aria-labelledby="auto-bill-on"
                            className={`toggle-switch ${form.enabled ? 'active' : ''}`} onClick={() => set({ enabled: !form.enabled })}>
                            <span className="toggle-thumb" />
                        </button>
                    </div>

                    {form.enabled && (
                        <>
                            <div>
                                <label className="form-label" htmlFor="auto-bill-day">ส่งบิลทุกวันที่</label>
                                <select id="auto-bill-day" className="form-input" value={form.day} onChange={e => set({ day: Number(e.target.value) })}>
                                    <option value={0} disabled>เลือกวัน</option>
                                    {Array.from({ length: 31 }, (_, i) => i + 1).map(d => <option key={d} value={d}>{dayLabel(d)}</option>)}
                                </select>
                                {(form.day === 29 || form.day === 30) && <span className="form-hint">เดือนที่ไม่มีวันที่ {form.day} จะส่งวันสุดท้ายของเดือน</span>}
                            </div>

                            <fieldset className="auto-bill-months">
                                <legend className="form-label">ส่งบิลของรอบเดือนไหน</legend>
                                {(['same', 'previous'] as AutoBillMonth[]).map(m => (
                                    <label key={m} className={form.bill_month === m ? 'is-on' : ''}>
                                        <input type="radio" name="auto-bill-month" checked={form.bill_month === m} onChange={() => set({ bill_month: m })} />
                                        {m === 'same' ? 'เดือนเดียวกับวันที่ส่ง' : 'เดือนก่อนหน้า'}
                                    </label>
                                ))}
                            </fieldset>

                            <div className="auto-bill-row">
                                <div>
                                    <strong id="auto-bill-late">ห้องที่จดมิเตอร์ทีหลัง ส่งให้ด้วย</strong>
                                    <span className="form-hint">{form.late_rooms ? `ระบบส่งให้เช้าวันถัดไป ภายใน ${LATE_DAYS} วัน` : 'ปิดอยู่: ห้องที่จดหลังวันส่ง ต้องกดส่งเอง'}</span>
                                </div>
                                <button type="button" role="switch" aria-checked={form.late_rooms} aria-labelledby="auto-bill-late"
                                    className={`toggle-switch ${form.late_rooms ? 'active' : ''}`} onClick={() => set({ late_rooms: !form.late_rooms })}>
                                    <span className="toggle-thumb" />
                                </button>
                            </div>

                            {preview && (
                                <div className="auto-bill-next" aria-live="polite">
                                    <p>ครั้งต่อไป <strong>{thDay(preview.date)}</strong> ช่วง 8–9 โมงเช้า</p>
                                    <p>ส่งบิลรอบ <strong>{thMonth(preview.month)}</strong></p>
                                    <p>บิลที่จดมิเตอร์วันนั้น ครบกำหนด {thDay(preview.due)} {preview.daysToPay === 0 ? '(วันเดียวกับที่ส่ง)' : `(มีเวลาจ่าย ${preview.daysToPay} วัน)`}</p>
                                </div>
                            )}
                            {preview && preview.daysToPay < 3 && <p className="auto-bill-warn">ผู้เช่ามีเวลาจ่ายน้อยกว่า 3 วัน แนะนำให้ส่งเร็วขึ้น หรือเลื่อนวันกำหนดชำระในหน้าตั้งค่า</p>}
                            {preview?.heldUntil && (
                                <p className="auto-bill-warn">
                                    ห้องที่จดมิเตอร์ภายใน {thDay(preview.heldUntil)} จะครบกำหนดก่อนถึงวันส่ง ระบบจะไม่ส่งห้องนั้นให้ และจะบอกให้เจ้าของตรวจ แนะนำให้เลือกวันส่งก่อนวันครบกำหนด
                                </p>
                            )}
                        </>
                    )}

                    <button type="button" className="btn btn-primary" disabled={saving || saved} onClick={() => void submit()}>
                        {saving && <Loader2 size={16} className="pp-spin" aria-hidden />} บันทึก
                    </button>
                    <button type="button" className="btn btn-ghost" disabled={saving} onClick={() => setOpen(false)}>ยกเลิก</button>
                </div>
            )}

            {run && (
                <div className="auto-bill-last">
                    ครั้งล่าสุด {thDay(run.date)} · รอบ {thMonth(run.month)} · {run.blocked === 'plan' ? 'ยังไม่ได้ส่ง เพราะแพ็กเกจส่ง LINE ไม่ได้' : `ส่งแล้ว ${run.sent} ห้อง`}
                    {ATTENTION.some(k => run.rooms[k]?.length) && (
                        <ul>{ATTENTION.filter(k => run.rooms[k]?.length).map(k => <li key={k}>{ATTENTION_LABEL[k]}: {roomList(run.rooms[k]!)}</li>)}</ul>
                    )}
                </div>
            )}
        </div>
    );
}
