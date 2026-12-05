import { useState } from 'react';
import { X, Banknote, Landmark, QrCode, MoreHorizontal, Check, Loader2 } from 'lucide-react';
import type { PaymentMethod, PaymentVerification } from '../../types';
import { bankAccountLabel, maskAccountNumber, type BankAccount } from '../../shared/banks';
import BankLogo from './BankLogo';
import { formatCurrency } from '../../utils/calculations';
import {
    PAYMENT_METHODS, PAYMENT_METHOD_LABELS, VERIFICATION_LABELS, compactFields,
    type PaymentRecordFields,
} from '../../utils/paymentMethods';

const ICONS: Record<PaymentMethod, React.ElementType> = {
    cash: Banknote, bank_transfer: Landmark, qr_gateway: QrCode, other: MoreHorizontal,
};

interface PaymentMethodModalProps {
    /** Room labels shown in the header (one for a single payment, many for bulk). */
    labels: string[];
    /** Present for a single payment: pre-fills and validates the amount. Omit for bulk. */
    amount?: number;
    defaultMethod?: PaymentMethod;
    defaultReference?: string;
    receiverName: string;
    /** Active receiving accounts to choose from for bank transfers. */
    accounts?: BankAccount[];
    /** Preselect this account (e.g. the one the slip was matched to). */
    defaultAccountId?: string;
    onConfirm: (fields: PaymentRecordFields) => Promise<void>;
    onClose: () => void;
}

