import { CheckCircle2, XCircle, HelpCircle } from 'lucide-react';
import type { SlipCheck, SlipChecks } from '../../types';

interface Props {
    checks: SlipChecks;
    /** What was read from the slip, shown next to the checks in the full view. */
    read?: { sender?: string; receiverName?: string; receiverAccount?: string; datetime?: string; amount?: number };
    expectedAmount?: number;
    compact?: boolean;
}

const LABELS: { key: keyof SlipChecks; label: string }[] = [
    { key: 'amount', label: 'ยอดเงิน' },
    { key: 'receiver_name', label: 'ชื่อผู้รับ' },
    { key: 'receiver_account', label: 'เลขบัญชี' },
    { key: 'datetime', label: 'วัน-เวลา' },
    { key: 'duplicate', label: 'สลิปไม่ซ้ำ' },
    { key: 'qr', label: 'QR สลิป' },
];

const STYLE: Record<SlipCheck, { color: string; bg: string; Icon: React.ElementType; hint: string }> = {
    pass: {
        color: 'var(--color-success, #15803D)',
        bg: 'var(--color-success-ultra-light, rgba(21, 128, 61, 0.09))',
        Icon: CheckCircle2,
        hint: 'ตรงกัน',
    },
    fail: {
        color: 'var(--color-danger, #C62828)',
        bg: 'var(--color-danger-ultra-light, rgba(198, 40, 40, 0.08))',
        Icon: XCircle,
        hint: 'ไม่ตรงกัน',
    },
    unknown: {
        color: 'var(--color-gray-600, #3E5872)',
        bg: 'var(--color-gray-100, #EBF1F7)',
        Icon: HelpCircle,
        hint: 'อ่านไม่ได้ / เทียบไม่ได้',
    },
};

const QR_HINT: Record<SlipCheck, string> = {
    pass: 'เป็น QR ของสลิปจริง รหัสตรวจสอบถูกต้อง และตรงกับข้อมูลที่พิมพ์บนสลิป',
    fail: 'QR ไม่ใช่ของสลิป รหัสตรวจสอบผิด หรือไม่ตรงกับข้อมูลบนสลิป — อาจเป็นสลิปปลอม',
    unknown: 'อ่าน QR ไม่ได้',
};

const fmtTime = (iso?: string) => (iso ? new Date(iso).toLocaleString('th-TH', { dateStyle: 'medium', timeStyle: 'short' }) : undefined);

/** Result of comparing a slip with the bill and the property's receiving accounts. */
export default function SlipChecksPanel({ checks, read, expectedAmount, compact = false }: Props) {
    const chips = (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
            {LABELS.filter(l => !(compact && l.key === 'duplicate')).map(({ key, label }) => {
                const s = STYLE[checks[key] ?? 'unknown'];
                return (
                    <span
                        key={key}
                        title={`${label}: ${key === 'qr' ? QR_HINT[checks.qr ?? 'unknown'] : s.hint}`}
                        style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 4,
                            fontSize: compact ? '0.6875rem' : '0.75rem',
                            fontWeight: 600,
                            color: s.color,
                            background: s.bg,
                            borderRadius: 6,
                            padding: compact ? '2px 6px' : '3px 8px',
                            whiteSpace: 'nowrap',
                        }}
                    >
                        <s.Icon size={compact ? 11 : 13} /> {label}
                    </span>
                );
            })}
        </div>
    );
    if (compact || !read) return chips;

    const rows: [string, string | undefined][] = [
        ['ยอดในสลิป', read.amount != null ? `฿${read.amount.toLocaleString('th-TH', { minimumFractionDigits: 2 })}${expectedAmount != null ? ` (ตามบิล ฿${expectedAmount.toLocaleString('th-TH', { minimumFractionDigits: 2 })})` : ''}` : undefined],
        ['ผู้โอน', read.sender],
        ['ผู้รับเงิน', read.receiverName],
        ['บัญชีผู้รับ', read.receiverAccount],
        ['วัน-เวลาโอน', fmtTime(read.datetime)],
    ];
    return (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div>
                <div style={{ fontSize: '0.75rem', fontWeight: 500, color: 'var(--color-gray-500, #557089)', marginBottom: 6 }}>
                    ผลการตรวจหลักฐาน 6 รายการ
                </div>
                {chips}
            </div>

            <div style={{
                border: '1px solid var(--color-gray-200, #DCE5EF)',
                borderRadius: 8,
                overflow: 'hidden',
                fontSize: '0.8125rem',
            }}>
                {rows.map(([k, v], idx) => (
                    <div
                        key={k}
                        style={{
                            display: 'flex',
                            alignItems: 'baseline',
                            justifyContent: 'space-between',
                            gap: 12,
                            padding: '8px 12px',
                            borderTop: idx > 0 ? '1px solid var(--color-gray-100, #EBF1F7)' : 'none',
                        }}
                    >
                        <span style={{ color: 'var(--color-gray-500, #557089)', flexShrink: 0 }}>{k}</span>
                        <span style={{
                            color: v ? 'var(--color-gray-900, #102A43)' : 'var(--color-gray-400, #8FA3B8)',
                            fontWeight: v ? 500 : 400,
                            textAlign: 'right',
                            fontVariantNumeric: 'tabular-nums',
                        }}>
                            {v ?? 'ไม่ระบุ / อ่านไม่ได้'}
                        </span>
                    </div>
                ))}
            </div>

            <p style={{ margin: 0, fontSize: '0.75rem', color: 'var(--color-gray-500, #557089)', lineHeight: 1.5 }}>
                ข้อมูลข้างต้นสกัดจากภาพสลิปเพื่อช่วยตรวจสอบเบื้องต้น แนะนำให้ตรวจยอดเงินเข้าบัญชีธนาคารจริงควบคู่ด้วย
            </p>
        </div>
    );
}
