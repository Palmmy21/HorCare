import { useState } from 'react';
import { Check, ChevronRight, Compass, X, Building2, DoorOpen, Banknote, Landmark, MessageSquare, ReceiptText } from 'lucide-react';
import type { DormConfig, MonthlyBill, Room } from '../../types';
import { useBankAccounts } from '../../hooks/useBankAccounts';
import { getWorkspaceTerms } from '../../utils/workspaceTerminology';

export type QuickStartTarget = 'settings' | 'rooms' | 'tenants' | 'recording' | 'summary';

interface QuickStartProps {
    config: DormConfig;
    rooms: Room[];
    bills: MonthlyBill[];
    ownerUid: string;
    buildingId: string;
    onGo: (view: QuickStartTarget) => void;
    onOpenBankSetup?: () => void;
}

interface Step { key: string; icon: React.ElementType; title: string; hint: string; done: boolean; go: QuickStartTarget; action: string }

const dismissKey = (buildingId: string) => `horcare:quickstart-dismissed:${buildingId}`;

function readDismissed(buildingId: string): boolean {
    try { return localStorage.getItem(dismissKey(buildingId)) === '1'; } catch { return false; }
}

/** Setup checklist for a new property: each step reads the property's own data, so it ticks itself off as the owner goes. */
export default function QuickStart({ config, rooms, bills, ownerUid, buildingId, onGo, onOpenBankSetup }: QuickStartProps) {
    const terms = getWorkspaceTerms(config.building_type);
    const { accounts, loading } = useBankAccounts(ownerUid, buildingId);
    const [dismissed, setDismissed] = useState(() => readDismissed(buildingId));

    const active = rooms.filter(r => r.is_active);
    const bc = config.bill_customization;
    const steps: Step[] = [
        {
            key: 'info', icon: Building2, title: `ข้อมูล${terms.facilityType}`, hint: 'ชื่อ เบอร์โทร และวันครบกำหนดชำระ — แสดงบนบิลทุกใบ',
            done: !!bc?.dorm_name?.trim() && !!bc?.dorm_phone?.trim(), go: 'settings', action: 'ตั้งค่า',
        },
        {
            key: 'rooms', icon: DoorOpen, title: `เพิ่ม${terms.unitNamePlural}`, hint: `เพิ่มทีละ${terms.unitName} สร้างทีละหลาย${terms.unitName} หรือนำเข้าจาก Excel`,
            done: active.length > 0, go: 'rooms', action: `จัดการ${terms.unitName}`,
        },
        {
            key: 'rent', icon: Banknote, title: 'กำหนดอัตราค่าเช่า', hint: `ทุก${terms.unitName}ที่เปิดใช้มีค่าเช่า บิลจึงคำนวณได้ถูกต้อง`,
            done: active.length > 0 && active.every(r => r.rent_amount > 0), go: 'rooms', action: 'ใส่ค่าเช่า',
        },
        {
            key: 'bank', icon: Landmark, title: 'บัญชีรับเงิน & พร้อมเพย์', hint: 'เพิ่มบัญชีธนาคารหรือพร้อมเพย์ เพื่อให้บิลแสดง QR สแกนจ่ายและตรวจสลิป',
            done: accounts.length > 0, go: 'settings', action: 'เพิ่มบัญชี',
        },
        {
            key: 'line', icon: MessageSquare, title: `เชื่อม LINE ${terms.tenantLabel}`, hint: `พิมพ์ใบ QR ลงทะเบียนทุก${terms.unitName}ครั้งเดียว แจกให้ผู้เช่าสแกน`,
            done: rooms.some(r => !!r.line_user_id), go: 'tenants', action: 'พิมพ์ QR',
        },
        {
            key: 'bill', icon: ReceiptText, title: 'ออกบิลรอบแรก', hint: terms.isMarket ? 'ออกบิลค่าเช่าทุกแผงในครั้งเดียว' : 'จดมิเตอร์น้ำ-ไฟ หรือออกบิลค่าเช่าสำหรับห้องที่ไม่มีมิเตอร์',
            done: bills.length > 0, go: terms.isMarket ? 'summary' : 'recording', action: 'ออกบิล',
        },
    ];
    const doneCount = steps.filter(s => s.done).length;
    if (dismissed || loading || doneCount === steps.length) return null;

    const dismiss = () => {
        try { localStorage.setItem(dismissKey(buildingId), '1'); } catch { /* still hides for this visit */ }
        setDismissed(true);
    };
    const next = steps.find(s => !s.done);

    return (
        <section className="card qs" aria-label="เริ่มต้นใช้งาน">
            <div className="qs-head">
                <div className="qs-title"><Compass size={18} color="var(--color-primary, #0A6CC2)" /> เริ่มต้นใช้งาน <span className="qs-count" style={{ fontVariantNumeric: 'tabular-nums' }}>{doneCount}/{steps.length}</span></div>
                <button className="btn-icon" onClick={dismiss} aria-label="ซ่อนขั้นตอนเริ่มต้น" title="ซ่อน"><X size={16} /></button>
            </div>
            <div className="qs-bar" role="progressbar" aria-valuenow={doneCount} aria-valuemin={0} aria-valuemax={steps.length}>
                <span style={{ width: `${(doneCount / steps.length) * 100}%`, background: 'var(--status-paid, #147A43)' }} />
            </div>
            <ol className="qs-list">
                {steps.map(s => {
                    const StepIcon = s.icon;
                    return (
                    <li key={s.key} className={`qs-step${s.done ? ' is-done' : ''}${s === next ? ' is-next' : ''}`}>
                        <span
                            className="qs-dot"
                            style={!s.done ? {
                                width: 28, height: 28, borderRadius: '8px',
                                border: s === next ? '1px solid var(--color-primary, #0A6CC2)' : '1px solid var(--color-gray-200, #DCE5EF)',
                                background: s === next ? 'var(--color-primary-ultra-light, rgba(10, 108, 194, 0.08))' : 'var(--color-white, #FFFFFF)',
                                color: s === next ? 'var(--color-primary, #0A6CC2)' : 'var(--color-gray-500, #557089)',
                            } : { width: 28, height: 28, borderRadius: '8px' }}
                        >
                            {s.done ? <Check size={14} strokeWidth={2.5} /> : <StepIcon size={14} strokeWidth={1.9} />}
                        </span>
                        <span className="qs-text">
                            <span className="qs-step-title">{s.title}</span>
                            {!s.done && <span className="qs-hint">{s.hint}</span>}
                        </span>
                        {!s.done && (
                            <button
                                type="button"
                                className={`btn btn-sm ${s === next ? 'btn-primary' : 'btn-outline'}`}
                                onClick={() => (s.key === 'bank' && onOpenBankSetup ? onOpenBankSetup() : onGo(s.go))}
                            >
                                {s.action} <ChevronRight size={14} />
                            </button>
                        )}
                    </li>
                    );
                })}
            </ol>
        </section>
    );
}
