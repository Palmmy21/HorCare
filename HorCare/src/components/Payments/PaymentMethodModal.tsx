import { useState } from 'react';
import { X, Banknote, Landmark, QrCode, MoreHorizontal, Check, Loader2, RefreshCw, Globe2, ArrowRight } from 'lucide-react';
import { CURRENCIES, DEFAULT_ACCEPTED, currencyInfo, formatMoney, formatRate, fromThb, toThb } from '../../shared/currency';
import { useFxRates } from '../../hooks/useFxRates';
import { openView } from '../../utils/openView';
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
    /** Currencies offered besides baht (the property's choice on the exchange-rates page). */
    acceptedCurrencies?: string[];
    onConfirm: (fields: PaymentRecordFields) => Promise<void>;
    onClose: () => void;
}

const thDateTime = (iso?: string) => {
    if (!iso) return '';
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? '' : d.toLocaleString('th-TH', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
};

function toLocalInput(d: Date): string {
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export default function PaymentMethodModal({
    labels, amount, defaultMethod = 'cash', defaultReference = '', receiverName, accounts = [], defaultAccountId, onConfirm, onClose,
    acceptedCurrencies,
}: PaymentMethodModalProps) {
    const isBulk = amount === undefined;
    // ── currency: baht, or the amount received in another currency at a rate (baht per unit) ──
    const [currency, setCurrency] = useState('THB');
    const [foreignAmount, setForeignAmount] = useState('');
    const [rateText, setRateText] = useState('');
    const [rateEdited, setRateEdited] = useState(false);
    const foreign = currency !== 'THB';
    const fx = useFxRates(!isBulk);
    const liveRate = foreign ? fx.snap?.rates[currency] : undefined;
    const rateNum = Number(rateEdited ? rateText : liveRate ?? rateText);
    const rateOk = !foreign || (Number.isFinite(rateNum) && rateNum > 0);
    const foreignNum = Number(foreignAmount.replace(/,/g, ''));
    const offered = Array.from(new Set(['THB', ...(acceptedCurrencies?.length ? acceptedCurrencies : DEFAULT_ACCEPTED)])).filter(c => CURRENCIES.some(x => x.code === c));
    const pickCurrency = (code: string) => {
        setCurrency(code);
        setRateEdited(false);
        setRateText('');
        const r = fx.snap?.rates[code];
        setForeignAmount(code !== 'THB' && r && amount ? String(fromThb(amount, code, r)) : '');
    };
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

    // in another currency the baht received is worked out from the amount and the rate
    // a gap smaller than the currency's smallest coin (e.g. $132.80 at 35.2113 = ฿4,676.06 for a ฿4,676 bill) is the bill paid in full
    const converted = foreign && rateOk && foreignNum > 0 ? toThb(foreignNum, rateNum) : 0;
    const coin = rateNum * 10 ** -currencyInfo(currency).decimals;
    const amountNum = foreign
        ? (amount !== undefined && converted > 0 && Math.abs(converted - amount) <= coin / 2 + 0.005 ? amount : converted)
        : Number(paidAmount);
    const amountOk = isBulk || (foreign ? foreignNum > 0 && rateOk : paidAmount !== '' && Number.isFinite(amountNum) && amountNum > 0);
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
                // always written, so a baht payment after an undone foreign one is not read as foreign
                paid_currency: isBulk ? undefined : currency,
                ...(foreign && !isBulk ? {
                    paid_foreign_amount: foreignNum,
                    fx_rate: rateNum,
                    fx_source: rateEdited || liveRate === undefined ? 'manual' : fx.snap?.source,
                    fx_rate_at: rateEdited || liveRate === undefined ? iso : fx.snap?.updated_at,
                } : {}),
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

                    {!isBulk && (
                        <div style={field}>
                            <span className="form-label" style={{ display: 'flex', alignItems: 'center', gap: 6 }}><Globe2 size={14} aria-hidden /> สกุลเงินที่รับ</span>
                            <div role="radiogroup" aria-label="สกุลเงินที่รับ" style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                                {offered.map(c => {
                                    const info = currencyInfo(c);
                                    const on = currency === c;
                                    return (
                                        <button key={c} type="button" role="radio" aria-checked={on} onClick={() => pickCurrency(c)} title={info.name}
                                            style={{
                                                display: 'inline-flex', alignItems: 'center', gap: 4, minHeight: 34, padding: '0 10px', borderRadius: 999, cursor: 'pointer',
                                                font: 'inherit', fontSize: '0.8125rem', fontWeight: on ? 600 : 500,
                                                border: `1px solid ${on ? 'var(--color-primary, #0A6CC2)' : 'var(--color-gray-200, #DCE5EF)'}`,
                                                background: on ? 'var(--color-primary-ultra-light, rgba(10, 108, 194, 0.08))' : 'var(--color-white, #FFFFFF)',
                                                color: on ? 'var(--color-primary, #0A6CC2)' : 'var(--color-gray-700, #29435E)',
                                            }}>
                                            <span aria-hidden>{info.flag}</span> {c}
                                        </button>
                                    );
                                })}
                                <select className="form-input" aria-label="สกุลเงินอื่น" value={offered.includes(currency) ? '' : currency}
                                    onChange={e => e.target.value && pickCurrency(e.target.value)} style={{ width: 'auto', minHeight: 34, padding: '0 8px', fontSize: '0.8125rem' }}>
                                    <option value="">อื่นๆ…</option>
                                    {CURRENCIES.filter(c => !offered.includes(c.code)).map(c => <option key={c.code} value={c.code}>{c.flag} {c.code} · {c.name}</option>)}
                                </select>
                            </div>
                            {foreign && (
                                <div style={{ marginTop: 4, padding: '10px 12px', borderRadius: 8, background: 'var(--color-gray-50, #F4F7FB)', border: '1px solid var(--color-gray-200, #DCE5EF)', display: 'flex', flexDirection: 'column', gap: 6 }}>
                                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                                        <span style={{ fontSize: '0.8125rem', color: 'var(--color-gray-700, #29435E)' }}>1 {currency} =</span>
                                        <input className="form-input mono" inputMode="decimal" aria-label={`อัตรา บาทต่อ 1 ${currency}`}
                                            value={rateEdited ? rateText : liveRate !== undefined ? formatRate(liveRate).replace(/,/g, '') : rateText}
                                            onChange={e => { setRateEdited(true); setRateText(e.target.value.replace(/[^\d.]/g, '')); }}
                                            style={{ width: 120, minHeight: 34, fontWeight: 600 }} />
                                        <span style={{ fontSize: '0.8125rem', color: 'var(--color-gray-700, #29435E)' }}>บาท</span>
                                        <button type="button" className="btn btn-ghost btn-sm" onClick={() => { setRateEdited(false); void fx.refresh(); }} disabled={fx.loading} title="ดึงอัตราล่าสุด">
                                            <RefreshCw size={14} className={fx.loading ? 'spin' : undefined} /> อัตราล่าสุด
                                        </button>
                                    </div>
                                    <span style={{ fontSize: '0.75rem', color: 'var(--color-gray-500, #557089)', lineHeight: 1.5 }}>
                                        {rateEdited ? 'ใช้อัตราที่กรอกเอง (เช่น อัตรารับซื้อของธนาคาร/ร้านแลกเงิน)'
                                            : liveRate !== undefined ? `อัตรากลางจาก ${fx.snap?.source} · อัปเดต ${thDateTime(fx.snap?.updated_at)} — แก้ได้ถ้าธนาคารให้อัตราอื่น`
                                            : fx.error ? 'ดึงอัตราออนไลน์ไม่ได้ กรุณากรอกอัตราที่ใช้จริง' : 'กำลังดึงอัตราล่าสุด…'}
                                    </span>
                                    {amount !== undefined && rateOk && (
                                        <button type="button" className="btn btn-ghost btn-sm" style={{ alignSelf: 'flex-start' }} onClick={() => setForeignAmount(String(fromThb(amount, currency, rateNum)))}>
                                            ยอดบิล {formatCurrency(amount)} ≈ {formatMoney(fromThb(amount, currency, rateNum), currency)} · ใช้ยอดนี้
                                        </button>
                                    )}
                                    <button type="button" className="btn btn-ghost btn-sm" style={{ alignSelf: 'flex-start', color: 'var(--color-primary, #0A6CC2)' }} onClick={() => { onClose(); openView('currency'); }}>
                                        ดูอัตราทั้งหมด / ตั้งค่าสกุลเงิน <ArrowRight size={13} />
                                    </button>
                                </div>
                            )}
                        </div>
                    )}

                    <div style={{ display: 'grid', gridTemplateColumns: isBulk ? '1fr' : '1fr 1.15fr', gap: '0.75rem' }}>
                        {!isBulk && foreign && (
                            <label style={field}>
                                <span className="form-label">จำนวนที่รับ ({currencyInfo(currency).code})</span>
                                <input
                                    className="form-input mono"
                                    inputMode="decimal"
                                    value={foreignAmount}
                                    onChange={e => setForeignAmount(e.target.value.replace(/[^\d.,]/g, ''))}
                                    style={{ fontVariantNumeric: 'tabular-nums', fontWeight: 600 }}
                                    aria-label={`จำนวนเงินที่รับเป็น ${currency}`}
                                />
                                {foreignNum > 0 && rateOk && (
                                    <span style={{ fontSize: '0.75rem', color: amount !== undefined && Math.abs(amountNum - amount) >= 0.01 ? 'var(--color-warning, #C2410C)' : 'var(--color-success, #15803D)' }}>
                                        = {formatCurrency(amountNum)}{amount !== undefined && Math.abs(amountNum - amount) >= 0.01 ? ` (ต่างจากบิล ${formatCurrency(amountNum - amount)})` : ' ตรงกับยอดบิล'}
                                    </span>
                                )}
                            </label>
                        )}
                        {!isBulk && !foreign && (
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
