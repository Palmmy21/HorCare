import { useState } from 'react';
import { Zap, Droplets, Pencil, Save, X, ChevronDown, ChevronUp } from 'lucide-react';
import { toast } from 'react-hot-toast';
import type { DormConfig, Room } from '../../types';
import { getEffectiveRates } from '../../utils/calculations';
import {
    applyMeterRates, commWaterOf, meterRateFormOf, meterRateScope, utilityLabel, MODE_LABEL,
    type MeterRateForm, type Mode, type RatesPatch, type RoomModeChange, type UtilityForm,
} from '../../utils/meterRates';

export type SaveRates = (rates: RatesPatch, roomModes: RoomModeChange[]) => Promise<{ repriced: boolean } | void>;

interface MeterRatesCardProps {
    config: DormConfig;
    rooms: Room[];
    /** Saves through /api/rates (checks who may, writes the audit log). Omit to show the rates read-only. */
    onSaveRates?: SaveRates;
    unitName?: string;
}

const inputStyle: React.CSSProperties = { width: '100%', maxWidth: '160px', padding: '0.625rem 0.75rem', fontSize: '16px', minHeight: '44px' };
const labelStyle: React.CSSProperties = { display: 'flex', flexDirection: 'column', gap: '0.25rem', fontSize: '0.8125rem' };
const selectStyle: React.CSSProperties = { width: '100%', minHeight: '44px', fontSize: '16px', padding: '0.5rem' };
const chip: React.CSSProperties = { display: 'inline-flex', alignItems: 'center', gap: '0.25rem', fontSize: '0.875rem' };

type UtilityKey = 'elec' | 'dorm_water' | 'comm_water';
type RoomForm = MeterRateForm['rooms'][string];

/**
 * Water and electricity rates on the meter page, editable in place: the default way each is billed
 * (คิดตามจริง / เหมาจ่าย) with both modes' numbers, and each room's choice. One save updates the settings page,
 * the rooms and this month's open bills.
 */
