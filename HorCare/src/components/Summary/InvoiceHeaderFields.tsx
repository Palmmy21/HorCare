import type { InvoiceHeader } from '../../shared/invoiceTemplate';
import { HEADER_LIMITS } from '../../shared/invoiceTemplate';

const FIELDS: { key: keyof InvoiceHeader; label: string; multiline?: boolean; mono?: boolean }[] = [
    { key: 'title', label: 'ชื่อเอกสาร (หัวใหญ่)' },
    { key: 'subtitle', label: 'บรรทัดรอง' },
    { key: 'issuer_name', label: 'ชื่อผู้ออกบิล' },
    { key: 'issuer_phone', label: 'เบอร์โทร' },
    { key: 'issuer_address', label: 'ที่อยู่', multiline: true },
    { key: 'tax_id', label: 'เลขประจำตัวผู้เสียภาษี', mono: true },
    { key: 'header_note', label: 'ข้อความใต้หัวเอกสาร', multiline: true },
    { key: 'footer', label: 'ข้อความท้ายเอกสาร', multiline: true },
];

/**
 * The header fields of an invoice, as used by the template page and by one bill's edit. An empty field prints its
 * placeholder (the next level down), so the placeholder shows exactly what the tenant would see.
 */
export default function InvoiceHeaderFields({ value, onChange, placeholders = {}, disabled, idPrefix }: {
    value: InvoiceHeader;
    onChange: (next: InvoiceHeader) => void;
    placeholders?: Partial<Record<keyof InvoiceHeader, string>>;
    disabled?: boolean;
    idPrefix: string;
}) {
    return (
        <div className="ih-grid">
            {FIELDS.map(f => {
                const id = `${idPrefix}-${f.key}`;
                const common = {
                    id,
                    className: `form-input${f.mono ? ' mono' : ''}`,
                    value: value[f.key] ?? '',
                    maxLength: HEADER_LIMITS[f.key],
                    placeholder: placeholders[f.key] ?? '',
                    disabled,
                    onChange: (e: { target: { value: string } }) => onChange({ ...value, [f.key]: e.target.value }),
                };
                return (
                    <div key={f.key} className={`ih-field${f.multiline ? ' ih-wide' : ''}`}>
                        <label className="form-label" htmlFor={id}>{f.label}</label>
                        {f.multiline ? <textarea rows={2} {...common} /> : <input type="text" {...common} />}
                    </div>
                );
            })}
        </div>
    );
}
