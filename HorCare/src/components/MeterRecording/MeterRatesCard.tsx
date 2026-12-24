import { useState } from 'react';
import { Zap, Droplets, Pencil, Save, X } from 'lucide-react';
import { toast } from 'react-hot-toast';
import type { DormConfig, Room } from '../../types';
import {
    applyMeterRates, commWaterOf, meterRateFormOf, meterRateScope, waterRateLabel,
    type MeterRateForm, type WaterRateForm,
} from '../../utils/meterRates';

interface MeterRatesCardProps {
    config: DormConfig;
    rooms: Room[];
    /** Same saveConfig the settings page uses. Omit to show the rates read-only (maid / staff without property.update). */
    onSaveConfig?: (config: DormConfig) => Promise<void> | void;
    unitName?: string;
}

const inputStyle: React.CSSProperties = { width: '100%', maxWidth: '160px', padding: '0.625rem 0.75rem', fontSize: '1rem', minHeight: '44px' };
const labelStyle: React.CSSProperties = { display: 'flex', flexDirection: 'column', gap: '0.25rem', fontSize: '0.8125rem' };

/**
 * Per-unit water and electricity rates shown on the meter page, editable in place.
 * Saves config.electricity_rate / water_config / commercial_water_config through saveConfig,
 * so the settings page and every unlocked bill of this month follow in one save.
 */