function toLocalInput(d: Date): string {
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export default function PaymentMethodModal({
    labels, amount, defaultMethod = 'cash', defaultReference = '', receiverName, accounts = [], defaultAccountId, onConfirm, onClose,
}: PaymentMethodModalProps) {
    const isBulk = amount === undefined;
    const [method, setMethod] = useState<PaymentMethod>(defaultMethod);
    const [paidAmount, setPaidAmount] = useState(amount !== undefined ? String(amount) : '');
    const [when, setWhen] = useState(toLocalInput(new Date()));
    const [receivedBy, setReceivedBy] = useState(receiverName);
    const [bankAccount, setBankAccount] = useState('');
    const [accountId, setAccountId] = useState<string>(() => {
        const preferred = accounts.find(a => a.id === defaultAccountId) ?? accounts.find(a => a.is_default) ?? accounts[0];
        return preferred?.id ?? '';
    });
    const selectedAccount = accounts.find(a => a.id === accountId);
    const [reference, setReference] = useState(defaultReference);
    const [verification, setVerification] = useState<PaymentVerification>('unverified');
    const [note, setNote] = useState('');
    const [saving, setSaving] = useState(false);

    const amountNum = Number(paidAmount);
    const amountOk = isBulk || (paidAmount !== '' && Number.isFinite(amountNum) && amountNum > 0);
    const receiverOk = method !== 'cash' || receivedBy.trim().length > 0;
    const canSubmit = !saving && amountOk && receiverOk && when !== '';

    const submit = async () => {
        if (!canSubmit) return;
        setSaving(true);
        try {
            const iso = new Date(when).toISOString();
            const fields: PaymentRecordFields = compactFields({
                payment_method: method,
                paid_at: iso,
                paid_method: 'manual' as const,
                paid_amount: isBulk ? undefined : amountNum,
                received_by: method === 'cash' || method === 'other' ? receivedBy.trim() : undefined,
                bank_account: method === 'bank_transfer' ? (selectedAccount ? bankAccountLabel(selectedAccount) : bankAccount.trim()) : undefined,
                bank_account_id: method === 'bank_transfer' ? selectedAccount?.id : undefined,
                transaction_ref: method === 'bank_transfer' || method === 'qr_gateway' ? reference.trim() : undefined,
                verification_status: method === 'bank_transfer' ? verification : undefined,
                payment_note: note.trim(),
            });
            await onConfirm(fields);
        } finally {
            setSaving(false);
        }
    };

    const field: React.CSSProperties = { display: 'flex', flexDirection: 'column', gap: '0.35rem', minWidth: 0 };

    return (
        <div className="modal-overlay" onClick={e => { if (e.target === e.currentTarget && !saving) onClose(); }}>
            <div
                className="modal"
                style={{
                    maxWidth: 480,
                    width: 'min(480px, 94vw)',
                    background: 'var(--color-white, #FFFFFF)',
                    border: '1px solid var(--color-gray-200, #DCE5EF)',
                    borderRadius: 12,
                    boxShadow: '0 24px 48px -12px rgba(16, 42, 67, 0.24)',
                }}
                role="dialog"
                aria-modal="true"
                aria-label="บันทึกการรับชำระเงิน"
            >
                <div className="modal-header" style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', padding: '16px 20px', borderBottom: '1px solid var(--color-gray-200, #DCE5EF)' }}>
                    <div>
                        <div style={{ fontSize: '1.0625rem', fontWeight: 600, color: 'var(--color-gray-900, #102A43)' }}>
                            บันทึกการรับชำระเงิน
                        </div>
                        <div style={{ fontSize: '0.8125rem', color: 'var(--color-gray-500, #557089)', marginTop: 2 }}>
                            {labels.length === 1 ? labels[0] : `เลือกไว้ ${labels.length} รายการ`}
                        </div>
                    </div>
                    {!isBulk && amount !== undefined && (
                        <div style={{ textAlign: 'right', marginRight: 8 }}>
                            <div style={{ fontSize: '0.6875rem', color: 'var(--color-gray-500, #557089)' }}>ยอดตามบิล</div>
                            <div style={{ fontSize: '1.125rem', fontWeight: 600, color: 'var(--color-gray-900, #102A43)', fontVariantNumeric: 'tabular-nums' }}>
                                {formatCurrency(amount)}
                            </div>
                        </div>
                    )}
                    <button type="button" className="btn-icon" onClick={onClose} disabled={saving} aria-label="ปิด"><X size={18} /></button>
                </div>

                <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: '1rem', padding: '18px 20px' }}>
                    <div style={field}>
                        <span className="form-label" style={{ marginBottom: 2 }}>ช่องทางที่รับเงิน</span>
                        <div role="radiogroup" aria-label="วิธีชำระเงิน" style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: '0.5rem' }}>
                            {PAYMENT_METHODS.map(m => {
                                const Icon = ICONS[m];
                                const on = method === m;
                                return (
                                    <button
                                        key={m}
                                        type="button"
                                        role="radio"
                                        aria-checked={on}
                                        onClick={() => setMethod(m)}
                                        style={{
                                            display: 'flex',
                                            alignItems: 'center',
                                            gap: '0.5rem',
                                            padding: '0.625rem 0.75rem',
                                            borderRadius: 8,
                                            cursor: 'pointer',
                                            font: 'inherit',
                                            fontSize: '0.875rem',
                                            fontWeight: on ? 600 : 500,
                                            textAlign: 'left',
                                            border: `1px solid ${on ? 'var(--color-primary, #0A6CC2)' : 'var(--color-gray-200, #DCE5EF)'}`,
                                            background: on ? 'var(--color-primary-ultra-light, rgba(10, 108, 194, 0.08))' : 'var(--color-white, #FFFFFF)',
                                            color: on ? 'var(--color-primary, #0A6CC2)' : 'var(--color-gray-700, #29435E)',
                                            transition: 'border-color 120ms ease, background-color 120ms ease',
                                        }}
                                    >
                                        <Icon size={17} /> {PAYMENT_METHOD_LABELS[m]}
                                    </button>
                                );
                            })}
                        </div>
                    </div>

                    <div style={{ display: 'grid', gridTemplateColumns: isBulk ? '1fr' : '1fr 1.15fr', gap: '0.75rem' }}>
                        {!isBulk && (
                            <label style={field}>
                                <span className="form-label">จำนวนเงินที่รับจริง (฿)</span>
                                <input
                                    className="form-input mono"
                                    inputMode="decimal"
                                    value={paidAmount}
                                    onChange={e => setPaidAmount(e.target.value)}
                                    style={{ fontVariantNumeric: 'tabular-nums', fontWeight: 600 }}
                                />
                                {!amountOk && <span style={{ color: 'var(--color-danger, #C62828)', fontSize: '0.75rem' }}>กรอกจำนวนเงินมากกว่า 0</span>}
                                {amountOk && amount !== undefined && amountNum !== amount && (
                                    <span style={{ color: 'var(--color-warning, #C2410C)', fontSize: '0.75rem' }}>
                                        ต่างจากยอดบิล {formatCurrency(amount)}
                                    </span>
                                )}
                            </label>
                        )}
                        <label style={field}>
                            <span className="form-label">{method === 'cash' ? 'วันเวลาที่รับเงิน' : 'วันเวลาที่โอน'}</span>
                            <input className="form-input" type="datetime-local" value={when} onChange={e => setWhen(e.target.value)} />
                        </label>
                    </div>

                    {isBulk && (
                        <div style={{
                            padding: '8px 12px',
                            borderRadius: 8,
                            background: 'var(--color-gray-50, #F4F7FB)',
                            border: '1px solid var(--color-gray-200, #DCE5EF)',
                            fontSize: '0.8125rem',
                            color: 'var(--color-gray-600, #3E5872)',
                        }}>
                            ระบบจะบันทึกยอดรับชำระตามยอดเรียกเก็บเต็มของแต่ละรายการ ({labels.length} รายการ)
                        </div>
                    )}

                    {(method === 'cash' || method === 'other') && (
                        <label style={field}>
                            <span className="form-label">ผู้รับเงิน{method === 'cash' ? ' *' : ''}</span>
                            <input className="form-input" value={receivedBy} onChange={e => setReceivedBy(e.target.value)} placeholder="ชื่อผู้รับเงินสด" />
                        </label>
                    )}

                    {method === 'bank_transfer' && (
                        <>
                            <div style={field}>
                                <span className="form-label">เข้าบัญชีธนาคาร</span>
                                {accounts.length > 0 && (
                                    <div role="radiogroup" aria-label="บัญชีที่รับเงิน" style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                                        {accounts.map(a => {
                                            const on = accountId === a.id;
                                            return (
                                                <button
                                                    key={a.id}
                                                    type="button"
                                                    role="radio"
                                                    aria-checked={on}
                                                    onClick={() => setAccountId(a.id)}
                                                    style={{
                                                        display: 'flex',
                                                        alignItems: 'center',
                                                        gap: 10,
                                                        padding: '8px 10px',
                                                        borderRadius: 8,
                                                        cursor: 'pointer',
                                                        font: 'inherit',
                                                        textAlign: 'left',
                                                        border: `1px solid ${on ? 'var(--color-primary, #0A6CC2)' : 'var(--color-gray-200, #DCE5EF)'}`,
                                                        background: on ? 'var(--color-primary-ultra-light, rgba(10, 108, 194, 0.08))' : 'var(--color-white, #FFFFFF)',
                                                        color: 'var(--color-gray-800, #1A3350)',
                                                    }}
                                                >
                                                    <BankLogo short={a.bank_short} size={28} />
                                                    <span style={{ minWidth: 0, flex: 1 }}>
                                                        <span style={{ display: 'block', fontWeight: 600, fontSize: '0.8125rem' }}>
                                                            {a.nickname || a.bank_short} · {a.account_name}
                                                        </span>
                                                        <span style={{ fontSize: '0.75rem', color: 'var(--color-gray-500, #557089)', fontVariantNumeric: 'tabular-nums' }}>
                                                            {maskAccountNumber(a.account_number)}
                                                        </span>
                                                    </span>
                                                    {on && <Check size={15} color="var(--color-primary, #0A6CC2)" />}
                                                </button>
                                            );
                                        })}
                                        <button
                                            type="button"
                                            role="radio"
                                            aria-checked={accountId === ''}
                                            onClick={() => setAccountId('')}
                                            style={{
                                                padding: '7px 10px',
                                                borderRadius: 8,
                                                cursor: 'pointer',
                                                font: 'inherit',
                                                textAlign: 'left',
                                                fontSize: '0.8125rem',
                                                border: `1px solid ${accountId === '' ? 'var(--color-primary, #0A6CC2)' : 'var(--color-gray-200, #DCE5EF)'}`,
                                                background: accountId === '' ? 'var(--color-primary-ultra-light, rgba(10, 108, 194, 0.08))' : 'var(--color-white, #FFFFFF)',
                                                color: 'var(--color-gray-700, #29435E)',
                                            }}
                                        >
                                            ระบุชื่อธนาคาร/บัญชีเอง
                                        </button>
                                    </div>
                                )}
                                {(accounts.length === 0 || accountId === '') && (
                                    <input className="form-input" placeholder="เช่น กสิกรไทย xxx-x-x1234-x" value={bankAccount} onChange={e => setBankAccount(e.target.value)} />
                                )}
                            </div>

                            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.75rem' }}>
                                <label style={field}>
                                    <span className="form-label">เลขอ้างอิงรายการ</span>
                                    <input className="form-input mono" value={reference} onChange={e => setReference(e.target.value)} placeholder="ไม่บังคับ" />
                                </label>
                                <label style={field}>
                                    <span className="form-label">สถานะยอดในบัญชี</span>
                                    <select className="form-input" value={verification} onChange={e => setVerification(e.target.value as PaymentVerification)}>
                                        {(Object.keys(VERIFICATION_LABELS) as PaymentVerification[]).map(v => (
                                            <option key={v} value={v}>{VERIFICATION_LABELS[v]}</option>
                                        ))}
                                    </select>
                                </label>
                            </div>
                        </>
                    )}

                    {method === 'qr_gateway' && (
                        <label style={field}>
                            <span className="form-label">เลขอ้างอิงรายการ</span>
                            <input className="form-input mono" value={reference} onChange={e => setReference(e.target.value)} placeholder="ไม่บังคับ" />
                        </label>
                    )}

                    <label style={field}>
                        <span className="form-label">หมายเหตุเพิ่มเติม</span>
                        <input className="form-input" value={note} onChange={e => setNote(e.target.value)} placeholder="เช่น โอนจากบัญชีญาติ / จ่ายหน้าเคาน์เตอร์" />
                    </label>
                </div>

                <div className="modal-footer" style={{ padding: '14px 20px', borderTop: '1px solid var(--color-gray-200, #DCE5EF)', display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                    <button type="button" className="btn btn-outline" onClick={onClose} disabled={saving}>ยกเลิก</button>
                    <button
                        type="button"
                        className="btn"
                        onClick={() => void submit()}
                        disabled={!canSubmit}
                        style={{
                            background: 'var(--color-success, #15803D)',
                            color: '#FFFFFF',
                            border: 'none',
                            opacity: canSubmit ? 1 : 0.5,
                        }}
                    >
                        {saving ? <Loader2 size={16} className="spin" /> : <Check size={16} />} ยืนยันรับชำระเงิน
                    </button>
                </div>
            </div>
        </div>
    );
}
