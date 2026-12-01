import { useMemo, useState } from 'react';
import { FileText, Loader2, RotateCcw, Save } from 'lucide-react';
import { toast } from 'react-hot-toast';
import type { BillLanguage, DormConfig, MonthlyBill, Room } from '../../types';
import { useBankAccounts } from '../../hooks/useBankAccounts';
import { issuerFor } from '../../shared/billIssuer';
import {
    ACCENT_PRESETS, DEFAULT_ACCENT, cleanInvoiceTemplate, resolveInvoiceLayout,
    type InvoiceShowKey, type InvoiceTemplate,
} from '../../shared/invoiceTemplate';
import { LANGUAGE_OPTIONS } from '../../utils/i18n/billTranslations';
import { PaperSheet } from '../Documents/PaperSheet';
import { InvoiceDocument } from '../Documents/InvoiceDocument';
import InvoiceHeaderFields from './InvoiceHeaderFields';

const SWITCHES: { key: InvoiceShowKey; label: string; hint: string }[] = [
    { key: 'show_logo', label: 'โลโก้', hint: 'โลโก้ที่ตั้งไว้ในหน้าตั้งค่า' },
    { key: 'show_meter', label: 'เลขมิเตอร์', hint: 'เลขก่อน → หลัง ใต้ค่าน้ำ ค่าไฟ' },
    { key: 'show_amount_words', label: 'จำนวนเงินตัวอักษร', hint: 'เช่น (สามพันห้าร้อยบาทถ้วน)' },
    { key: 'show_payment', label: 'ช่องทางชำระเงินและ QR', hint: 'บัญชีรับเงินหลักพร้อม QR ยอดเงิน' },
    { key: 'show_signature', label: 'ลายเซ็นผู้ออกเอกสาร', hint: 'ลายเซ็นที่บันทึกไว้ในคลังเอกสาร' },
];

/** A bill to show the template on when the property has none yet. */
function sampleBill(month: string): MonthlyBill {
    const now = new Date().toISOString();
    return {
        id: 'sample', room_id: 'sample', room_number: '101', month,
        prev_elec: 1250, curr_elec: 1370, elec_units: 120, elec_bill: 960,
        prev_water: 340, curr_water: 352, water_units: 12, water_bill: 216,
        water_flat_amount: 0, water_excess_units: 0, water_excess_amount: 0,
        common_fee: 0, room_rent: 3500, total_bill: 4676,
        is_saved: true, is_locked: false, is_notified: false, created_at: now, updated_at: now,
    };
}

/**
 * เรียกเก็บและรับเงิน → ใบแจ้งหนี้: the property's own invoice template. The header (title, issuer, tax id, a note), the
 * footer, the accent colour and which parts print, with a live A4 preview. Every bill, the bulk export and the tenant
 * portal use it; one bill can still change its own header in แก้ไขบิล.
 */
