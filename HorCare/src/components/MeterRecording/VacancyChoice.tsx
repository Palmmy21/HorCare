// The meter page's "is this room empty?" pieces: the line on a room's card, and the question before saving many rooms.
import { useState } from 'react';
import { DoorOpen, UserRound, X } from 'lucide-react';
import { TENANCY_WHY_TH, type CardVacancy, type RoomMode, type TenancyDecision } from '../../shared/monthTenancy';

/** Tenant / empty, on one room's card. Nothing is shown for a room that plainly has a tenant. */
export function VacancyLine({ v, unitName, disabled, onPick, onBill }: {
    v: CardVacancy; unitName: string; disabled: boolean; onPick: (m: RoomMode) => void; onBill: () => void;
}) {
    if (v.arrived) {
        return (
            <div className="vacancy-line is-ask">
                <p><strong>{unitName}นี้มีผู้เช่าแล้ว แต่เดือนนี้ยังไม่มีบิล</strong> เลขมิเตอร์จดไว้แล้ว</p>
                <div className="vacancy-actions">
                    <button type="button" className="btn btn-primary btn-sm" disabled={disabled} onClick={onBill}><UserRound size={15} aria-hidden /> ออกบิล{unitName}นี้</button>
                </div>
            </div>
        );
    }
    if (v.billed) {
        if (v.mode === 'tenant') return null;
        return <p className="vacancy-note">{unitName}นี้ออกบิลไว้แล้ว ถ้าเป็นห้องว่าง เจ้าของเปลี่ยนเป็น "จดเลขอย่างเดียว" ได้ที่หน้าออกบิล & ส่งบิล</p>;
    }
    if (v.mode === 'ask') {
        return (
            <div className="vacancy-line is-ask">
                <p><strong>เดือนนี้{unitName}นี้มีผู้เช่าไหม?</strong> {TENANCY_WHY_TH[v.why]}</p>
                <div className="vacancy-actions">
                    <button type="button" className="btn btn-outline btn-sm" disabled={disabled} onClick={() => onPick('tenant')}><UserRound size={15} aria-hidden /> มีผู้เช่า ออกบิล</button>
                    <button type="button" className="btn btn-outline btn-sm" disabled={disabled} onClick={() => onPick('vacant')}><DoorOpen size={15} aria-hidden /> ห้องว่าง จดเลขอย่างเดียว</button>
                </div>
            </div>
        );
    }
    if (v.mode === 'vacant') {
        return (
            <div className="vacancy-line is-vacant">
                <p><DoorOpen size={15} aria-hidden /> <strong>ห้องว่าง</strong> จดเลขอย่างเดียว ไม่ออกบิล</p>
                {v.canSwitch && <button type="button" className="link-btn" disabled={disabled} onClick={() => onPick('tenant')}>มีผู้เช่า ให้ออกบิล</button>}
            </div>
        );
    }
    return v.canSwitch ? (
        <div className="vacancy-line">
            <button type="button" className="link-btn" disabled={disabled} onClick={() => onPick('vacant')}>เป็นห้องว่าง จดเลขอย่างเดียว</button>
        </div>
    ) : null;
}

export interface AskRoom { id: string; room_number: string; why: TenancyDecision['why'] }

/** Before "บันทึกทั้งหมด": the rooms the records do not settle, answered one by one or all at once. */
export function VacancyAskModal({ rooms, others, unitName, onSave, onClose }: {
    rooms: AskRoom[];
    /** Rooms that will be saved as well and need no answer. */
    others: number;
    unitName: string;
    onSave: (picked: Record<string, RoomMode>) => void;
    onClose: () => void;
}) {
    const [picked, setPicked] = useState<Record<string, RoomMode>>({});
    const all = (m: RoomMode) => setPicked(Object.fromEntries(rooms.map(r => [r.id, m])));
    const left = rooms.filter(r => !picked[r.id]).length;
    return (
        <div className="modal-overlay" onClick={onClose}>
            <div className="modal" role="dialog" aria-modal="true" aria-labelledby="va-title" onClick={e => e.stopPropagation()}>
                <div className="modal-header be-head">
                    <h2 id="va-title" className="modal-title">{rooms.length} {unitName}นี้มีผู้เช่าไหม?</h2>
                    <button type="button" className="btn btn-ghost btn-sm" onClick={onClose} aria-label="ปิด"><X size={18} /></button>
                </div>
                <div className="modal-body">
                    <p className="be-hint" style={{ marginTop: 0 }}>
                        {unitName}ว่างจะเก็บแค่เลขมิเตอร์ ไม่ออกบิลและไม่นับในยอด ถ้าใส่ชื่อผู้เช่าในหน้าผู้เช่าไว้ ระบบจะไม่ถามอีก
                    </p>
                    <div className="vacancy-actions">
                        <button type="button" className="btn btn-outline btn-sm" onClick={() => all('vacant')}>ว่างทั้งหมด</button>
                        <button type="button" className="btn btn-outline btn-sm" onClick={() => all('tenant')}>มีผู้เช่าทั้งหมด</button>
                    </div>
                    <ul className="vacancy-list">
                        {rooms.map(r => (
                            <li key={r.id}>
                                <span><strong>{r.room_number}</strong> <small>{TENANCY_WHY_TH[r.why]}</small></span>
                                <span className="vacancy-pick" role="radiogroup" aria-label={`${unitName} ${r.room_number}`}>
                                    {([['vacant', 'ว่าง'], ['tenant', 'มีผู้เช่า']] as const).map(([m, label]) => (
                                        <label key={m} className={picked[r.id] === m ? 'is-on' : ''}>
                                            <input type="radio" name={`va-${r.id}`} checked={picked[r.id] === m} onChange={() => setPicked(p => ({ ...p, [r.id]: m }))} />
                                            {label}
                                        </label>
                                    ))}
                                </span>
                            </li>
                        ))}
                    </ul>
                </div>
                <div className="modal-footer">
                    {others > 0 && (
                        <button type="button" className="btn btn-secondary" onClick={() => onSave({})}>บันทึกเฉพาะ {others} {unitName}ที่เหลือก่อน</button>
                    )}
                    <button type="button" className="btn btn-primary" disabled={left > 0} onClick={() => onSave(picked)}>
                        {left > 0 ? `เลือกอีก ${left} ${unitName}` : `บันทึก ${rooms.length + others} ${unitName}`}
                    </button>
                </div>
            </div>
        </div>
    );
}