export default function MeterRatesCard({ config, rooms, onSaveConfig, unitName = 'ห้อง' }: MeterRatesCardProps) {
    const scope = meterRateScope(config, rooms);
    const [editing, setEditing] = useState(false);
    const [saving, setSaving] = useState(false);
    const [form, setForm] = useState<MeterRateForm>(() => meterRateFormOf(config, scope));

    const startEdit = () => {
        setForm(meterRateFormOf(config, scope));
        setEditing(true);
    };

    const setWater = (key: 'dorm_water' | 'comm_water', patch: Partial<WaterRateForm>) =>
        setForm(prev => (prev[key] ? { ...prev, [key]: { ...prev[key]!, ...patch } } : prev));

    const save = async () => {
        if (!onSaveConfig) return;
        const result = applyMeterRates(config, form);
        if ('error' in result) {
            toast.error(result.error);
            return;
        }
        setSaving(true);
        try {
            await onSaveConfig(result.config);
            toast.success('บันทึกอัตราแล้ว หน้าตั้งค่าและบิลเดือนนี้ที่ยังไม่ปิดยอดใช้อัตราใหม่แล้ว');
            setEditing(false);
        } catch (err) {
            console.error('Failed to save rates from meter page:', err);
            toast.error('บันทึกอัตราไม่สำเร็จ กรุณาลองใหม่');
        } finally {
            setSaving(false);
        }
    };

    const waterEditor = (key: 'dorm_water' | 'comm_water', title: string) => {
        const w = form[key];
        if (!w) return null;
        return (
            <div className="form-group" style={{ marginBottom: '0.75rem' }}>
                <label className="form-label" style={{ display: 'flex', alignItems: 'center', gap: '0.375rem' }}>
                    <Droplets size={15} color="#0A6CC2" /> {title}
                </label>
                <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', marginBottom: '0.5rem' }}>
                    <button type="button" className={`btn btn-sm ${w.type === 'normal' ? 'btn-primary' : 'btn-outline'}`}
                        onClick={() => setWater(key, { type: 'normal' })}>คิดตามจริง (บาท/หน่วย)</button>
                    <button type="button" className={`btn btn-sm ${w.type === 'flat_rate_tier' ? 'btn-primary' : 'btn-outline'}`}
                        onClick={() => setWater(key, { type: 'flat_rate_tier' })}>เหมาจ่าย + ส่วนเกิน</button>
                </div>
                {w.type === 'normal' ? (
                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                        <input type="number" min={0} step="any" inputMode="decimal" className="form-input mono" style={inputStyle}
                            aria-label={`${title} บาทต่อหน่วย`}
                            value={w.unit_rate} onChange={e => setWater(key, { unit_rate: e.target.value })} />
                        <span className="form-hint" style={{ margin: 0 }}>บาท/หน่วย</span>
                    </div>
                ) : (
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))', gap: '0.75rem' }}>
                        <label style={labelStyle}>ราคาเหมาจ่าย (บาท)
                            <input type="number" min={0} step="any" inputMode="decimal" className="form-input mono" style={inputStyle}
                                value={w.flat_price} onChange={e => setWater(key, { flat_price: e.target.value })} />
                        </label>
                        <label style={labelStyle}>หน่วยที่รวมในเหมา
                            <input type="number" min={0} step="any" inputMode="decimal" className="form-input mono" style={inputStyle}
                                value={w.flat_limit_unit} onChange={e => setWater(key, { flat_limit_unit: e.target.value })} />
                        </label>
                        <label style={labelStyle}>ส่วนเกิน (บาท/หน่วย)
                            <input type="number" min={0} step="any" inputMode="decimal" className="form-input mono" style={inputStyle}
                                value={w.excess_unit_rate} onChange={e => setWater(key, { excess_unit_rate: e.target.value })} />
                        </label>
                    </div>
                )}
            </div>
        );
    };

    const bothWater = scope.usesDormWater && scope.usesCommWater;
    const dormTitle = bothWater ? `ค่าน้ำ — ${unitName}หอพัก` : 'ค่าน้ำ';
    const commTitle = bothWater ? `ค่าน้ำ — ${unitName}พาณิชย์` : 'ค่าน้ำ';

    return (
        <div className="card" data-testid="meter-rates" style={{
            padding: '0.75rem 1rem', marginBottom: '1rem', borderRadius: '12px',
            border: '1px solid var(--color-border, #DCE5EF)', background: 'var(--color-surface, #fff)',
        }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', flexWrap: 'wrap' }}>
                <span style={{ fontWeight: 700, fontSize: '0.875rem' }}>อัตราต่อหน่วย</span>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.25rem', fontSize: '0.875rem' }}>
                    <Zap size={14} color="#F59E2E" /> ไฟ {config.electricity_rate} ฿/หน่วย
                </span>
                {scope.usesDormWater && (
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.25rem', fontSize: '0.875rem' }}>
                        <Droplets size={14} color="#0A6CC2" /> น้ำ{bothWater ? `${unitName}หอพัก` : ''} {waterRateLabel(config.water_config)}
                    </span>
                )}
                {scope.usesCommWater && (
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.25rem', fontSize: '0.875rem' }}>
                        <Droplets size={14} color="#0A6CC2" /> น้ำ{bothWater ? `${unitName}พาณิชย์` : ''} {waterRateLabel(commWaterOf(config))}
                    </span>
                )}
                {onSaveConfig && !editing && (
                    <button type="button" className="btn btn-outline btn-sm" onClick={startEdit}
                        style={{ marginLeft: 'auto', display: 'inline-flex', alignItems: 'center', gap: '0.375rem' }}>
                        <Pencil size={14} /> แก้อัตรา
                    </button>
                )}
            </div>

            {scope.customRooms.length > 0 && (
                <p className="form-hint" style={{ margin: '0.375rem 0 0' }}>
                    {scope.customRooms.length} {unitName}ใช้อัตราเฉพาะของ{unitName}เอง ({scope.customRooms.slice(0, 5).map(r => r.room_number).join(', ')}{scope.customRooms.length > 5 ? ' …' : ''}) แก้ได้ที่หน้าจัดการ{unitName}
                </p>
            )}

            {editing && (
                <div style={{ marginTop: '0.75rem', paddingTop: '0.75rem', borderTop: '1px solid var(--color-border, #DCE5EF)' }}>
                    <div className="form-group" style={{ marginBottom: '0.75rem' }}>
                        <label className="form-label" style={{ display: 'flex', alignItems: 'center', gap: '0.375rem' }}>
                            <Zap size={15} color="#F59E2E" /> ค่าไฟ
                        </label>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                            <input type="number" min={0} step="any" inputMode="decimal" className="form-input mono" style={inputStyle}
                                aria-label="ค่าไฟ บาทต่อหน่วย"
                                value={form.electricity_rate} onChange={e => setForm(prev => ({ ...prev, electricity_rate: e.target.value }))} />
                            <span className="form-hint" style={{ margin: 0 }}>บาท/หน่วย</span>
                        </div>
                    </div>
                    {waterEditor('dorm_water', dormTitle)}
                    {waterEditor('comm_water', commTitle)}
                    <p className="form-hint" style={{ margin: '0 0 0.75rem' }}>
                        เป็นอัตราเดียวกับหน้าตั้งค่า กดบันทึกครั้งเดียว หน้าตั้งค่าและบิลเดือนนี้ที่ยังไม่ปิดยอดจะใช้อัตราใหม่ทันที บิลที่ปิดยอดแล้วไม่เปลี่ยน
                    </p>
                    <div style={{ display: 'flex', gap: '0.5rem' }}>
                        <button type="button" className="btn btn-primary btn-sm" onClick={save} disabled={saving}
                            style={{ display: 'inline-flex', alignItems: 'center', gap: '0.375rem', fontWeight: 700 }}>
                            <Save size={14} /> {saving ? 'กำลังบันทึก…' : 'บันทึกอัตรา'}
                        </button>
                        <button type="button" className="btn btn-outline btn-sm" onClick={() => setEditing(false)} disabled={saving}
                            style={{ display: 'inline-flex', alignItems: 'center', gap: '0.375rem' }}>
                            <X size={14} /> ยกเลิก
                        </button>
                    </div>
                </div>
            )}
        </div>
    );
}