export default function InvoiceTemplatePage({ config, bills, rooms, currentMonth, onSaveConfig, uid, buildingId, canEdit = true }: {
    config: DormConfig;
    bills: MonthlyBill[];
    rooms: Room[];
    currentMonth: string;
    onSaveConfig: (c: DormConfig) => Promise<void> | void;
    uid?: string;
    buildingId?: string;
    canEdit?: boolean;
}) {
    const bc = config.bill_customization;
    const saved = bc?.invoice_template;
    const [form, setForm] = useState<InvoiceTemplate>(() => ({ ...(saved ?? {}) }));
    const [busy, setBusy] = useState(false);
    const [lang, setLang] = useState<BillLanguage>(bc?.default_language || 'th');
    const { activeAccounts } = useBankAccounts(uid ?? null, buildingId ?? null);
    const payTo = activeAccounts.find(a => a.is_default) ?? activeAccounts[0] ?? null;

    const cleaned = cleanInvoiceTemplate(form);
    const dirty = JSON.stringify(cleaned ?? null) !== JSON.stringify(cleanInvoiceTemplate(saved) ?? null);

    // the newest bill of the month on screen (else any), so the preview shows real lines; a sample when there are none
    const preview = useMemo(() => {
        const sorted = [...bills].sort((a, b) => b.month.localeCompare(a.month) || (b.updated_at || '').localeCompare(a.updated_at || ''));
        const real = sorted.find(b => b.month === currentMonth) ?? sorted[0];
        // the bill's own header is left out: the preview shows the template
        return real ? { ...real, invoice_header: null } : sampleBill(currentMonth);
    }, [bills, currentMonth]);
    const room = rooms.find(r => r.id === preview.room_id);
    const issuer = issuerFor(bc, room?.building_name);
    const base = resolveInvoiceLayout(null, null, issuer);
    const accent = form.accent_color && /^#[0-9a-f]{6}$/i.test(form.accent_color) ? form.accent_color : DEFAULT_ACCENT;

    const save = async () => {
        setBusy(true);
        try {
            const nextBc = { ...(bc ?? { dorm_name: '', dorm_address: '', dorm_phone: '', footer_text: '', due_day: 5 }) };
            if (cleaned) nextBc.invoice_template = cleaned; else delete nextBc.invoice_template;
            await onSaveConfig({ ...config, bill_customization: nextBc });
            setForm({ ...(cleaned ?? {}) });
            toast.success('บันทึกแม่แบบใบแจ้งหนี้แล้ว');
        } catch {
            toast.error('บันทึกไม่สำเร็จ ลองใหม่อีกครั้ง');
        } finally {
            setBusy(false);
        }
    };

    return (
        <div className="it-page">
            <div className="page-header it-head">
                <div>
                    <h1 className="page-title" style={{ display: 'flex', alignItems: 'center', gap: 8 }}><FileText size={22} aria-hidden /> ใบแจ้งหนี้</h1>
                    <p className="page-subtitle">ปรับหัวเอกสาร ข้อความ สี และส่วนที่แสดงในใบแจ้งหนี้ของทุกห้อง ทั้งที่พิมพ์ ส่ง LINE และในพอร์ทัลผู้เช่า</p>
                </div>
                {canEdit && (
                    <div className="it-actions">
                        <button type="button" className="btn btn-secondary" disabled={busy || !cleaned} onClick={() => setForm({})} title="ล้างทุกช่อง กลับไปใช้แบบมาตรฐาน">
                            <RotateCcw size={16} aria-hidden /> แบบมาตรฐาน
                        </button>
                        <button type="button" className="btn btn-primary" disabled={busy || !dirty} onClick={() => void save()}>
                            {busy ? <Loader2 size={16} className="pp-spin" aria-hidden /> : <Save size={16} aria-hidden />} บันทึกแม่แบบ
                        </button>
                    </div>
                )}
            </div>

            <div className="it-layout">
                <div className="it-form">
                    <section className="card it-card">
                        <h2 className="it-title">หัวเอกสารและข้อความ</h2>
                        <InvoiceHeaderFields
                            idPrefix="it" value={form} disabled={!canEdit}
                            onChange={h => setForm(f => ({ ...f, ...h }))}
                            placeholders={{
                                title: 'ใบแจ้งหนี้ (ตามภาษาผู้เช่า)', subtitle: 'Invoice',
                                issuer_name: base.issuer.name || 'HorCare', issuer_address: base.issuer.address || 'ไม่แสดง',
                                issuer_phone: base.issuer.phone || 'ไม่แสดง', tax_id: 'ไม่แสดง', header_note: 'ไม่แสดง',
                                footer: 'เอกสารนี้ออกโดยระบบ HorCare · หากชำระแล้วโปรดเก็บหลักฐานการโอนไว้',
                            }}
                        />
                        <p className="be-hint">เว้นว่าง = ใช้ข้อมูลจากหน้าตั้งค่า (ชื่อ ที่อยู่ เบอร์โทรของสถานที่/ตึก) และคำมาตรฐานตามภาษาของผู้เช่า แต่ละบิลยังแก้หัวของตัวเองได้ที่ ออกบิล &amp; ส่งบิล → แก้ไขบิล</p>
                    </section>

                    <section className="card it-card">
                        <h2 className="it-title">สีของเอกสาร</h2>
                        <div className="it-colors" role="radiogroup" aria-label="สีของเอกสาร">
                            {ACCENT_PRESETS.map(c => (
                                <button key={c} type="button" role="radio" aria-checked={accent.toLowerCase() === c.toLowerCase()} aria-label={c}
                                    className={`it-swatch${accent.toLowerCase() === c.toLowerCase() ? ' is-on' : ''}`} style={{ background: c }}
                                    disabled={!canEdit} onClick={() => setForm(f => ({ ...f, accent_color: c }))} />
                            ))}
                            <label className="it-custom-color">
                                <input type="color" value={accent} disabled={!canEdit} onChange={e => setForm(f => ({ ...f, accent_color: e.target.value }))} aria-label="เลือกสีเอง" />
                                <span className="mono">{accent.toUpperCase()}</span>
                            </label>
                        </div>
                        <p className="be-hint">ใช้กับชื่อเอกสาร เส้นใต้หัว และยอดชำระทั้งสิ้น</p>
                    </section>

                    <section className="card it-card">
                        <h2 className="it-title">ส่วนที่แสดง</h2>
                        <div className="it-switches">
                            {SWITCHES.map(s => (
                                <label key={s.key} className="it-switch">
                                    <input type="checkbox" checked={form[s.key] !== false} disabled={!canEdit}
                                        onChange={e => setForm(f => ({ ...f, [s.key]: e.target.checked }))} />
                                    <span><b>{s.label}</b><small>{s.hint}</small></span>
                                </label>
                            ))}
                        </div>
                        <div className="ih-field" style={{ marginTop: 'var(--space-3)' }}>
                            <label className="form-label" htmlFor="it-role">ตำแหน่งใต้ลายเซ็น</label>
                            <input id="it-role" className="form-input" maxLength={60} value={form.signer_role ?? ''} disabled={!canEdit}
                                placeholder="ผู้ออกเอกสาร" onChange={e => setForm(f => ({ ...f, signer_role: e.target.value }))} />
                        </div>
                    </section>
                </div>

                <div className="it-preview">
                    <div className="it-preview-bar">
                        <span>ตัวอย่าง{preview.id === 'sample' ? ' (บิลสมมุติ)' : ` · ห้อง ${preview.room_number}`}</span>
                        <select className="form-input it-lang" value={lang} onChange={e => setLang(e.target.value as BillLanguage)} aria-label="ภาษาตัวอย่าง">
                            {LANGUAGE_OPTIONS.map(o => <option key={o.code} value={o.code}>{o.flag} {o.nativeName}</option>)}
                        </select>
                    </div>
                    <PaperSheet>
                        <InvoiceDocument
                            bill={preview} issuer={issuer} unitWord="ห้อง" placeName={room?.building_name}
                            due={bc} room={room} payTo={payTo} lang={lang}
                            secondLang={bc?.bilingual_mode ? bc.secondary_language || 'en' : null}
                            template={form}
                        />
                    </PaperSheet>
                </div>
            </div>
        </div>
    );
}