export default function MeterRatesCard({ config, rooms, onSaveRates, unitName = 'ห้อง' }: MeterRatesCardProps) {
    const scope = meterRateScope(config, rooms);
    const [editing, setEditing] = useState(false);
    const [showRooms, setShowRooms] = useState(false);
    const [saving, setSaving] = useState(false);
    const [form, setForm] = useState<MeterRateForm>(() => meterRateFormOf(config, scope));

    const startEdit = () => {
        setForm(meterRateFormOf(config, scope));
        setEditing(true);
    };

    const setUtility = (key: UtilityKey, patch: Partial<UtilityForm>) =>
        setForm(prev => (prev[key] ? { ...prev, [key]: { ...prev[key]!, ...patch } } : prev));
    const setRoom = (roomId: string, patch: Partial<RoomForm>) =>
        setForm(prev => ({ ...prev, rooms: { ...prev.rooms, [roomId]: { ...(prev.rooms[roomId] ?? { elec_mode: '', water_mode: '' }), ...patch } } }));
    const setAllRooms = (patch: Partial<RoomForm>) =>
        setForm(prev => ({ ...prev, rooms: Object.fromEntries(Object.entries(prev.rooms).map(([id, r]) => [id, { ...r, ...patch }])) }));

    const save = async () => {
        if (!onSaveRates) return;
        const result = applyMeterRates(config, scope.activeRooms, form);
        if ('error' in result) {
            toast.error(result.error);
            return;
        }
        setSaving(true);
        try {
            const out = await onSaveRates(result.rates, result.roomModes);
            if (out && out.repriced === false) {
                toast.error('บันทึกอัตราแล้ว แต่คำนวณบิลเดือนนี้ใหม่ไม่ครบ กดบันทึกเลขมิเตอร์ของห้องนั้นอีกครั้ง');
            } else {
                toast.success('บันทึกแล้ว หน้าตั้งค่า ห้อง และบิลเดือนนี้ที่ยังไม่ปิดยอดใช้อัตราใหม่แล้ว');
            }
            setEditing(false);
        } catch (err) {
            console.error('Failed to save rates from meter page:', err);
            toast.error('บันทึกอัตราไม่สำเร็จ กรุณาลองใหม่');
        } finally {
            setSaving(false);
        }
    };

    const numberField = (label: string, value: string, onChange: (v: string) => void) => (
        <label style={labelStyle}>{label}
            <input type="number" min={0} step="any" inputMode="decimal" className="form-input mono" style={inputStyle}
                value={value} onChange={e => onChange(e.target.value)} />
        </label>
    );

    const utilityEditor = (key: UtilityKey, title: string, icon: React.ReactNode, perPerson: boolean) => {
        const u = form[key];
        if (!u) return null;
        return (
            <fieldset style={{ border: 0, padding: 0, margin: '0 0 1rem', minWidth: 0 }}>
                <legend className="form-label" style={{ display: 'flex', alignItems: 'center', gap: '0.375rem', padding: 0 }}>{icon} {title}</legend>
                <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', margin: '0.25rem 0 0.5rem' }} role="group" aria-label={`ค่าหลักของ${title}`}>
                    {(['normal', 'flat_rate_tier'] as const).map(m => (
                        <button key={m} type="button" className={`btn btn-sm ${u.type === m ? 'btn-primary' : 'btn-outline'}`}
                            style={{ minHeight: '40px' }} aria-pressed={u.type === m}
                            onClick={() => setUtility(key, { type: m })}>{MODE_LABEL[m]}{u.type === m ? ' (ค่าหลัก)' : ''}</button>
                    ))}
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))', gap: '0.75rem' }}>
                    {numberField('คิดตามจริง (บาท/หน่วย)', u.unit_rate, v => setUtility(key, { unit_rate: v }))}
                    {numberField(`เหมาจ่าย (บาท${perPerson ? '/คน' : ''}/เดือน)`, u.flat_price, v => setUtility(key, { flat_price: v }))}
                    {numberField(`หน่วยที่รวมในเหมา${perPerson ? ' (ต่อคน)' : ''}`, u.flat_limit_unit, v => setUtility(key, { flat_limit_unit: v }))}
                    {numberField('เกินเหมา (บาท/หน่วย)', u.excess_unit_rate, v => setUtility(key, { excess_unit_rate: v }))}
                </div>
                <p className="form-hint" style={{ margin: '0.375rem 0 0' }}>
                    ถ้าเหมาตายตัวไม่คิดส่วนเกิน ใส่หน่วยที่รวมและเกินเหมาเป็น 0
                </p>
            </fieldset>
        );
    };

    const bothWater = scope.usesDormWater && scope.usesCommWater;
    const elecCfg = { ...(config.electricity_config ?? {}), type: (config.electricity_config?.type ?? 'normal') as Mode };

    // the defaults as currently set in the form, to show what "ตามค่าหลัก" means for each room
    const draftConfig = {
        ...config,
        electricity_config: { type: form.elec.type },
        water_config: { ...config.water_config, type: form.dorm_water?.type ?? config.water_config.type },
        commercial_water_config: { ...commWaterOf(config), type: form.comm_water?.type ?? commWaterOf(config).type },
    } as DormConfig;

    const roomRow = (room: Room) => {
        const f = form.rooms[room.id] ?? { elec_mode: '', water_mode: '' };
        const followed = getEffectiveRates({ ...room, elec_mode: null, water_mode: null }, draftConfig);
        return (
            <div key={room.id} style={{
                display: 'grid', gridTemplateColumns: 'minmax(44px, auto) minmax(0, 1fr) minmax(0, 1fr)', gap: '0.5rem',
                alignItems: 'center', padding: '0.375rem 0', borderBottom: '1px solid var(--color-border, #DCE5EF)',
            }}>
                <span style={{ fontWeight: 700, fontSize: '0.9rem', overflowWrap: 'anywhere' }}>{room.room_number}</span>
                <select aria-label={`ค่าไฟ ${unitName} ${room.room_number}`} className="form-input" style={selectStyle}
                    value={f.elec_mode} onChange={e => setRoom(room.id, { elec_mode: e.target.value as Mode | '' })}>
                    <option value="">ไฟ: ตามค่าหลัก ({MODE_LABEL[followed.electricityConfig.type]})</option>
                    <option value="normal">ไฟ: คิดตามจริง</option>
                    <option value="flat_rate_tier">ไฟ: เหมาจ่าย</option>
                </select>
                {room.custom_water_config ? (
                    <span className="form-hint" style={{ margin: 0 }}>น้ำ: อัตราเฉพาะ{unitName}</span>
                ) : (
                    <select aria-label={`ค่าน้ำ ${unitName} ${room.room_number}`} className="form-input" style={selectStyle}
                        value={f.water_mode} onChange={e => setRoom(room.id, { water_mode: e.target.value as Mode | '' })}>
                        <option value="">น้ำ: ตามค่าหลัก ({MODE_LABEL[followed.waterConfig.type]})</option>
                        <option value="normal">น้ำ: คิดตามจริง</option>
                        <option value="flat_rate_tier">น้ำ: เหมาจ่าย</option>
                    </select>
                )}
            </div>
        );
    };

    const overridden = scope.activeRooms.filter(r => r.elec_mode || r.water_mode);

    return (
        <div className="card" data-testid="meter-rates" style={{
            padding: '0.75rem 1rem', marginBottom: '1rem', borderRadius: '12px',
            border: '1px solid var(--color-border, #DCE5EF)', background: 'var(--color-surface, #fff)',
        }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem 0.75rem', flexWrap: 'wrap' }}>
                <span style={{ fontWeight: 700, fontSize: '0.875rem' }}>อัตราค่าน้ำค่าไฟ</span>
                <span style={chip}><Zap size={14} color="#F59E2E" /> ไฟ {utilityLabel(elecCfg, config.electricity_rate)}</span>
                {scope.usesDormWater && (
                    <span style={chip}><Droplets size={14} color="#0A6CC2" /> น้ำ{bothWater ? `${unitName}หอพัก` : ''} {utilityLabel(config.water_config)}</span>
                )}
                {scope.usesCommWater && (
                    <span style={chip}><Droplets size={14} color="#0A6CC2" /> น้ำ{bothWater ? `${unitName}พาณิชย์` : ''} {utilityLabel(commWaterOf(config))}</span>
                )}
                {onSaveRates && !editing && (
                    <button type="button" className="btn btn-outline btn-sm" onClick={startEdit}
                        style={{ marginLeft: 'auto', display: 'inline-flex', alignItems: 'center', gap: '0.375rem', minHeight: '40px' }}>
                        <Pencil size={14} /> แก้อัตรา
                    </button>
                )}
            </div>

            {(overridden.length > 0 || scope.customRooms.length > 0) && (
                <p className="form-hint" style={{ margin: '0.375rem 0 0' }}>
                    {overridden.length > 0 && `${overridden.length} ${unitName}เลือกวิธีคิดเอง `}
                    {scope.customRooms.length > 0 && `${scope.customRooms.length} ${unitName}ใช้อัตราเฉพาะของ${unitName}เอง (${scope.customRooms.slice(0, 5).map(r => r.room_number).join(', ')}${scope.customRooms.length > 5 ? ' …' : ''})`}
                </p>
            )}

            {editing && (
                <div style={{ marginTop: '0.75rem', paddingTop: '0.75rem', borderTop: '1px solid var(--color-border, #DCE5EF)' }}>
                    {utilityEditor('elec', 'ค่าไฟ', <Zap size={15} color="#F59E2E" />, false)}
                    {utilityEditor('dorm_water', bothWater ? `ค่าน้ำ ${unitName}หอพัก` : 'ค่าน้ำ', <Droplets size={15} color="#0A6CC2" />, true)}
                    {utilityEditor('comm_water', bothWater ? `ค่าน้ำ ${unitName}พาณิชย์` : 'ค่าน้ำ', <Droplets size={15} color="#0A6CC2" />, true)}

                    {scope.activeRooms.length > 0 && (
                        <div style={{ marginBottom: '1rem' }}>
                            <button type="button" className="btn btn-outline btn-sm" onClick={() => setShowRooms(v => !v)} aria-expanded={showRooms}
                                style={{ display: 'inline-flex', alignItems: 'center', gap: '0.375rem', minHeight: '40px' }}>
                                {showRooms ? <ChevronUp size={14} /> : <ChevronDown size={14} />} เลือกวิธีคิดราย{unitName} ({scope.activeRooms.length} {unitName})
                            </button>
                            {showRooms && (
                                <div style={{ marginTop: '0.5rem' }}>
                                    <p className="form-hint" style={{ margin: '0 0 0.5rem' }}>
                                        {unitName}ที่เลือก "ตามค่าหลัก" ใช้ค่าหลักด้านบน เปลี่ยนค่าหลักแล้ว{unitName}เหล่านั้นเปลี่ยนตาม
                                    </p>
                                    <button type="button" className="btn btn-outline btn-sm" style={{ minHeight: '40px', marginBottom: '0.5rem' }}
                                        onClick={() => setAllRooms({ elec_mode: '', water_mode: '' })}>ให้ทุก{unitName}ใช้ค่าหลัก</button>
                                    <div style={{ maxHeight: '50vh', overflowY: 'auto' }}>
                                        {scope.activeRooms.map(roomRow)}
                                    </div>
                                </div>
                            )}
                        </div>
                    )}

                    <p className="form-hint" style={{ margin: '0 0 0.75rem' }}>
                        เป็นอัตราเดียวกับหน้าตั้งค่า กดบันทึกครั้งเดียว หน้าตั้งค่า {unitName} และบิลเดือนนี้ที่ยังไม่ปิดยอดใช้อัตราใหม่ทันที บิลที่ปิดยอดแล้วไม่เปลี่ยน ทุกการแก้ถูกบันทึกในประวัติการใช้งาน
                    </p>
                    <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
                        <button type="button" className="btn btn-primary btn-sm" onClick={save} disabled={saving}
                            style={{ display: 'inline-flex', alignItems: 'center', gap: '0.375rem', fontWeight: 700, minHeight: '44px' }}>
                            <Save size={14} /> {saving ? 'กำลังบันทึก…' : 'บันทึกอัตรา'}
                        </button>
                        <button type="button" className="btn btn-outline btn-sm" onClick={() => setEditing(false)} disabled={saving}
                            style={{ display: 'inline-flex', alignItems: 'center', gap: '0.375rem', minHeight: '44px' }}>
                            <X size={14} /> ยกเลิก
                        </button>
                    </div>
                </div>
            )}
        </div>
    );
}
