import { useState, useRef, useEffect, useMemo } from 'react';
import { cleanPlaceIssuers, type PlaceIssuer } from '../../shared/billIssuer';
import { wingsOf } from '../../shared/wings';
import { Save, Zap, Droplets, Home, Lock, Eye, EyeOff, Check, Building2, Trees, Hotel, LayoutGrid, FileText, BarChart3, Settings as SettingsIcon, AlertTriangle, Palette, Sun, Moon, Monitor, MessageCircle, Copy, RefreshCw, Share2, QrCode, ExternalLink, ImageIcon, Trash2, Bell, BellOff, BellRing, Mail, ShieldCheck, Printer, Lightbulb, CheckCircle2, Globe, Upload, Store, Plus, Clock, X, Landmark } from 'lucide-react';
import { useBankAccounts } from '../../hooks/useBankAccounts';
import BankAccountsModal from '../Payments/BankAccountsModal';
import BankLogo from '../Payments/BankLogo';
import { maskAccountNumber } from '../../shared/banks';
import { maskPromptPayId } from '../../shared/thaiQr';
import { usePushNotification } from '../../hooks/usePushNotification';
import { QRCodeCanvas } from 'qrcode.react';
import { updatePassword, reauthenticateWithCredential, EmailAuthProvider } from 'firebase/auth';
import { auth } from '../../firebase/config';
import type { DormConfig, WaterConfig, BillLanguage, MarketConfig, LateFeeConfig } from '../../types';

/** Late-fee form values, with defaults for a property that has never set them. */
/** The due-note part of the bill form; a note the app wrote itself as a default counts as "automatic". */
function dueFormOf(c: DormConfig): { footer_text: string; due_note_mode: DueNoteMode; due_fixed_date: string } {
    const bc = c.bill_customization;
    const mode = dueNoteMode(bc);
    return { footer_text: mode === 'manual' ? bc?.footer_text ?? '' : '', due_note_mode: mode, due_fixed_date: bc?.due_fixed_date ?? '' };
}

const DUE_NOTE_MODES: { mode: DueNoteMode; label: string; hint: string }[] = [
    { mode: 'auto', label: 'อัตโนมัติ', hint: 'ระบบคำนวณวันครบกำหนดของแต่ละบิลจากวันออกบิลและวันกำหนดชำระ แล้วพิมพ์วันที่จริงลงในบิล' },
    { mode: 'fixed', label: 'กำหนดวันเอง', hint: 'ระบบเสนอวันให้ แล้วแก้เป็นวันที่ต้องการได้ ทุกบิลจะใช้วันนี้' },
    { mode: 'manual', label: 'พิมพ์ข้อความเอง', hint: 'พิมพ์หมายเหตุเองทั้งหมด จะใส่วันครบกำหนดลงในข้อความด้วยก็ได้' },
];

function lateFeeFormOf(c: DormConfig): Required<LateFeeConfig> {
    return {
        enabled: c.late_fee?.enabled ?? false,
        mode: c.late_fee?.mode ?? 'per_day',
        amount: c.late_fee?.amount ?? 50,
        grace_days: c.late_fee?.grace_days ?? 0,
        max_amount: c.late_fee?.max_amount ?? 0,
    };
}
import { generateDormCode } from '../../utils/calculations';
import { LANGUAGE_OPTIONS, billFooterNote } from '../../utils/i18n/billTranslations';
import { DUE_TOKEN, dueNoteMode, isIsoDay, resolveDueDate, type DueNoteMode } from '../../shared/billDue';
import { getWorkspaceTerms, DEFAULT_MARKET_ZONES } from '../../utils/workspaceTerminology';
import type { ThemeMode } from '../../hooks/useTheme';
import ListingSettingsSection from './ListingSettingsSection';
import { residentOaId } from '../../utils/lineOa';
import LineOaCard from './LineOaCard';
import OwnerLineSection from './OwnerLineSection';
import LineGroupSection from './LineGroupSection';
import PosLineCard from '../PosCare/PosLineCard';
import PlanLockNote from '../Common/PlanLockNote';
import { toast } from 'react-hot-toast';
import horcareLogo from '../../assets/horcare_logo.png';
import ContractTemplatesSettingsSection from './ContractTemplatesSettingsSection';

async function compressLogoToBase64(file: File, maxPx = 400, quality = 0.85): Promise<string> {
    return new Promise((resolve, reject) => {
        const img = new Image();
        img.onload = () => {
            const scale = Math.min(1, maxPx / Math.max(img.width, img.height));
            const canvas = document.createElement('canvas');
            canvas.width = Math.round(img.width * scale);
            canvas.height = Math.round(img.height * scale);
            canvas.getContext('2d')!.drawImage(img, 0, 0, canvas.width, canvas.height);
            resolve(canvas.toDataURL('image/png', quality));
        };
        img.onerror = reject;
        img.src = URL.createObjectURL(file);
    });
}

interface SettingsProps {
    config: DormConfig;
    onSaveConfig: (config: DormConfig) => void;
    themeId: string;
    onSetTheme: (id: string) => void;
    mode: ThemeMode;
    onSetMode: (m: ThemeMode) => void;
    emailVerified: boolean;
    userEmail: string;
    onSendVerifyEmail: () => Promise<unknown>;
    onRefreshEmailVerified: () => Promise<boolean>;
    isPaid?: boolean;
    onUpgrade?: () => void;
    uid?: string;
    /** The branch's units: their buildings (ตึก / โครงการ) may each carry their own name on the bill. */
    rooms?: { id: string; building_name?: string; is_active?: boolean }[];
    /** The property being edited (public vacancy page, viewing requests). */
    buildingId?: string;
    /** Open on this tab (the branch page's account menu opens on 'account'). */
    initialTab?: 'general' | 'billing' | 'contract' | 'integrations' | 'account';
    /** Open the receiving bank accounts / PromptPay modal immediately (e.g. from QuickStart). */
    openBankModal?: boolean;
    onBankModalHandled?: () => void;
    /** Default rent, water and electricity rates: the owner's, or staff the owner allowed (rates.update). */
    canEditRates?: boolean;
}

/** What the place is, grouped by how it collects money. The choice sets the words (ห้อง / แผง, ผู้เช่า / ผู้ค้า) and how bills are made. */
const BUILDING_TYPE_GROUPS: { label: string; items: { key: DormConfig['building_type']; icon: typeof Home; title: string; desc: string }[] }[] = [
    {
        label: 'ที่พักรายเดือน',
        items: [
            { key: 'dormitory', icon: Home, title: 'หอพัก', desc: 'ค่าน้ำ/ไฟอัตราเดียวกันทุกห้อง' },
            { key: 'apartment', icon: Building2, title: 'อพาร์ทเมนต์', desc: 'ผู้เช่าระยะยาว คิดแบบหอพัก' },
            { key: 'condo', icon: Building2, title: 'คอนโดมิเนียม', desc: 'ห้องชุดปล่อยเช่า หรือนิติบุคคล' },
            { key: 'house', icon: Home, title: 'บ้านเช่า / ทาวน์โฮม', desc: 'ให้เช่าเป็นหลัง' },
        ],
    },
    {
        label: 'ที่พักรายคืน',
        items: [
            { key: 'hotel', icon: Hotel, title: 'โรงแรม', desc: 'เช็คอิน-เช็คเอาต์ คิดเงินต่อคืน' },
            { key: 'resort', icon: Trees, title: 'รีสอร์ท', desc: 'บ้านพัก/ที่พักธรรมชาติ ต่อคืน' },
        ],
    },
    {
        label: 'พื้นที่เชิงพาณิชย์',
        items: [
            { key: 'commercial', icon: Building2, title: 'อาคารพาณิชย์', desc: 'ตั้งค่าน้ำ/ไฟแยกรายห้องได้' },
            { key: 'office', icon: LayoutGrid, title: 'สำนักงานให้เช่า', desc: 'ออฟฟิศรายเดือนพร้อมค่าน้ำไฟ' },
            { key: 'market', icon: Store, title: 'ตลาด / แผงค้า', desc: 'เก็บค่าแผงรายวันหรือรายสัปดาห์' },
            { key: 'other', icon: LayoutGrid, title: 'อื่นๆ', desc: 'พื้นที่ประเภทอื่นที่มีมิเตอร์' },
        ],
    },
];
const BUILDING_TYPES = BUILDING_TYPE_GROUPS.flatMap(g => g.items);

type SettingsTab = 'general' | 'billing' | 'contract' | 'integrations' | 'account';

const SETTINGS_TABS: { id: SettingsTab; label: string; desc: string; icon: typeof SettingsIcon }[] = [
    { id: 'general', label: 'ทั่วไป', desc: 'ประเภทพื้นที่ ภาษา โลโก้ ธีม', icon: SettingsIcon },
    { id: 'billing', label: 'ค่าเช่าและค่าบริการ', desc: 'ค่าเช่า ค่าไฟ ค่าน้ำ ใบแจ้งหนี้', icon: Zap },
    { id: 'contract', label: 'สัญญาเช่า', desc: 'แม่แบบสัญญาและลายเซ็น', icon: FileText },
    { id: 'integrations', label: 'การเชื่อมต่อ', desc: 'LINE การแจ้งเตือน พอร์ทัลผู้เช่า', icon: Share2 },
    { id: 'account', label: 'บัญชีและความปลอดภัย', desc: 'อีเมล รหัสผ่าน', icon: Lock },
];

export default function Settings(props: SettingsProps) {
    const { config, onSaveConfig, mode, onSetMode, emailVerified, userEmail, onSendVerifyEmail, onRefreshEmailVerified, isPaid = false, onUpgrade, uid, buildingId, rooms } = props;
    const [activeTab, setActiveTab] = useState<SettingsTab>(props.initialTab ?? 'general');
    const canEditRates = props.canEditRates !== false;
    const [showBankModal, setShowBankModal] = useState(false);
    const { accounts: bankAccounts, activeAccounts: activeBankAccounts, loading: bankAccountsLoading } = useBankAccounts(uid ?? null, buildingId ?? null);
    const canManageBankAccounts = !!uid && auth.currentUser?.uid === uid;
    const primaryBankAccount = activeBankAccounts.find(a => a.is_default) ?? activeBankAccounts[0] ?? null;

    useEffect(() => {
        if (props.initialTab) setActiveTab(props.initialTab);
    }, [props.initialTab]);

    useEffect(() => {
        if (props.openBankModal) {
            setActiveTab('billing');
            setShowBankModal(true);
            props.onBankModalHandled?.();
        }
    }, [props.openBankModal]); // eslint-disable-line react-hooks/exhaustive-deps
    const [formData, setFormData] = useState({
        building_type: config.building_type || 'dormitory',
        electricity_rate: config.electricity_rate,
        room_rent: config.room_rent,
        // Dormitory water
        dorm_water_type: config.water_config.type,
        dorm_water_unit_rate: config.water_config.unit_rate || 0,
        dorm_water_flat_price: config.water_config.flat_price || 250,
        dorm_water_flat_limit: config.water_config.flat_limit_unit || 10,
        dorm_water_excess_rate: config.water_config.excess_unit_rate || 25,
        // Commercial water
        comm_water_type: config.commercial_water_config?.type || 'normal',
        comm_water_unit_rate: config.commercial_water_config?.unit_rate || 24,
        comm_water_flat_price: config.commercial_water_config?.flat_price || 250,
        comm_water_flat_limit: config.commercial_water_config?.flat_limit_unit || 10,
        comm_water_excess_rate: config.commercial_water_config?.excess_unit_rate || 25
    });

    const [marketConfig, setMarketConfig] = useState<MarketConfig>(() => ({
        default_rent_cycle: config.market_config?.default_rent_cycle || 'daily',
        default_stall_size: config.market_config?.default_stall_size || '2x2 ม.',
        waste_fee_per_stall: config.market_config?.waste_fee_per_stall ?? 20,
        waste_fee_cycle: config.market_config?.waste_fee_cycle || 'daily',
        electricity_flat_fee: config.market_config?.electricity_flat_fee ?? 30,
        table_rental_fee: config.market_config?.table_rental_fee ?? 0,
        zones: config.market_config?.zones && config.market_config.zones.length > 0
            ? config.market_config.zones
            : [...DEFAULT_MARKET_ZONES],
    }));
    const [newZoneInput, setNewZoneInput] = useState('');

    const [currentPassword, setCurrentPassword] = useState('');
    const [newPassword, setNewPassword] = useState('');
    const [confirmPassword, setConfirmPassword] = useState('');
    const [showPasswords, setShowPasswords] = useState(false);
    const [passwordStatus, setPasswordStatus] = useState<'idle' | 'loading' | 'success' | 'error'>('idle');
    const [passwordError, setPasswordError] = useState('');
    const [dormCode, setDormCode] = useState(config.dorm_code || '');
    const [codeCopied, setCodeCopied] = useState(false);
    const [showQR, setShowQR] = useState(false);
    const [portalPin, setPortalPin] = useState(config.portal_pin || '');

    // Push Notifications
    const { permission, enabled, loading: notifLoading, requestPermission, toggleEnabled, testNotification } = usePushNotification();
    const [notifRequesting, setNotifRequesting] = useState(false);
    const [testNotifSending, setTestNotifSending] = useState(false);

    // Email verification + cooldown
    const [verifyStatus, setVerifyStatus] = useState<'idle' | 'sending' | 'sent' | 'error' | 'checking'>('idle');
    const [verifyMsg, setVerifyMsg] = useState('');
    const [verifyCooldown, setVerifyCooldown] = useState(0); // seconds remaining
    const cooldownRef = useRef<ReturnType<typeof setInterval> | null>(null);

    const startCooldown = (seconds = 60) => {
        if (cooldownRef.current) clearInterval(cooldownRef.current);
        setVerifyCooldown(seconds);
        cooldownRef.current = setInterval(() => {
            setVerifyCooldown(prev => {
                if (prev <= 1) {
                    clearInterval(cooldownRef.current!);
                    cooldownRef.current = null;
                    return 0;
                }
                return prev - 1;
            });
        }, 1000);
    };

    // Pre-fill cooldown from registration/previous send — prevents immediate re-send hitting rate limit
    useEffect(() => {
        const sentAt = localStorage.getItem('horcare_verify_sent_at');
        if (!sentAt) return;
        const elapsed = Math.floor((Date.now() - parseInt(sentAt)) / 1000);
        const remaining = 120 - elapsed;
        if (remaining > 0) {
            setVerifyStatus('sent');
            setVerifyMsg('ส่งอีเมลยืนยันแล้ว! กรุณาตรวจสอบกล่องจดหมายของคุณ');
            startCooldown(remaining);
        }
    }, []);

    useEffect(() => () => { if (cooldownRef.current) clearInterval(cooldownRef.current); }, []);

    const handleSendVerifyEmail = async () => {
        setVerifyStatus('sending');
        setVerifyMsg('');
        try {
            await onSendVerifyEmail();
            localStorage.setItem('horcare_verify_sent_at', Date.now().toString());
            setVerifyStatus('sent');
            setVerifyMsg('ส่งอีเมลยืนยันแล้ว! กรุณาตรวจสอบกล่องจดหมายของคุณ');
            startCooldown(60);
        } catch (e: unknown) {
            const msg = (e as Error).message || '';
            setVerifyStatus('error');
            if (msg.includes('TOO_MANY_ATTEMPTS') || msg.includes('too-many-requests')) {
                setVerifyMsg('ส่งบ่อยเกินไป กรุณารอสักครู่แล้วลองใหม่');
                startCooldown(120);
            } else {
                setVerifyMsg(msg || 'เกิดข้อผิดพลาด กรุณาลองใหม่');
            }
        }
    };

    const handleCheckVerified = async () => {
        setVerifyStatus('checking');
        setVerifyMsg('');
        try {
            const verified = await onRefreshEmailVerified();
            if (verified) {
                setVerifyStatus('idle');
                setVerifyMsg('');
                localStorage.removeItem('horcare_verify_sent_at');
            } else {
                setVerifyStatus('sent');
                setVerifyMsg('ยังไม่พบการยืนยัน — กดลิงก์ในอีเมลก่อน แล้วลองใหม่');
            }
        } catch {
            setVerifyStatus('error');
            setVerifyMsg('ตรวจสอบไม่สำเร็จ กรุณาลองใหม่');
        }
    };

    const handleRequestNotif = async () => {
        setNotifRequesting(true);
        await requestPermission();
        setNotifRequesting(false);
    };

    // Bill customization state
    const [billForm, setBillForm] = useState({
        dorm_name: config.bill_customization?.dorm_name || '',
        dorm_address: config.bill_customization?.dorm_address || '',
        dorm_phone: config.bill_customization?.dorm_phone || '',
        ...dueFormOf(config),
        due_day: config.bill_customization?.due_day || 5,
        default_language: (config.bill_customization?.default_language || 'th') as BillLanguage,
        bilingual_mode: config.bill_customization?.bilingual_mode || false,
        secondary_language: (config.bill_customization?.secondary_language || 'en') as BillLanguage,
    });
    // name / address / phone on the bill per building of the branch; empty = the branch's own (shared/billIssuer.ts)
    const [placeIssuers, setPlaceIssuers] = useState<Record<string, PlaceIssuer>>(config.bill_customization?.place_issuers ?? {});
    const places = useMemo(() => wingsOf(rooms ?? []), [rooms]);
    // what a bill issued right now would carry, with the form as it stands
    const duePreview = useMemo(() => {
        const now = new Date().toISOString();
        const bill = { month: now.slice(0, 7), created_at: now };
        const day = { due_day: Number(billForm.due_day) || 5 };
        return {
            auto: resolveDueDate(bill, day),
            note: billFooterNote(bill, { ...day, due_note_mode: billForm.due_note_mode, due_fixed_date: billForm.due_fixed_date, footer_text: billForm.footer_text },
                null, billForm.default_language, billForm.bilingual_mode, billForm.secondary_language),
        };
    }, [billForm]);
    const setPlace = (place: string, field: keyof PlaceIssuer, value: string) =>
        setPlaceIssuers(prev => ({ ...prev, [place]: { ...prev[place], [field]: value } }));
    const [lateFee, setLateFee] = useState(() => lateFeeFormOf(config));
    const [prorateRentOn, setProrateRentOn] = useState(!!config.prorate_rent);
    const [dormLogo, setDormLogo] = useState<string | undefined>(config.bill_customization?.dorm_logo);
    const [logoLoading, setLogoLoading] = useState(false);
    const logoInputRef = useRef<HTMLInputElement>(null);
    const [prevConfig, setPrevConfig] = useState(config);

    if (config !== prevConfig) {
        setPrevConfig(config);
        setFormData({
            building_type: config.building_type || 'dormitory',
            electricity_rate: config.electricity_rate,
            room_rent: config.room_rent,
            dorm_water_type: config.water_config.type,
            dorm_water_unit_rate: config.water_config.unit_rate || 0,
            dorm_water_flat_price: config.water_config.flat_price || 250,
            dorm_water_flat_limit: config.water_config.flat_limit_unit || 10,
            dorm_water_excess_rate: config.water_config.excess_unit_rate || 25,
            comm_water_type: config.commercial_water_config?.type || 'normal',
            comm_water_unit_rate: config.commercial_water_config?.unit_rate || 24,
            comm_water_flat_price: config.commercial_water_config?.flat_price || 250,
            comm_water_flat_limit: config.commercial_water_config?.flat_limit_unit || 10,
            comm_water_excess_rate: config.commercial_water_config?.excess_unit_rate || 25
        });
        setBillForm({
            dorm_name: config.bill_customization?.dorm_name || '',
            dorm_address: config.bill_customization?.dorm_address || '',
            dorm_phone: config.bill_customization?.dorm_phone || '',
            ...dueFormOf(config),
            due_day: config.bill_customization?.due_day || 5,
            default_language: (config.bill_customization?.default_language || 'th') as BillLanguage,
            bilingual_mode: config.bill_customization?.bilingual_mode || false,
            secondary_language: (config.bill_customization?.secondary_language || 'en') as BillLanguage,
        });
        setDormLogo(config.bill_customization?.dorm_logo);
        setPlaceIssuers(config.bill_customization?.place_issuers ?? {});
        setLateFee(lateFeeFormOf(config));
        setProrateRentOn(!!config.prorate_rent);
        setDormCode(config.dorm_code || '');
        setPortalPin(config.portal_pin || '');
        setMarketConfig({
            default_rent_cycle: config.market_config?.default_rent_cycle || 'daily',
            default_stall_size: config.market_config?.default_stall_size || '2x2 ม.',
            waste_fee_per_stall: config.market_config?.waste_fee_per_stall ?? 20,
            waste_fee_cycle: config.market_config?.waste_fee_cycle || 'daily',
            electricity_flat_fee: config.market_config?.electricity_flat_fee ?? 30,
            table_rental_fee: config.market_config?.table_rental_fee ?? 0,
            zones: config.market_config?.zones && config.market_config.zones.length > 0
                ? config.market_config.zones
                : [...DEFAULT_MARKET_ZONES],
        });
    }

    const snapshot = JSON.stringify({ formData, billForm, dormLogo, dormCode, portalPin, marketConfig, lateFee, prorateRentOn, placeIssuers });
    const [baseline, setBaseline] = useState<string | null>(null);
    const [baselineFor, setBaselineFor] = useState(prevConfig);
    if (baselineFor !== prevConfig) { setBaselineFor(prevConfig); setBaseline(null); }
    if (baseline === null) setBaseline(snapshot);
    const dirty = baseline !== null && baseline !== snapshot;

    const handleChange = (field: string, value: string | number) => {
        setFormData(prev => ({ ...prev, [field]: value }));
    };

    const handleMarketChange = (field: keyof MarketConfig, value: unknown) => {
        setMarketConfig(prev => ({ ...prev, [field]: value }));
    };

    const handleAddZone = () => {
        const trimmed = newZoneInput.trim();
        if (!trimmed) return;
        if (marketConfig.zones?.includes(trimmed)) {
            toast.error('มีชื่อโซนนี้อยู่แล้ว');
            return;
        }
        setMarketConfig(prev => ({
            ...prev,
            zones: [...(prev.zones || []), trimmed]
        }));
        setNewZoneInput('');
        toast.success(`เพิ่ม "${trimmed}" เรียบร้อยแล้ว`);
    };

    const handleRemoveZone = (zoneToRemove: string) => {
        setMarketConfig(prev => ({
            ...prev,
            zones: (prev.zones || []).filter(z => z !== zoneToRemove)
        }));
    };

    const handleLogoChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        if (!file) return;
        setLogoLoading(true);
        try {
            const b64 = await compressLogoToBase64(file);
            setDormLogo(b64);
        } catch {
            alert('ไม่สามารถโหลดรูปได้ กรุณาลองใหม่');
        } finally {
            setLogoLoading(false);
            if (logoInputRef.current) logoInputRef.current.value = '';
        }
    };

    const handleSave = () => {
        if (lateFee.enabled && !(Number(lateFee.amount) > 0)) {
            toast.error('ใส่จำนวนค่าปรับให้มากกว่า 0 หรือปิดค่าปรับล่าช้า');
            return;
        }
        // both modes' values are kept: the type is the default, and a room that picks the other mode
        // (จดมิเตอร์ → เลือกรายห้อง) bills with its numbers
        const waterOf = (prefix: 'dorm' | 'comm'): WaterConfig => {
            const f = formData as Record<string, string | number>;
            return {
                type: f[`${prefix}_water_type`] === 'flat_rate_tier' ? 'flat_rate_tier' : 'normal',
                unit_rate: Number(f[`${prefix}_water_unit_rate`]),
                flat_price: Number(f[`${prefix}_water_flat_price`]),
                flat_limit_unit: Number(f[`${prefix}_water_flat_limit`]),
                excess_unit_rate: Number(f[`${prefix}_water_excess_rate`]),
            };
        };
        const dormWaterConfig = waterOf('dorm');
        const commWaterConfig = waterOf('comm');

        // saveConfig replaces the whole document: start from the current config so settings this form does not edit
        // (collection style, LINE claim mode, custom amenities, …) survive. A field set to undefined is removed
        // (Firestore here ignores undefined properties).
        const newConfig: DormConfig = {
            ...config,
            building_type: formData.building_type as DormConfig['building_type'],
            electricity_rate: Number(formData.electricity_rate),
            room_rent: Number(formData.room_rent),
            water_config: dormWaterConfig,
            commercial_water_config: commWaterConfig,
            bill_customization: {
                dorm_name: billForm.dorm_name,
                dorm_address: billForm.dorm_address,
                dorm_phone: billForm.dorm_phone,
                footer_text: billForm.due_note_mode === 'manual' ? billForm.footer_text.trim() : '',
                due_day: Number(billForm.due_day) || 5,
                due_note_mode: billForm.due_note_mode,
                ...(billForm.due_note_mode === 'fixed' && isIsoDay(billForm.due_fixed_date) ? { due_fixed_date: billForm.due_fixed_date } : {}),
                default_language: billForm.default_language,
                bilingual_mode: billForm.bilingual_mode,
                secondary_language: billForm.secondary_language,
                ...(dormLogo ? { dorm_logo: dormLogo } : {}),
                // details of buildings that still exist; one not loaded here (rooms unknown) keeps what was saved
                ...((issuers => (issuers ? { place_issuers: issuers } : {}))(rooms ? cleanPlaceIssuers(placeIssuers, places) : config.bill_customization?.place_issuers)),
                // the invoice template is edited on its own page (เรียกเก็บและรับเงิน → ใบแจ้งหนี้); kept as it is here
                ...(config.bill_customization?.invoice_template ? { invoice_template: config.bill_customization.invoice_template } : {}),
                // legacy PromptPay values stay until they are moved onto a bank account (Payments → receiving accounts)
                ...(config.bill_customization?.promptpay_number ? { promptpay_number: config.bill_customization.promptpay_number, promptpay_name: config.bill_customization.promptpay_name ?? '' } : {}),
            },
            dorm_code: dormCode || undefined,
            portal_pin: portalPin.length === 4 ? portalPin : undefined,
            market_config: formData.building_type === 'market' || config.market_config ? marketConfig : undefined,
            late_fee: {
                enabled: lateFee.enabled,
                mode: lateFee.mode,
                amount: Math.max(0, Number(lateFee.amount) || 0),
                grace_days: Math.max(0, Math.floor(Number(lateFee.grace_days) || 0)),
                max_amount: Math.max(0, Number(lateFee.max_amount) || 0),
            },
            prorate_rent: prorateRentOn,
        };

        // without the right to set rates, what is saved keeps the current rent and rates whatever the form holds
        if (!canEditRates) {
            newConfig.electricity_rate = config.electricity_rate;
            newConfig.room_rent = config.room_rent;
            newConfig.water_config = config.water_config;
            newConfig.commercial_water_config = config.commercial_water_config;
            newConfig.electricity_config = config.electricity_config;
        }
        onSaveConfig(newConfig);
        setBaseline(snapshot);
        toast.success('บันทึกเรียบร้อยแล้ว!', {
            id: 'settings-saved',
            duration: 3000,
            style: {
                background: 'linear-gradient(135deg, #15803D 0%, #22A35A 100%)',
                color: '#ffffff',
                fontWeight: 600,
                borderRadius: '14px',
                padding: '0.85rem 1.4rem',
                boxShadow: '0 10px 25px rgba(34, 163, 90, 0.35)',
                fontSize: '0.95rem',
            },
            iconTheme: {
                primary: '#ffffff',
                secondary: '#15803D',
            },
        });
    };

    const handleBillFormChange = (field: string, value: string | number | boolean) => {
        setBillForm(prev => ({ ...prev, [field]: value }));
    };



    const handleChangePassword = async () => {
        setPasswordError('');

        if (newPassword.length < 6) {
            setPasswordError('รหัสผ่านใหม่ต้องมีอย่างน้อย 6 ตัวอักษร');
            return;
        }
        if (newPassword !== confirmPassword) {
            setPasswordError('รหัสผ่านใหม่ไม่ตรงกัน');
            return;
        }

        const user = auth.currentUser;
        if (!user || !user.email) return;

        setPasswordStatus('loading');
        try {
            const credential = EmailAuthProvider.credential(user.email, currentPassword);
            await reauthenticateWithCredential(user, credential);
            await updatePassword(user, newPassword);

            setPasswordStatus('success');
            setCurrentPassword('');
            setNewPassword('');
            setConfirmPassword('');
            setTimeout(() => setPasswordStatus('idle'), 3000);
        } catch (err: unknown) {
            setPasswordStatus('error');
            const firebaseErr = err as { code?: string };
            if (firebaseErr.code === 'auth/wrong-password' || firebaseErr.code === 'auth/invalid-credential') {
                setPasswordError('รหัสผ่านปัจจุบันไม่ถูกต้อง');
            } else {
                setPasswordError('เกิดข้อผิดพลาด กรุณาลองใหม่');
            }
        }
    };

    const renderWaterForm = (prefix: 'dorm' | 'comm', waterType: string) => {
        const typeField = `${prefix}_water_type`;
        const unitRateField = `${prefix}_water_unit_rate`;
        const flatPriceField = `${prefix}_water_flat_price`;
        const flatLimitField = `${prefix}_water_flat_limit`;
        const excessRateField = `${prefix}_water_excess_rate`;

        return (
            <>
                <div className="form-group">
                    <label className="form-label">รูปแบบการคิดค่าน้ำ</label>
                    <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
                        <button
                            className={`btn ${waterType === 'flat_rate_tier' ? 'btn-primary' : 'btn-outline'}`}
                            onClick={() => handleChange(typeField, 'flat_rate_tier')}
                            style={{ flex: 1, minWidth: '140px', padding: '0.75rem 1rem', fontSize: '0.9375rem' }}
                        >
                            <Droplets size={16} style={{ display: 'inline', marginRight: '4px', verticalAlign: 'text-bottom' }} /> เหมาจ่าย + ส่วนเกิน
                        </button>
                        <button
                            className={`btn ${waterType === 'normal' ? 'btn-primary' : 'btn-outline'}`}
                            onClick={() => handleChange(typeField, 'normal')}
                            style={{ flex: 1, minWidth: '140px', padding: '0.75rem 1rem', fontSize: '0.9375rem' }}
                        >
                            <BarChart3 size={16} style={{ display: 'inline', marginRight: 4, verticalAlign: 'text-bottom' }} /> คิดตามจริง (บาท/หน่วย)
                        </button>
                    </div>
                </div>

                {waterType === 'normal' ? (
                    <div className="form-group">
                        <label className="form-label">ราคาต่อหน่วย (บาท)</label>
                        <input
                            type="number"
                            className="form-input mono"
                            style={{ maxWidth: '200px', padding: '0.75rem 1rem', fontSize: '1rem' }}
                            value={(formData as Record<string, string | number>)[unitRateField]}
                            onChange={e => handleChange(unitRateField, e.target.value)}
                        />
                        <p className="form-hint">ราคาที่เรียกเก็บต่อหน่วยน้ำ</p>
                    </div>
                ) : (
                    <div className="settings-grid">
                        <div className="form-group">
                            <label className="form-label">ราคาเหมาจ่าย (บาท)</label>
                            <input
                                type="number"
                                className="form-input mono"
                                style={{ padding: '0.75rem 1rem', fontSize: '1rem' }}
                                value={(formData as Record<string, string | number>)[flatPriceField]}
                                onChange={e => handleChange(flatPriceField, e.target.value)}
                            />
                            <p className="form-hint">ราคาขั้นต่ำที่เรียกเก็บ</p>
                        </div>
                        <div className="form-group">
                            <label className="form-label">หน่วยที่รวมในเหมา</label>
                            <input
                                type="number"
                                className="form-input mono"
                                style={{ padding: '0.75rem 1rem', fontSize: '1rem' }}
                                value={(formData as Record<string, string | number>)[flatLimitField]}
                                onChange={e => handleChange(flatLimitField, e.target.value)}
                            />
                            <p className="form-hint">จำนวนหน่วยที่ใช้ได้ในราคาเหมา</p>
                        </div>
                        <div className="form-group">
                            <label className="form-label">ราคาหน่วยส่วนเกิน (บาท)</label>
                            <input
                                type="number"
                                className="form-input mono"
                                style={{ padding: '0.75rem 1rem', fontSize: '1rem' }}
                                value={(formData as Record<string, string | number>)[excessRateField]}
                                onChange={e => handleChange(excessRateField, e.target.value)}
                            />
                            <p className="form-hint">ราคาต่อหน่วยเมื่อใช้เกินกำหนด</p>
                        </div>
                    </div>
                )}
            </>
        );
    };

    const terms = getWorkspaceTerms(formData.building_type as DormConfig['building_type']);

    return (
        <div>
            <div className="page-header">
                <h1 className="page-title" style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}><SettingsIcon size={28} /> ตั้งค่าระบบ</h1>
                <p className="page-subtitle">ข้อมูลกิจการ ค่าบริการ การเชื่อมต่อ และบัญชีของคุณ</p>
            </div>

            <div className="settings-layout">
            <nav className="settings-nav" aria-label="หมวดการตั้งค่า">
                {SETTINGS_TABS.map(t => (
                    <button
                        key={t.id}
                        type="button"
                        className={`settings-nav-item${activeTab === t.id ? ' active' : ''}`}
                        aria-current={activeTab === t.id ? 'page' : undefined}
                        onClick={() => setActiveTab(t.id)}
                    >
                        <span className="settings-nav-icon"><t.icon size={18} aria-hidden /></span>
                        <span className="settings-nav-text">
                            <span className="settings-nav-label">{t.id === 'billing' ? `${terms.rentLabel}และค่าบริการ` : t.label}</span>
                            <span className="settings-nav-desc">{t.desc}</span>
                        </span>
                    </button>
                ))}
            </nav>
            <div className="settings-body">
            <h2 className="settings-body-title">{activeTab === 'billing' ? `${terms.rentLabel}และค่าบริการ` : SETTINGS_TABS.find(t => t.id === activeTab)!.label}</h2>

            {/* ── Account Info (Owner ID) ── */}
            {activeTab === 'account' && uid && (
                <div className="card mb-6">
                    <div className="card-header">
                        <h2 className="card-title" style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                            <ShieldCheck size={18} /> ข้อมูลบัญชีผู้ใช้
                        </h2>
                        <p className="card-subtitle">ข้อมูลประจำตัวสำหรับยืนยันสิทธิ์กับ LINE Support</p>
                    </div>
                    <div style={{
                        display: 'flex',
                        flexDirection: 'column',
                        gap: '1rem',
                        background: 'var(--color-gray-50)',
                        padding: '1.25rem',
                        borderRadius: '12px',
                        border: '1px solid var(--color-gray-200)',
                    }}>
                        <div>
                            <div style={{ fontSize: '0.75rem', fontWeight: 600, color: 'var(--color-gray-500)', textTransform: 'uppercase', letterSpacing: '0.05em', marginBottom: '0.25rem' }}>Owner ID (รหัสเจ้าของหอ)</div>
                            <div style={{ display: 'flex', alignItems: 'flex-start', gap: '0.5rem' }}>
                                <div className="mono" style={{ fontSize: '1.125rem', fontWeight: 700, color: 'var(--color-primary-700)', wordBreak: 'break-all' }}>
                                    {uid}
                                </div>
                                <button
                                    onClick={() => {
                                        navigator.clipboard.writeText(uid || '');
                                        toast.success('คัดลอก Owner ID เรียบร้อยแล้ว');
                                    }}
                                    style={{
                                        background: 'none', border: 'none', cursor: 'pointer',
                                        color: 'var(--color-primary-500)', display: 'flex', alignItems: 'center', padding: '0.25rem'
                                    }}
                                    title="คัดลอก Owner ID"
                                >
                                    <Copy size={16} />
                                </button>
                            </div>
                            <div style={{ fontSize: '0.8125rem', color: 'var(--color-gray-500)', marginTop: '0.25rem' }}>
                                โปรดแจ้งรหัสนี้แก่ทีม Support เพื่อความรวดเร็วในการให้บริการ
                            </div>
                        </div>
                        <div style={{ borderTop: '1px dashed var(--color-gray-200)' }}></div>
                        <div>
                            <div style={{ fontSize: '0.75rem', fontWeight: 600, color: 'var(--color-gray-500)', textTransform: 'uppercase', letterSpacing: '0.05em', marginBottom: '0.25rem' }}>Email</div>
                            <div style={{ fontSize: '0.9375rem', color: 'var(--color-gray-800)' }}>{userEmail}</div>
                        </div>
                    </div>
                </div>
            )}

            {/* ── Email Verification Banner ── */}
            {activeTab === 'account' && !emailVerified && (
                <div style={{
                    background: 'linear-gradient(135deg, rgba(245, 158, 46,0.08), rgba(239,68,68,0.06))',
                    border: '1.5px solid rgba(245, 158, 46,0.35)',
                    borderRadius: '16px',
                    padding: '1.25rem 1.5rem',
                    marginBottom: '1.5rem',
                    display: 'flex',
                    alignItems: 'flex-start',
                    gap: '1rem',
                    flexWrap: 'wrap',
                }}>
                    <div style={{
                        width: 44, height: 44, borderRadius: '12px', flexShrink: 0,
                        background: 'rgba(245, 158, 46,0.15)',
                        display: 'flex', alignItems: 'center', justifyContent: 'center',
                    }}>
                        <Mail size={22} color="#E8740C" />
                    </div>
                    <div style={{ flex: 1, minWidth: '200px' }}>
                        <div style={{ fontWeight: 700, fontSize: '0.9375rem', color: 'var(--color-gray-800)', marginBottom: '0.25rem' }}>
                            ยังไม่ได้ยืนยันอีเมล
                        </div>
                        <div style={{ fontSize: '0.8125rem', color: 'var(--color-gray-500)', lineHeight: 1.6 }}>
                            ยืนยัน <strong>{userEmail}</strong> เพื่อความปลอดภัยของบัญชี
                        </div>
                        {verifyMsg && (
                            <div style={{
                                marginTop: '0.5rem', fontSize: '0.8rem', lineHeight: 1.5,
                                color: verifyStatus === 'error' ? '#DC2626' : '#15803D',
                                fontWeight: 500,
                            }}>
                                {verifyMsg}
                            </div>
                        )}
                    </div>
                    <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', alignItems: 'center' }}>
                        <button
                            onClick={handleSendVerifyEmail}
                            disabled={verifyStatus === 'sending' || verifyStatus === 'checking' || verifyCooldown > 0}
                            style={{
                                display: 'inline-flex', alignItems: 'center', gap: '0.4rem',
                                background: verifyCooldown > 0
                                    ? 'var(--color-gray-200)'
                                    : 'linear-gradient(135deg, #F59E2E, #E8740C)',
                                color: verifyCooldown > 0 ? 'var(--color-gray-500)' : '#fff',
                                border: 'none',
                                padding: '0.625rem 1.25rem', borderRadius: '10px',
                                fontWeight: 700, fontSize: '0.875rem',
                                cursor: verifyCooldown > 0 ? 'not-allowed' : 'pointer',
                                opacity: verifyStatus === 'sending' ? 0.7 : 1,
                                boxShadow: verifyCooldown > 0 ? 'none' : '0 2px 10px rgba(245, 158, 46,0.3)',
                                transition: 'all 0.2s',
                            }}
                        >
                            <Mail size={15} />
                            {verifyStatus === 'sending'
                                ? 'กำลังส่ง...'
                                : verifyCooldown > 0
                                    ? `รอ ${verifyCooldown}s`
                                    : 'ส่งลิงก์ยืนยัน'
                            }
                        </button>
                        {verifyStatus === 'sent' && (
                            <button
                                onClick={handleCheckVerified}
                                disabled={false}
                                style={{
                                    display: 'inline-flex', alignItems: 'center', gap: '0.4rem',
                                    background: 'transparent',
                                    color: 'var(--color-gray-500)',
                                    border: '1px solid var(--color-gray-200)',
                                    padding: '0.625rem 1rem', borderRadius: '10px',
                                    fontWeight: 600, fontSize: '0.8125rem', cursor: 'pointer',
                                }}
                            >
                                <RefreshCw size={14} /> ตรวจสอบอีกครั้ง
                            </button>
                        )}
                    </div>
                </div>
            )}

            {/* ── Email Verified Badge ── */}
            {activeTab === 'account' && emailVerified && (
                <div style={{
                    background: 'linear-gradient(135deg, rgba(34, 163, 90,0.08), rgba(21, 128, 61,0.05))',
                    border: '1.5px solid rgba(34, 163, 90,0.3)',
                    borderRadius: '14px',
                    padding: '0.875rem 1.25rem',
                    marginBottom: '1.5rem',
                    display: 'flex', alignItems: 'center', gap: '0.75rem',
                }}>
                    <ShieldCheck size={20} color="#15803D" />
                    <div>
                        <span style={{ fontWeight: 700, fontSize: '0.875rem', color: '#15803D' }}>อีเมลยืนยันแล้ว</span>
                        <span style={{ fontSize: '0.8125rem', color: 'var(--color-gray-500)', marginLeft: '0.5rem' }}>{userEmail}</span>
                    </div>
                </div>
            )}

            {/* General Tab */}
            {activeTab === 'general' && (
                <>
                {/* What kind of place this is */}
                <div className="settings-section">
                    <div className="pt-head">
                        <div>
                            <h3 className="settings-title" style={{ marginBottom: 4 }}>ประเภทพื้นที่</h3>
                            <p className="form-hint" style={{ margin: 0 }}>
                                กำหนดคำที่ใช้ในระบบ (ห้อง / แผง, ผู้เช่า / ผู้ค้า) และรูปแบบการออกบิล เปลี่ยนภายหลังได้ ข้อมูลเดิมไม่หาย
                            </p>
                        </div>
                        <span className="pt-current">{BUILDING_TYPES.find(t => t.key === formData.building_type)?.title ?? 'หอพัก'}</span>
                    </div>
                    {BUILDING_TYPE_GROUPS.map(group => (
                        <fieldset key={group.label} className="pt-group">
                            <legend>{group.label}</legend>
                            <div className="pt-grid">
                                {group.items.map(t => {
                                    const Icon = t.icon;
                                    const on = formData.building_type === t.key;
                                    return (
                                        <label key={t.key} className={`pt-option${on ? ' is-on' : ''}`}>
                                            <input type="radio" name="building_type" value={t.key} checked={on} onChange={() => handleChange('building_type', t.key)} />
                                            <span className="pt-icon" aria-hidden><Icon size={18} /></span>
                                            <span className="pt-text">
                                                <strong>{t.title}</strong>
                                                <small>{t.desc}</small>
                                            </span>
                                            <span className="pt-check" aria-hidden>{on && <Check size={12} strokeWidth={3} />}</span>
                                        </label>
                                    );
                                })}
                            </div>
                        </fieldset>
                    ))}
                </div>

                {/* ตลาด / แผงค้า — only what the system really uses, each part saying what it does */}
                {formData.building_type === 'market' && (
                    <div className="settings-section">
                        <div className="mk-head">
                            <span className="pt-icon" aria-hidden><Store size={18} /></span>
                            <div>
                                <h3 className="settings-title" style={{ margin: 0 }}>ตั้งค่าตลาดและแผงค้า</h3>
                                <p className="form-hint" style={{ margin: 0 }}>ค่าเริ่มต้นเวลาเพิ่มแผงใหม่ โซนของตลาด และข้อความในสัญญาเช่าแผง</p>
                            </div>
                        </div>

                        {/* 1. collection cycle — sets the rent type of new stalls */}
                        <div className="mk-block">
                            <div className="mk-block-title">การเก็บค่าแผง</div>
                            <div className="mk-seg" role="radiogroup" aria-label="รอบเก็บค่าแผงเริ่มต้น">
                                {([
                                    { key: 'daily', label: 'รายวัน', sub: 'ตลาดนัด / ถนนคนเดิน' },
                                    { key: 'weekly', label: 'รายสัปดาห์', sub: 'เปิด 1–3 วันต่อสัปดาห์' },
                                    { key: 'monthly', label: 'รายเดือน', sub: 'ตลาดสด / ล็อกประจำ' },
                                ] as const).map(c => {
                                    const on = (marketConfig.default_rent_cycle || 'daily') === c.key;
                                    return (
                                        <label key={c.key} className={`mk-seg-opt${on ? ' is-on' : ''}`}>
                                            <input type="radio" name="market_cycle" checked={on} onChange={() => handleMarketChange('default_rent_cycle', c.key)} />
                                            <strong>{c.label}</strong>
                                            <small>{c.sub}</small>
                                        </label>
                                    );
                                })}
                            </div>
                            <p className="form-hint">แผงที่เพิ่มใหม่จะเก็บเงินตามรอบนี้ ปรับรายแผงได้ในหน้าจัดการแผง</p>
                        </div>

                        {/* 2. zones — offered when giving a stall its zone */}
                        <div className="mk-block">
                            <div className="mk-block-title">
                                โซนในตลาด
                                <span className="mk-count">{marketConfig.zones?.length || 0} โซน</span>
                            </div>
                            {(marketConfig.zones?.length ?? 0) > 0 && (
                                <div className="mk-chips">
                                    {(marketConfig.zones || []).map(zone => (
                                        <span key={zone} className="mk-chip">
                                            {zone}
                                            <button type="button" onClick={() => handleRemoveZone(zone)} aria-label={`ลบ ${zone}`} title="ลบโซนนี้"><X size={12} /></button>
                                        </span>
                                    ))}
                                </div>
                            )}
                            <div className="mk-add">
                                <input
                                    type="text"
                                    className="form-input"
                                    placeholder="เช่น โซน A อาหาร"
                                    value={newZoneInput}
                                    onChange={e => setNewZoneInput(e.target.value)}
                                    onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); handleAddZone(); } }}
                                    aria-label="ชื่อโซนใหม่"
                                />
                                <button type="button" className="btn btn-secondary btn-sm" onClick={handleAddZone} disabled={!newZoneInput.trim()}>
                                    <Plus size={15} /> เพิ่มโซน
                                </button>
                            </div>
                            <p className="form-hint">รายชื่อนี้จะขึ้นเป็นตัวเลือกตอนตั้งโซนให้แผง ใช้แยกดูรอบเก็บเงิน วันตลาดหยุด และรายงาน</p>
                        </div>

                        {/* 3. contract wording — written into stall contracts, not billed */}
                        <div className="mk-block">
                            <div className="mk-block-title">ข้อความในสัญญาเช่าแผง</div>
                            <div className="settings-grid">
                                <div className="form-group">
                                    <label className="form-label" htmlFor="mk-size">ขนาดแผงมาตรฐาน</label>
                                    <input id="mk-size" type="text" className="form-input" value={marketConfig.default_stall_size || ''}
                                        onChange={e => handleMarketChange('default_stall_size', e.target.value)} placeholder="เช่น 2x2 ม." />
                                    <div className="mk-quick">
                                        {['2x2 ม.', '2.5x2.5 ม.', '3x3 ม.', '4x4 ม.'].map(size => (
                                            <button key={size} type="button" className={marketConfig.default_stall_size === size ? 'is-on' : ''}
                                                onClick={() => handleMarketChange('default_stall_size', size)}>{size}</button>
                                        ))}
                                    </div>
                                </div>
                                <div className="form-group">
                                    <label className="form-label" htmlFor="mk-waste">ค่าขยะ / ทำความสะอาด</label>
                                    <div className="mk-money">
                                        <input id="mk-waste" type="number" min={0} inputMode="decimal" className="form-input"
                                            value={marketConfig.waste_fee_per_stall ?? 0}
                                            onChange={e => handleMarketChange('waste_fee_per_stall', Number(e.target.value))} />
                                        <select className="form-input" value={marketConfig.waste_fee_cycle || 'daily'}
                                            onChange={e => handleMarketChange('waste_fee_cycle', e.target.value)} aria-label="ต่อ">
                                            <option value="daily">บาท / วัน</option>
                                            <option value="monthly">บาท / เดือน</option>
                                        </select>
                                    </div>
                                </div>
                                <div className="form-group">
                                    <label className="form-label" htmlFor="mk-elec">ค่าไฟเหมา (แผงที่ไม่มีมิเตอร์)</label>
                                    <div className="mk-money">
                                        <input id="mk-elec" type="number" min={0} inputMode="decimal" className="form-input"
                                            value={marketConfig.electricity_flat_fee ?? 0}
                                            onChange={e => handleMarketChange('electricity_flat_fee', Number(e.target.value))} />
                                        <span className="mk-unit">บาท / วัน</span>
                                    </div>
                                </div>
                            </div>
                            <div className="mk-note">
                                <span>ค่าเหล่านี้ใช้เขียนลงสัญญาเท่านั้น หากต้องการเรียกเก็บจริงในบิล ให้ตั้งเป็นค่าบริการที่หน้า “ค่าเช่าและค่าบริการ”</span>
                                <button type="button" className="btn btn-ghost btn-sm" onClick={() => setActiveTab('billing')}>ไปตั้งค่าบริการ</button>
                            </div>
                        </div>
                    </div>
                )}
                {/* Multi-Language Settings */}
                <div className="settings-section">
                    <h3 className="settings-title">
                        <Globe size={20} color="#0A6CC2" />
                        ภาษาของระบบและบิล
                    </h3>
                    <p className="form-hint" style={{ marginBottom: '1.25rem' }}>
                        กำหนดภาษาหลักของหอพักสำหรับใบแจ้งหนี้, สลิปความร้อน, และข้อความแจ้งเตือนผ่าน LINE
                    </p>

                    <div className="settings-grid">
                        <div className="form-group">
                            <label className="form-label">ภาษาเริ่มต้นของหอพัก (Default Language)</label>
                            <select
                                className="form-input"
                                style={{ padding: '0.75rem 1rem', fontSize: '1rem' }}
                                value={billForm.default_language}
                                onChange={e => handleBillFormChange('default_language', e.target.value)}
                            >
                                {LANGUAGE_OPTIONS.map(opt => (
                                    <option key={opt.code} value={opt.code}>
                                        {opt.flag} {opt.name} ({opt.nativeName})
                                    </option>
                                ))}
                            </select>
                            <p className="form-hint">ภาษาหลักที่ใช้สร้างบิลและข้อความแจ้งเตือน</p>
                        </div>

                        <div className="form-group">
                            <label className="form-label" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                                <span>โหมด 2 ภาษา (Bilingual Invoices)</span>
                                <input
                                    type="checkbox"
                                    checked={billForm.bilingual_mode}
                                    onChange={e => handleBillFormChange('bilingual_mode', e.target.checked)}
                                    style={{ width: '18px', height: '18px', cursor: 'pointer', accentColor: '#0A6CC2' }}
                                />
                            </label>
                            <p className="form-hint" style={{ marginTop: '0.25rem' }}>
                                พิมพ์บิลพร้อมคำแปลภาษาที่สองคู่ขนาน (เช่น ไทย + English)
                            </p>

                            {billForm.bilingual_mode && (
                                <div style={{ marginTop: '0.75rem' }}>
                                    <label className="form-label" style={{ fontSize: '0.85rem' }}>ภาษาที่สอง (Secondary Language)</label>
                                    <select
                                        className="form-input"
                                        style={{ padding: '0.6rem 0.85rem', fontSize: '0.9rem' }}
                                        value={billForm.secondary_language}
                                        onChange={e => handleBillFormChange('secondary_language', e.target.value)}
                                    >
                                        {LANGUAGE_OPTIONS.filter(o => o.code !== billForm.default_language).map(opt => (
                                            <option key={opt.code} value={opt.code}>
                                                {opt.flag} {opt.name} ({opt.nativeName})
                                            </option>
                                        ))}
                                    </select>
                                </div>
                            )}
                        </div>
                    </div>
                </div>

                {/* Dorm Logo Settings */}
                <div className="settings-section">
                    <h3 className="settings-title">
                        <ImageIcon size={20} color="#0A6CC2" />
                        โลโก้{terms.facilityType}
                    </h3>
                    <p className="form-hint" style={{ marginBottom: '1.25rem' }}>
                        โลโก้นี้จะแสดงที่หน้าเลือกสาขาหอพัก, มุมบนหน้า Dashboard, พอร์ทัลผู้เช่า, และบนใบแจ้งหนี้
                    </p>

                    <input ref={logoInputRef} type="file" accept="image/*" style={{ display: 'none' }} onChange={handleLogoChange} />
                    <div style={{ display: 'flex', alignItems: 'center', gap: '1.25rem', flexWrap: 'wrap' }}>
                        {dormLogo ? (
                            <div style={{ position: 'relative' }}>
                                <img
                                    src={dormLogo}
                                    alt="โลโก้หอพัก"
                                    style={{
                                        width: 84,
                                        height: 84,
                                        objectFit: 'contain',
                                        borderRadius: 16,
                                        border: '1.5px solid var(--color-primary)',
                                        background: '#FFFFFF',
                                        padding: 4,
                                        boxShadow: '0 4px 14px rgba(10, 108, 194, 0.18)'
                                    }}
                                />
                            </div>
                        ) : (
                            <div style={{
                                width: 84,
                                height: 84,
                                borderRadius: 16,
                                border: '2px dashed var(--color-gray-300)',
                                display: 'flex',
                                flexDirection: 'column',
                                alignItems: 'center',
                                justifyContent: 'center',
                                gap: '0.25rem',
                                color: 'var(--color-gray-400)',
                                background: 'var(--color-gray-50)'
                            }}>
                                <ImageIcon size={28} />
                                <span style={{ fontSize: '0.7rem' }}>ไม่มีโลโก้</span>
                            </div>
                        )}
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                            <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
                                <button
                                    type="button"
                                    onClick={() => logoInputRef.current?.click()}
                                    disabled={logoLoading}
                                    className="btn btn-primary btn-sm"
                                    style={{
                                        display: 'flex',
                                        alignItems: 'center',
                                        gap: '0.4rem',
                                        fontWeight: 600,
                                        opacity: logoLoading ? 0.7 : 1,
                                    }}
                                >
                                    {logoLoading ? (
                                        <span style={{ width: 14, height: 14, border: '2px solid rgba(255, 255, 255, 0.3)', borderTopColor: '#fff', borderRadius: '50%', animation: 'spin 0.8s linear infinite', display: 'inline-block' }} />
                                    ) : (
                                        <Upload size={14} />
                                    )}
                                    {dormLogo ? 'เปลี่ยนโลโก้' : 'อัปโหลดโลโก้หอพัก'}
                                </button>
                                {dormLogo && (
                                    <button
                                        type="button"
                                        onClick={() => setDormLogo(undefined)}
                                        className="btn btn-outline btn-sm"
                                        style={{
                                            display: 'flex',
                                            alignItems: 'center',
                                            gap: '0.35rem',
                                            color: '#EF4444',
                                            borderColor: '#FCA5A5'
                                        }}
                                    >
                                        <Trash2 size={14} /> ลบโลโก้
                                    </button>
                                )}
                            </div>
                            <p className="form-hint" style={{ margin: 0, fontSize: '0.8rem' }}>
                                รองรับ PNG หรือ JPG (แนะนำขนาด 400×400 px ขึ้นไป ระบบจะบีบอัดอัตโนมัติ)
                            </p>
                        </div>
                    </div>
                </div>

                </>
            )}

            {/* Billing Tab */}
            {activeTab === 'billing' && (
                <>
            {!canEditRates && (
                <div className="settings-section" style={{ fontSize: '0.875rem', color: 'var(--color-text-muted)' }}>
                    ค่าเช่าเริ่มต้น ค่าไฟ และค่าน้ำ แก้ได้เฉพาะเจ้าของหอ หรือคนที่เจ้าของหอเปิดสิทธิ์ให้
                </div>
            )}
            <fieldset disabled={!canEditRates} style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}>
            {/* Rent Settings */}
            <div className="settings-section">
                <h3 className="settings-title">
                    {formData.building_type === 'market' ? <Store size={20} color="#15803D" /> : <Home size={20} color="#15803D" />}
                    {terms.rentLabel}
                </h3>
                <div className="form-group">
                    <label className="form-label">
                        {formData.building_type === 'market'
                            ? `ค่าเช่าเริ่มต้น (บาท / ${marketConfig.default_rent_cycle === 'daily' ? 'วัน' : marketConfig.default_rent_cycle === 'weekly' ? 'สัปดาห์' : 'เดือน'})`
                            : 'ค่าเช่าเริ่มต้น (บาท)'
                        }
                    </label>
                    <input
                        type="number"
                        className="form-input mono"
                        style={{ maxWidth: '200px', padding: '0.75rem 1rem', fontSize: '1rem' }}
                        value={formData.room_rent}
                        onChange={e => handleChange('room_rent', e.target.value)}
                    />
                    <p className="form-hint">ค่าเช่าเริ่มต้นสำหรับ{terms.unitNamePlural}ใหม่ (แก้ไขราย{terms.unitName}ได้ในหน้า{terms.manageUnitsLabel})</p>
                </div>
            </div>

                {/* Electricity Settings */}
                <div className="settings-section">
                <h3 className="settings-title">
                    <Zap size={20} color="#F59E2E" />
                    {formData.building_type === 'commercial' ? 'ค่าไฟฟ้า (เริ่มต้น)' : 'ค่าไฟฟ้า'}
                </h3>
                <div className="form-group">
                    <label className="form-label">ราคาต่อหน่วย (บาท)</label>
                    <input
                        type="number"
                        className="form-input mono"
                        style={{ maxWidth: '200px', padding: '0.75rem 1rem', fontSize: '1rem' }}
                        value={formData.electricity_rate}
                        onChange={e => handleChange('electricity_rate', e.target.value)}
                    />
                    <p className="form-hint">
                        {formData.building_type === 'commercial'
                            ? 'ราคาเริ่มต้น (ห้องที่ไม่ได้ตั้งค่าเฉพาะจะใช้ค่านี้)'
                            : 'ราคาที่เรียกเก็บต่อหน่วยไฟฟ้า'
                        }
                    </p>
                    <p className="form-hint">
                        {config.electricity_config?.type === 'flat_rate_tier'
                            ? `ตอนนี้ค่าไฟตั้งต้นเป็นเหมาจ่าย ${config.electricity_config.flat_price ?? 0} บาท/เดือน — `
                            : ''}
                        ตั้งค่าไฟแบบเหมาจ่าย และเลือกคิดตามจริงหรือเหมาจ่ายรายห้อง ได้ที่หน้าจดมิเตอร์ (ปุ่ม "แก้อัตรา")
                    </p>
                </div>
            </div>

            {/* Water Settings - Dormitory */}
            <div className="settings-section">
                <h3 className="settings-title">
                    <Droplets size={20} color="#0A6CC2" />
                    <Home size={20} color="#0A6CC2" style={{ marginRight: '8px' }} />
                    ค่าน้ำประปา — หอพัก
                </h3>
                <p className="form-hint" style={{ marginBottom: 'var(--space-4)', fontSize: '0.875rem', color: 'var(--color-gray-500)' }}>
                    ใช้สำหรับห้องที่ตั้งประเภทเป็น "หอพัก"
                </p>
                {renderWaterForm('dorm', formData.dorm_water_type)}
            </div>

            {/* Water Settings - Commercial */}
            <div className="settings-section">
                <h3 className="settings-title">
                    <Droplets size={20} color="#0A6CC2" />
                    <Building2 size={20} color="#0A6CC2" style={{ marginRight: '8px' }} />
                    ค่าน้ำประปา — อาคารพาณิชย์
                </h3>
                <p className="form-hint" style={{ marginBottom: 'var(--space-4)', fontSize: '0.875rem', color: 'var(--color-gray-500)' }}>
                    ใช้สำหรับห้องที่ตั้งประเภทเป็น "พาณิชย์" (ตั้งค่าเฉพาะห้องได้ในหน้าจัดการห้อง)
                </p>
                {renderWaterForm('comm', formData.comm_water_type)}
            </div>
            </fieldset>

            {/* Bill Customization */}
            <div className="settings-section">
                <h3 className="settings-title">
                    <FileText size={20} color="#0A6CC2" />
                    ตั้งค่าใบแจ้งหนี้ / ใบเสร็จ
                </h3>
                <p className="form-hint" style={{ marginBottom: 'var(--space-4)', fontSize: '0.875rem', color: 'var(--color-gray-500)' }}>
                    ข้อมูลเหล่านี้จะแสดงในใบแจ้งหนี้ทุกใบ และเอกสารสรุปรายเดือน
                </p>

                {/* Dorm logo */}
                <div className="form-group" style={{ marginBottom: '1.25rem' }}>
                    <label className="form-label" style={{ display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
                        <ImageIcon size={15} /> โลโก้{terms.facilityType} (แสดงในพอร์ทัล{terms.tenantLabel})
                    </label>
                    <input ref={logoInputRef} type="file" accept="image/*" style={{ display: 'none' }} onChange={handleLogoChange} />
                    <div style={{ display: 'flex', alignItems: 'center', gap: '1rem', flexWrap: 'wrap' }}>
                        {dormLogo ? (
                            <img src={dormLogo} alt={`โลโก้${terms.facilityType}`} style={{ width: 72, height: 72, objectFit: 'contain', borderRadius: 10, border: '1.5px solid var(--color-gray-200)', background: '#F4F7FB', padding: 4 }} />
                        ) : (
                            <div style={{ width: 72, height: 72, borderRadius: 10, border: '1.5px dashed var(--color-gray-300)', display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--color-gray-400)', background: '#F4F7FB' }}>
                                <ImageIcon size={24} />
                            </div>
                        )}
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.4rem' }}>
                            <button
                                type="button"
                                onClick={() => logoInputRef.current?.click()}
                                disabled={logoLoading}
                                style={{
                                    padding: '0.5rem 1rem', borderRadius: 8, cursor: 'pointer',
                                    border: '1.5px solid var(--color-primary)', background: 'rgba(15, 76, 129,0.07)',
                                    color: 'var(--color-primary)', fontWeight: 600, fontSize: '0.875rem',
                                    display: 'flex', alignItems: 'center', gap: '0.35rem',
                                    opacity: logoLoading ? 0.6 : 1,
                                }}
                            >
                                {logoLoading
                                    ? <span style={{ width: 14, height: 14, border: '2px solid rgba(10, 108, 194, 0.3)', borderTopColor: '#0A6CC2', borderRadius: '50%', animation: 'spin 0.8s linear infinite', display: 'inline-block' }} />
                                    : <ImageIcon size={14} />
                                }
                                {dormLogo ? 'เปลี่ยนโลโก้' : 'อัพโหลดโลโก้'}
                            </button>
                            {dormLogo && (
                                <button
                                    type="button"
                                    onClick={() => setDormLogo(undefined)}
                                    style={{
                                        padding: '0.35rem 0.75rem', borderRadius: 8, cursor: 'pointer',
                                        border: '1px solid #FCA5A5', background: 'transparent',
                                        color: '#DC2626', fontWeight: 500, fontSize: '0.8rem',
                                        display: 'flex', alignItems: 'center', gap: '0.3rem',
                                    }}
                                >
                                    <Trash2 size={13} /> ลบโลโก้
                                </button>
                            )}
                        </div>
                    </div>
                    <p className="form-hint">รองรับ PNG/JPG ขนาดแนะนำ 400×400 px ขึ้นไป (บีบอัดอัตโนมัติ)</p>
                </div>

                <div className="settings-grid">
                    <div className="form-group">
                        <label className="form-label">{terms.facilityNameLabel}</label>
                        <input
                            type="text"
                            className="form-input"
                            style={{ padding: '0.75rem 1rem', fontSize: '1rem' }}
                            value={billForm.dorm_name}
                            onChange={e => handleBillFormChange('dorm_name', e.target.value)}
                            placeholder={formData.building_type === 'market' ? 'เช่น ตลาดนัดกรีนมาร์เก็ต' : 'เช่น หอพักสุขใจ'}
                        />
                    </div>
                    <div className="form-group">
                        <label className="form-label">เบอร์โทรศัพท์</label>
                        <input
                            type="text"
                            className="form-input"
                            style={{ padding: '0.75rem 1rem', fontSize: '1rem' }}
                            value={billForm.dorm_phone}
                            onChange={e => handleBillFormChange('dorm_phone', e.target.value)}
                            placeholder="เช่น 081-234-5678"
                        />
                    </div>
                </div>

                <div className="form-group">
                    <label className="form-label">ที่อยู่ ({terms.facilityType})</label>
                    <input
                        type="text"
                        className="form-input"
                        style={{ padding: '0.75rem 1rem', fontSize: '1rem' }}
                        value={billForm.dorm_address}
                        onChange={e => handleBillFormChange('dorm_address', e.target.value)}
                        placeholder="เช่น 123 ถ.มิตรภาพ อ.เมือง จ.ขอนแก่น 40000"
                    />
                </div>

                {places.length > 0 && (
                    <div className="form-group" style={{ border: '1px solid var(--color-gray-200)', borderRadius: 12, padding: '0.875rem 1rem' }}>
                        <label className="form-label" style={{ marginBottom: 2 }}>ชื่อบนบิลแยกตามตึก / โครงการ</label>
                        <p className="form-hint" style={{ marginTop: 0 }}>
                            สาขานี้มี {places.length} ตึก/โครงการ (จากช่อง "ตึก" ของแต่ละ{terms.unitPrefix.trim() || 'ห้อง'}) ใส่ชื่อ ที่อยู่ หรือเบอร์โทรของแต่ละแห่ง แล้วบิลของ{terms.unitPrefix.trim() || 'ห้อง'}ในแห่งนั้นจะใช้ข้อมูลนี้ที่หัวบิล ช่องที่เว้นว่างใช้ข้อมูลของสาขาด้านบน
                        </p>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.625rem' }}>
                            {places.map(place => (
                                <div key={place} style={{ display: 'grid', gridTemplateColumns: 'minmax(90px, 0.7fr) repeat(auto-fit, minmax(150px, 1fr))', gap: '0.5rem', alignItems: 'center' }}>
                                    <strong style={{ fontSize: '0.875rem', overflowWrap: 'anywhere' }}>{place}</strong>
                                    <input type="text" className="form-input" aria-label={`ชื่อบนบิลของ ${place}`} placeholder={billForm.dorm_name || 'ชื่อบนบิล'} maxLength={200}
                                        value={placeIssuers[place]?.name ?? ''} onChange={e => setPlace(place, 'name', e.target.value)} />
                                    <input type="text" className="form-input" aria-label={`ที่อยู่ของ ${place}`} placeholder={billForm.dorm_address || 'ที่อยู่'} maxLength={500}
                                        value={placeIssuers[place]?.address ?? ''} onChange={e => setPlace(place, 'address', e.target.value)} />
                                    <input type="text" className="form-input" aria-label={`เบอร์โทรของ ${place}`} placeholder={billForm.dorm_phone || 'เบอร์โทร'} maxLength={100}
                                        value={placeIssuers[place]?.phone ?? ''} onChange={e => setPlace(place, 'phone', e.target.value)} />
                                </div>
                            ))}
                        </div>
                    </div>
                )}

                <div className="form-group" style={{
                    background: 'var(--color-gray-50, #F4F7FB)',
                    border: '1px solid var(--color-gray-200, #DCE5EF)',
                    borderRadius: '12px',
                    padding: '1rem 1.125rem',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: '1rem',
                    flexWrap: 'wrap',
                }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', flex: 1, minWidth: '220px' }}>
                        {primaryBankAccount ? (
                            <BankLogo short={primaryBankAccount.bank_short} size={38} />
                        ) : (
                            <div style={{
                                width: 38, height: 38, borderRadius: '8px',
                                background: 'var(--color-warning-ultra-light, rgba(245, 158, 46, 0.14))',
                                display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0,
                            }}>
                                <Landmark size={18} color="var(--color-warning, #C2410C)" />
                            </div>
                        )}
                        <div style={{ minWidth: 0 }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
                                <strong style={{ fontSize: '0.875rem', color: 'var(--color-gray-900, #102A43)' }}>
                                    บัญชีรับเงิน & QR พร้อมเพย์บนบิล
                                </strong>
                                {primaryBankAccount ? (
                                    <span style={{
                                        fontSize: '0.75rem', fontWeight: 500, padding: '2px 8px', borderRadius: '6px',
                                        background: 'var(--color-success-ultra-light, rgba(21, 128, 61, 0.09))',
                                        color: 'var(--color-success, #15803D)',
                                    }}>
                                        ตั้งค่าแล้ว ({activeBankAccounts.length} บัญชี)
                                    </span>
                                ) : (
                                    <span style={{
                                        fontSize: '0.75rem', fontWeight: 500, padding: '2px 8px', borderRadius: '6px',
                                        background: 'var(--color-warning-ultra-light, rgba(245, 158, 46, 0.14))',
                                        color: 'var(--color-warning, #C2410C)',
                                    }}>
                                        ยังไม่ได้เพิ่มบัญชี
                                    </span>
                                )}
                            </div>
                            <div style={{ fontSize: '0.8125rem', color: 'var(--color-gray-600, #3E5872)', marginTop: '0.2rem', fontVariantNumeric: 'tabular-nums' }}>
                                {primaryBankAccount ? (
                                    <>
                                        {primaryBankAccount.account_name} · เลขบัญชี {maskAccountNumber(primaryBankAccount.account_number)}
                                        {primaryBankAccount.promptpay_id ? ` · พร้อมเพย์ ${maskPromptPayId(primaryBankAccount.promptpay_id)}` : ''}
                                    </>
                                ) : (
                                    'เพิ่มบัญชีธนาคารหรือเลขพร้อมเพย์ เพื่อให้บิลแสดง QR สแกนจ่ายและใช้ตรวจสลิปอัตโนมัติ'
                                )}
                            </div>
                        </div>
                    </div>
                    {uid && buildingId && (
                        <button
                            type="button"
                            className={primaryBankAccount ? 'btn btn-outline btn-sm' : 'btn btn-primary btn-sm'}
                            onClick={() => setShowBankModal(true)}
                        >
                            <Landmark size={15} /> {primaryBankAccount ? 'จัดการบัญชีรับเงิน' : 'เพิ่มบัญชี / พร้อมเพย์'}
                        </button>
                    )}
                </div>

                <div className="settings-grid">
                    <div className="form-group">
                        <label className="form-label">กำหนดชำระ (วันที่)</label>
                        <input
                            type="number"
                            className="form-input mono"
                            style={{ maxWidth: '120px', padding: '0.75rem 1rem', fontSize: '1rem' }}
                            value={billForm.due_day}
                            min={1}
                            max={31}
                            onChange={e => handleBillFormChange('due_day', e.target.value)}
                        />
                        <p className="form-hint">
                            วันสุดท้ายที่ต้องชำระ นับจากวันออกบิล: ออกบิลไม่เกินวันที่ {Number(billForm.due_day) || 5} ครบกำหนดในเดือนนั้น ออกหลังจากนั้นครบกำหนดวันที่ {Number(billForm.due_day) || 5} ของเดือนถัดไป
                        </p>
                    </div>
                </div>

                <div className="form-group">
                    <label className="form-label">หมายเหตุกำหนดชำระท้ายบิล</label>
                    <div className="seg" role="group" aria-label="วิธีตั้งหมายเหตุกำหนดชำระ" style={{ flexWrap: 'wrap' }}>
                        {DUE_NOTE_MODES.map(m => (
                            <button key={m.mode} type="button" className={`seg-item${billForm.due_note_mode === m.mode ? ' active' : ''}`} aria-pressed={billForm.due_note_mode === m.mode}
                                onClick={() => setBillForm(prev => ({
                                    ...prev, due_note_mode: m.mode,
                                    // a date to start from: what the automatic rule gives a bill issued today
                                    due_fixed_date: m.mode === 'fixed' && !isIsoDay(prev.due_fixed_date) ? duePreview.auto : prev.due_fixed_date,
                                }))}>
                                {m.label}
                            </button>
                        ))}
                    </div>
                    <p className="form-hint" style={{ marginTop: '0.375rem' }}>{DUE_NOTE_MODES.find(m => m.mode === billForm.due_note_mode)?.hint}</p>

                    {billForm.due_note_mode === 'fixed' && (
                        <div style={{ marginTop: '0.5rem' }}>
                            <input type="date" className="form-input mono" style={{ maxWidth: 200, padding: '0.75rem 1rem', fontSize: '1rem' }} aria-label="วันครบกำหนดที่กำหนดเอง"
                                value={billForm.due_fixed_date} onChange={e => handleBillFormChange('due_fixed_date', e.target.value)} />
                            <p className="form-hint">ใช้กับบิลที่ออกไม่เกินวันนี้ บิลที่ออกหลังจากนี้ระบบคำนวณให้อัตโนมัติ จนกว่าจะเข้ามาแก้วันที่ใหม่</p>
                        </div>
                    )}
                    {billForm.due_note_mode === 'manual' && (
                        <div style={{ marginTop: '0.5rem' }}>
                            <textarea className="form-input" rows={2} maxLength={300} style={{ padding: '0.75rem 1rem', fontSize: '1rem' }} aria-label="ข้อความหมายเหตุท้ายบิล"
                                value={billForm.footer_text} onChange={e => handleBillFormChange('footer_text', e.target.value)}
                                placeholder={`เช่น กรุณาชำระภายในวันที่ ${DUE_TOKEN} หากเกินกำหนดมีค่าปรับวันละ 50 บาท`} />
                            <button type="button" className="btn btn-outline btn-sm" style={{ marginTop: '0.375rem' }}
                                onClick={() => handleBillFormChange('footer_text', `${billForm.footer_text.trimEnd()} ${DUE_TOKEN}`.trimStart())}>
                                + แทรกวันครบกำหนด
                            </button>
                            <p className="form-hint">{DUE_TOKEN} จะถูกแทนด้วยวันครบกำหนดจริงของแต่ละบิล ถ้าไม่ใส่ ข้อความจะแสดงตามที่พิมพ์ไว้ทุกบิล</p>
                        </div>
                    )}

                    <div style={{ marginTop: '0.625rem', border: '1px solid var(--color-gray-200)', borderRadius: 12, padding: '0.625rem 0.875rem', fontSize: '0.875rem', lineHeight: 1.5 }}>
                        <div style={{ color: 'var(--color-gray-500)', fontSize: '0.75rem' }}>ตัวอย่างบนบิลที่ออกวันนี้</div>
                        <div style={{ whiteSpace: 'pre-line' }}>{duePreview.note || '—'}</div>
                    </div>
                    <p className="form-hint">ตั้งวันครบกำหนดหรือหมายเหตุเฉพาะห้องได้ที่หน้าแก้ไขห้อง และแก้วันครบกำหนดของบิลใบเดียวได้ที่ สรุปยอด → แก้ไขบิล</p>
                </div>
            </div>

            {/* Late fees + prorated rent */}
            <div className="settings-section">
                <h3 className="settings-title">
                    <Clock size={20} color="#E8740C" />
                    ค่าปรับล่าช้าและค่าเช่าตามจริง
                </h3>

                <div className="form-group">
                    <label className="form-label" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                        <span>คิดค่าปรับชำระล่าช้าอัตโนมัติ</span>
                        <input
                            type="checkbox"
                            checked={lateFee.enabled}
                            onChange={e => setLateFee(prev => ({ ...prev, enabled: e.target.checked }))}
                            style={{ width: '18px', height: '18px', cursor: 'pointer', accentColor: '#0A6CC2' }}
                        />
                    </label>
                    <p className="form-hint" style={{ marginTop: '0.25rem' }}>
                        ระบบตรวจทุกเช้า บิลที่ยังไม่จ่ายเลยวันครบกำหนดของบิลนั้น
                        {Number(lateFee.grace_days) > 0 ? ` + ผ่อนผัน ${lateFee.grace_days} วัน` : ''} จะได้รายการค่าปรับในห้องนั้น
                        และแจ้งในข้อความทวงทาง LINE ผู้เช่าที่ส่งสลิปแล้วรอตรวจจะไม่ถูกปรับเพิ่ม
                    </p>
                </div>

                {lateFee.enabled && (
                    <div className="settings-grid">
                        <div className="form-group">
                            <label className="form-label">วิธีคิด</label>
                            <select
                                className="form-input"
                                style={{ padding: '0.75rem 1rem', fontSize: '1rem' }}
                                value={lateFee.mode}
                                onChange={e => setLateFee(prev => ({ ...prev, mode: e.target.value as LateFeeConfig['mode'] }))}
                            >
                                <option value="per_day">รายวัน (บาท/วัน)</option>
                                <option value="flat">ครั้งเดียว (บาท)</option>
                            </select>
                        </div>
                        <div className="form-group">
                            <label className="form-label">{lateFee.mode === 'per_day' ? 'ค่าปรับต่อวัน (บาท)' : 'ค่าปรับ (บาท)'}</label>
                            <input
                                type="number"
                                className="form-input mono"
                                style={{ padding: '0.75rem 1rem', fontSize: '1rem' }}
                                min={0}
                                value={lateFee.amount}
                                onChange={e => setLateFee(prev => ({ ...prev, amount: Number(e.target.value) }))}
                            />
                        </div>
                        <div className="form-group">
                            <label className="form-label">ผ่อนผัน (วัน)</label>
                            <input
                                type="number"
                                className="form-input mono"
                                style={{ padding: '0.75rem 1rem', fontSize: '1rem' }}
                                min={0}
                                max={60}
                                value={lateFee.grace_days}
                                onChange={e => setLateFee(prev => ({ ...prev, grace_days: Number(e.target.value) }))}
                            />
                            <p className="form-hint">จำนวนวันหลังครบกำหนดที่ยังไม่คิดค่าปรับ</p>
                        </div>
                        {lateFee.mode === 'per_day' && (
                            <div className="form-group">
                                <label className="form-label">เพดานค่าปรับต่อบิล (บาท)</label>
                                <input
                                    type="number"
                                    className="form-input mono"
                                    style={{ padding: '0.75rem 1rem', fontSize: '1rem' }}
                                    min={0}
                                    value={lateFee.max_amount}
                                    onChange={e => setLateFee(prev => ({ ...prev, max_amount: Number(e.target.value) }))}
                                />
                                <p className="form-hint">0 = ไม่จำกัด</p>
                            </div>
                        )}
                    </div>
                )}

                <div className="form-group" style={{ marginTop: '0.5rem' }}>
                    <label className="form-label" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                        <span>คิดค่าเช่าตามจำนวนวัน เมื่อย้ายเข้า/ย้ายออกกลางเดือน</span>
                        <input
                            type="checkbox"
                            checked={prorateRentOn}
                            onChange={e => setProrateRentOn(e.target.checked)}
                            style={{ width: '18px', height: '18px', cursor: 'pointer', accentColor: '#0A6CC2' }}
                        />
                    </label>
                    <p className="form-hint" style={{ marginTop: '0.25rem' }}>
                        ใช้วันเข้าอยู่และวันย้ายออกจากข้อมูลผู้เช่า เช่น ค่าเช่า 3,100 บาท เข้าอยู่วันที่ 21 ต.ค. (11 จาก 31 วัน) คิด 1,100 บาท
                        ใช้กับห้องรายเดือนเท่านั้น แสดงเป็น “คิด 11/31 วัน” ในหน้าจดมิเตอร์ก่อนบันทึก
                    </p>
                </div>
            </div>
            </>
            )}

            {/* Contract & E-Sign Templates Tab */}
            {activeTab === 'contract' && (
                <ContractTemplatesSettingsSection
                    config={config}
                    onSaveConfig={onSaveConfig}
                />
            )}

            {/* Integrations Tab */}
            {activeTab === 'integrations' && (
                <>
            {uid && !isPaid && (
                <div className="settings-section">
                    <h3 className="settings-title"><MessageCircle size={20} color="#06C755" /> LINE OA ของคุณเอง</h3>
                    <PlanLockNote onUpgrade={onUpgrade}>
                        การเชื่อม LINE OA ของหอเอง (ส่งบิลในนามหอ เมนูด้านล่างแชท และ LIFF) ใช้ได้ในแพ็กเกจที่ชำระเงินหรือช่วงทดลองใช้
                    </PlanLockNote>
                </div>
            )}
            {/* a free account that connected one while it was paid still sees it here, to check it or disconnect it */}
            {uid && <LineOaCard ownerUid={uid} buildingId={buildingId} hideUnconnected={!isPaid} />}
            <ListingSettingsSection config={config} ownerUid={uid} buildingId={buildingId} locked={!isPaid} onUpgrade={onUpgrade} />
            <OwnerLineSection ownerUid={uid} canSendLine={isPaid} onUpgrade={onUpgrade} />
            <LineGroupSection ownerUid={uid} canSendLine={isPaid} onUpgrade={onUpgrade} />
            {uid && isPaid && <div className="settings-section"><PosLineCard ownerUid={uid} /></div>}
            {uid && !isPaid && (
                <div className="settings-section">
                    <h3 className="settings-title"><Store size={20} color="#0A6CC2" /> POS Care ทาง LINE</h3>
                    <PlanLockNote onUpgrade={onUpgrade}>คนเก็บเงินหน้างานเปิดหน้าเก็บเงินจาก LINE ได้ในแพ็กเกจที่ชำระเงินหรือช่วงทดลองใช้</PlanLockNote>
                </div>
            )}

            {/* LINE Integration */}
            <div className="settings-section" style={{ position: 'relative' }}>
            {!isPaid && (
                <div style={{
                    position: 'absolute', inset: 0, zIndex: 10,
                    background: 'rgba(255,255,255,0.82)',
                    backdropFilter: 'blur(3px)',
                    borderRadius: 'inherit',
                    display: 'flex', flexDirection: 'column',
                    alignItems: 'center', justifyContent: 'center', gap: '0.75rem',
                }}>
                    <div style={{
                        width: 48, height: 48, borderRadius: '50%',
                        background: 'linear-gradient(135deg,#0F4C81,#0F4C81)',
                        display: 'flex', alignItems: 'center', justifyContent: 'center',
                        boxShadow: '0 4px 16px rgba(15, 76, 129,0.3)',
                    }}>
                        <Lock size={22} color="#fff" />
                    </div>
                    <p style={{ margin: 0, fontWeight: 700, color: '#102A43', fontSize: '0.9375rem' }}>ฟีเจอร์สำหรับแพ็กเกจที่ชำระเงิน</p>
                    <button
                        onClick={onUpgrade}
                        style={{
                            background: 'linear-gradient(135deg,#0F4C81,#E8740C)',
                            color: '#fff', border: 'none', borderRadius: '10px',
                            padding: '0.625rem 1.5rem', fontWeight: 700, fontSize: '0.875rem',
                            cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '0.375rem',
                            boxShadow: '0 4px 14px rgba(15, 76, 129,0.35)',
                        }}
                    >
                        <Zap size={15} /> ดูแพ็กเกจ
                    </button>
                </div>
            )}
                <h3 className="settings-title">
                    <MessageCircle size={20} color="#06C755" />
                    เชื่อมต่อ LINE (ส่งบิลผ่าน LINE)
                </h3>
                <p className="form-hint" style={{ marginBottom: 'var(--space-5)' }}>
                    สร้าง Invite Link แล้วส่งให้ลูกหอ — กดลิ้งก์เดียว พิมพ์เลขห้อง แล้วจบ <CheckCircle2 size={14} color="#15803D" style={{ display: 'inline', verticalAlign: 'text-bottom' }} />
                </p>

                {/* Dorm Code row */}
                <div style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: '0.75rem',
                    marginBottom: 'var(--space-5)',
                    flexWrap: 'wrap',
                }}>
                    <div style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: '0.5rem',
                    }}>
                        <span style={{ fontSize: '0.8125rem', fontWeight: 600, color: 'var(--color-gray-600)', whiteSpace: 'nowrap' }}>
                            รหัสหอพัก
                        </span>
                        {dormCode ? (
                            <span style={{
                                fontFamily: 'var(--font-mono)',
                                fontWeight: 800,
                                fontSize: '1rem',
                                letterSpacing: '0.12em',
                                color: 'var(--color-gray-900)',
                                background: 'var(--color-gray-100)',
                                border: '1px solid var(--color-gray-200)',
                                borderRadius: 'var(--radius-md)',
                                padding: '0.25rem 0.75rem',
                            }}>
                                {dormCode}
                            </span>
                        ) : (
                            <span style={{ fontSize: '0.8125rem', color: 'var(--color-gray-400)' }}>ยังไม่มีรหัส</span>
                        )}
                    </div>
                    {!dormCode ? (
                        <button
                            className="btn btn-primary"
                            style={{ fontSize: '0.875rem' }}
                            onClick={() => {
                                const code = generateDormCode();
                                setDormCode(code);
                                onSaveConfig({ ...config, dorm_code: code });
                            }}
                        >
                            <RefreshCw size={14} /> สร้างรหัส
                        </button>
                    ) : (
                        <button
                            style={{
                                display: 'inline-flex', alignItems: 'center', gap: '0.375rem',
                                background: 'transparent',
                                color: 'var(--color-gray-500)',
                                border: '1px solid var(--color-gray-200)',
                                borderRadius: 'var(--radius-md)',
                                padding: '0.375rem 0.75rem',
                                fontSize: '0.8125rem', fontWeight: 500,
                                cursor: 'pointer',
                            }}
                            onClick={() => {
                                if (!confirm('สร้างรหัสใหม่?\nInvite Link เก่าจะใช้ไม่ได้ แต่ลูกหอที่ลงทะเบียนแล้วยังรับบิลได้ตามปกติ')) return;
                                const code = generateDormCode();
                                setDormCode(code);
                                onSaveConfig({ ...config, dorm_code: code });
                            }}
                        >
                            <RefreshCw size={13} /> รหัสใหม่
                        </button>
                    )}
                </div>

                {/* Invite Link Card */}
                {dormCode && (() => {
                    const lineOaId = residentOaId(config.building_type);
                    // LINE URL scheme: https://line.me/R/oaMessage/{OA ID}/?{text}
                    // The OA ID ("@xxxx") and the message must both be URL-encoded,
                    // otherwise LINE can't resolve the account ("ไม่พบผู้ใช้").
                    const inviteLink = lineOaId
                        ? `https://line.me/R/oaMessage/${encodeURIComponent(lineOaId)}/?${encodeURIComponent(dormCode)}`
                        : null;

                    return (
                        <div style={{
                            borderRadius: 'var(--radius-xl)',
                            border: '1.5px solid #06C755',
                            overflow: 'hidden',
                        }}>
                            {/* Card Header */}
                            <div style={{
                                background: '#06C755',
                                padding: '0.625rem 1rem',
                                display: 'flex',
                                alignItems: 'center',
                                gap: '0.5rem',
                            }}>
                                <MessageCircle size={15} color="#fff" />
                                <span style={{ fontWeight: 700, fontSize: '0.875rem', color: '#fff' }}>
                                    Invite Link สำหรับลูกหอ
                                </span>
                                <span style={{ fontSize: '0.75rem', color: 'rgba(255,255,255,0.75)', marginLeft: 'auto' }}>
                                    กดครั้งเดียว → พิมพ์เลขห้อง → เสร็จ
                                </span>
                            </div>

                            {/* Card Body */}
                            <div style={{
                                background: 'var(--color-white)',
                                padding: 'var(--space-4)',
                                display: 'flex',
                                flexDirection: 'column',
                                gap: 'var(--space-3)',
                            }}>
                                {!lineOaId ? (
                                    /* Warning: no LINE OA configured */
                                    <div style={{
                                        display: 'flex',
                                        alignItems: 'flex-start',
                                        gap: '0.5rem',
                                        background: 'oklch(0.975 0.020 75)',
                                        border: '1px solid oklch(0.88 0.08 75)',
                                        borderRadius: 'var(--radius-md)',
                                        padding: '0.75rem 1rem',
                                        fontSize: '0.875rem',
                                        color: 'var(--color-gray-700)',
                                        lineHeight: 1.6,
                                    }}>
                                        <AlertTriangle size={16} style={{ color: 'oklch(0.620 0.160 75)', flexShrink: 0, marginTop: 2 }} />
                                        <span>
                                            ยังไม่ได้ตั้งค่า LINE OA —{' '}
                                            เพิ่ม{' '}
                                            <code style={{
                                                background: 'rgba(0,0,0,0.07)',
                                                padding: '1px 6px',
                                                borderRadius: 4,
                                                fontFamily: 'var(--font-mono)',
                                                fontSize: '0.8em',
                                            }}>VITE_LINE_OA_ID</code>{' '}
                                            ใน .env แล้ว deploy ใหม่
                                        </span>
                                    </div>
                                ) : (
                                    <>
                                        {/* Link row */}
                                        <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center', flexWrap: 'wrap' }}>
                                            <div style={{
                                                flex: 1,
                                                minWidth: 0,
                                                background: 'var(--color-gray-50)',
                                                border: '1px solid var(--color-gray-200)',
                                                borderRadius: 'var(--radius-md)',
                                                padding: '0.5rem 0.875rem',
                                                fontFamily: 'var(--font-mono)',
                                                fontSize: '0.75rem',
                                                color: 'var(--color-gray-500)',
                                                overflow: 'hidden',
                                                textOverflow: 'ellipsis',
                                                whiteSpace: 'nowrap',
                                            }}>
                                                {inviteLink}
                                            </div>
                                            <div style={{ display: 'flex', gap: '0.375rem', flexShrink: 0 }}>
                                                <button
                                                    style={{
                                                        display: 'inline-flex', alignItems: 'center', gap: '0.375rem',
                                                        background: '#06C755', color: '#fff',
                                                        border: 'none', borderRadius: 'var(--radius-md)',
                                                        padding: '0.5rem 0.875rem',
                                                        fontWeight: 600, fontSize: '0.875rem',
                                                        cursor: 'pointer', whiteSpace: 'nowrap',
                                                        transition: 'opacity 0.15s',
                                                    }}
                                                    onMouseOver={e => (e.currentTarget.style.opacity = '0.85')}
                                                    onMouseOut={e => (e.currentTarget.style.opacity = '1')}
                                                    onClick={() => {
                                                        navigator.clipboard.writeText(inviteLink!);
                                                        setCodeCopied(true);
                                                        setTimeout(() => setCodeCopied(false), 2500);
                                                    }}
                                                >
                                                    {codeCopied ? <Check size={14} /> : <Copy size={14} />}
                                                    {codeCopied ? 'คัดลอกแล้ว!' : 'คัดลอก'}
                                                </button>
                                                {'share' in navigator && (
                                                    <button
                                                        style={{
                                                            display: 'inline-flex', alignItems: 'center', gap: '0.375rem',
                                                            background: 'transparent',
                                                            color: 'var(--color-gray-600)',
                                                            border: '1px solid var(--color-gray-200)',
                                                            borderRadius: 'var(--radius-md)',
                                                            padding: '0.5rem 0.875rem',
                                                            fontWeight: 500, fontSize: '0.875rem',
                                                            cursor: 'pointer', whiteSpace: 'nowrap',
                                                        }}
                                                        onClick={() => navigator.share({
                                                            title: `ลงทะเบียนรับบิล — ${billForm.dorm_name || 'หอพัก'}`,
                                                            text: 'กดลิ้งก์เพื่อลงทะเบียนรับบิลค่าน้ำ-ไฟผ่าน LINE ได้เลยค่ะ',
                                                            url: inviteLink!,
                                                        })}
                                                    >
                                                        <Share2 size={14} /> แชร์
                                                    </button>
                                                )}
                                                <a
                                                    href={inviteLink!}
                                                    target="_blank"
                                                    rel="noopener noreferrer"
                                                    title="ทดสอบลิ้งก์"
                                                    style={{
                                                        display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
                                                        background: 'transparent',
                                                        color: 'var(--color-gray-500)',
                                                        border: '1px solid var(--color-gray-200)',
                                                        borderRadius: 'var(--radius-md)',
                                                        padding: '0.5rem 0.625rem',
                                                        textDecoration: 'none',
                                                    }}
                                                >
                                                    <ExternalLink size={14} />
                                                </a>
                                            </div>
                                        </div>

                                        {/* QR Code toggle */}
                                        <div>
                                            <button
                                                style={{
                                                    display: 'inline-flex', alignItems: 'center', gap: '0.375rem',
                                                    background: 'transparent',
                                                    color: 'var(--color-gray-600)',
                                                    border: '1px solid var(--color-gray-200)',
                                                    borderRadius: 'var(--radius-md)',
                                                    padding: '0.5rem 0.875rem',
                                                    fontWeight: 500, fontSize: '0.8125rem',
                                                    cursor: 'pointer',
                                                }}
                                                onClick={() => setShowQR(v => !v)}
                                            >
                                                <QrCode size={14} />
                                                {showQR ? 'ซ่อน QR Code' : 'แสดง QR Code (ปริ้นติดประกาศ)'}
                                            </button>

                                            {showQR && (
                                                <div style={{
                                                    marginTop: 'var(--space-3)',
                                                    display: 'flex',
                                                    flexDirection: 'column',
                                                    alignItems: 'center',
                                                    gap: 'var(--space-3)',
                                                    background: '#fff',
                                                    borderRadius: 'var(--radius-xl)',
                                                    padding: 'var(--space-6)',
                                                    border: '1px solid var(--color-gray-200)',
                                                }}>
                                                    <QRCodeCanvas 
                                                        id="invite-qr-canvas"
                                                        value={inviteLink!} 
                                                        size={192} 
                                                        level="H" 
                                                        marginSize={2} 
                                                        imageSettings={{
                                                            src: horcareLogo,
                                                            height: 32,
                                                            width: 32,
                                                            excavate: true,
                                                        }}
                                                    />
                                                    <div style={{ textAlign: 'center' }}>
                                                        <div style={{ fontWeight: 700, fontSize: '0.9375rem', color: '#111' }}>
                                                            {billForm.dorm_name || 'หอพัก'}
                                                        </div>
                                                        <div style={{ fontSize: '0.8rem', color: '#777', marginTop: '0.2rem' }}>
                                                            สแกน QR เพื่อรับบิลผ่าน LINE
                                                        </div>
                                                    </div>

                                                    {/* Hidden Print Area */}
                                                    <div className="qr-print-wrapper">
                                                        <div style={{ textAlign: 'center', fontFamily: 'var(--font-sans)' }}>
                                                            <h1 style={{ fontSize: '2.5rem', marginBottom: '0.25rem', color: '#111' }}>{billForm.dorm_name || 'หอพัก'}</h1>
                                                            <h2 style={{ fontSize: '1.5rem', fontWeight: 'normal', color: '#444' }}>
                                                                สแกน QR Code แล้วพิมพ์รหัสเพื่อลงทะเบียน
                                                            </h2>
                                                            <div style={{ margin: '1.5rem auto', padding: '1rem', background: '#fff', borderRadius: '1.5rem', border: '2px solid #eee', display: 'inline-block' }}>
                                                                <QRCodeCanvas 
                                                                    value={inviteLink!} 
                                                                    size={360} 
                                                                    level="H" 
                                                                    imageSettings={{ src: horcareLogo, height: 60, width: 60, excavate: true }}
                                                                />
                                                            </div>
                                                            <div style={{ fontSize: '1.25rem', color: '#555', marginTop: '0.5rem' }}>
                                                                รหัสลงทะเบียน: <strong style={{ fontSize: '2.25rem', color: '#22A35A', letterSpacing: '4px', background: '#eff8f2', padding: '0.5rem 1.5rem', borderRadius: '1rem', display: 'inline-block', border: '2px dashed #22a35a' }}>{dormCode}</strong>
                                                            </div>
                                                            
                                                            <div style={{ display: 'flex', gap: '3rem', justifyContent: 'center', alignItems: 'center', marginTop: '2rem' }}>
                                                                <img src="https://upload.wikimedia.org/wikipedia/commons/4/41/LINE_logo.svg" style={{ height: 65 }} alt="LINE" />
                                                                <div style={{ width: '2px', height: '50px', background: '#ddd' }}></div>
                                                                <img src={horcareLogo} style={{ height: 60 }} alt="HorCare" />
                                                            </div>
                                                        </div>
                                                    </div>
                                                    <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', justifyContent: 'center' }}>
                                                        <button
                                                            style={{
                                                                display: 'inline-flex', alignItems: 'center', gap: '0.375rem',
                                                                background: 'transparent', color: '#555',
                                                                border: '1px solid #ddd', borderRadius: 8,
                                                                padding: '0.5rem 1rem', fontSize: '0.8125rem',
                                                                cursor: 'pointer',
                                                            }}
                                                            onClick={() => window.print()}
                                                        >
                                                            <Printer size={16} style={{ display: 'inline', verticalAlign: 'text-bottom' }} /> พิมพ์
                                                        </button>
                                                        <button
                                                            style={{
                                                                display: 'inline-flex', alignItems: 'center', gap: '0.375rem',
                                                                background: '#22A35A', color: '#fff',
                                                                border: 'none', borderRadius: 8,
                                                                padding: '0.5rem 1rem', fontSize: '0.8125rem',
                                                                cursor: 'pointer',
                                                            }}
                                                            onClick={() => {
                                                                const canvas = document.getElementById('invite-qr-canvas') as HTMLCanvasElement;
                                                                if (canvas) {
                                                                    const url = canvas.toDataURL('image/png');
                                                                    const a = document.createElement('a');
                                                                    a.href = url;
                                                                    a.download = 'horcare-invite-qr.png';
                                                                    a.click();
                                                                }
                                                            }}
                                                        >
                                                            <ImageIcon size={16} style={{ display: 'inline', verticalAlign: 'text-bottom' }} /> โหลดเป็น PNG
                                                        </button>
                                                    </div>
                                                </div>
                                            )}
                                        </div>

                                        {/* How-to strip */}
                                        <div style={{
                                            background: 'var(--color-gray-50)',
                                            borderRadius: 'var(--radius-md)',
                                            padding: '0.625rem 0.875rem',
                                            fontSize: '0.8rem',
                                            color: 'var(--color-gray-500)',
                                            lineHeight: 1.8,
                                        }}>
                                            <div style={{ fontWeight: 600, color: 'var(--color-gray-700)', marginBottom: '0.2rem', fontSize: '0.8125rem' }}>วิธีใช้สำหรับเจ้าของหอ</div>
                                            <ol style={{ paddingLeft: '1.125rem', margin: 0 }}>
                                                <li>คัดลอก Invite Link หรือ QR Code → ส่งให้ลูกหอ (LINE กลุ่ม / ติดป้าย / ใบแจ้งหนี้)</li>
                                                <li>ลูกหอกดลิ้งก์ → LINE เปิดขึ้นมาพร้อมรหัสหอ → พิมพ์แค่เลขห้อง → เสร็จ</li>
                                            </ol>
                                            <div style={{ marginTop: '0.375rem', color: 'var(--color-gray-400)', fontSize: '0.775rem' }}>
                                                <Lightbulb size={14} style={{ display: 'inline', verticalAlign: 'text-bottom' }} /> ลูกหอใหม่ลงทะเบียนห้องเดิม → คนเก่าออกจากระบบอัตโนมัติ
                                            </div>
                                        </div>
                                    </>
                                )}
                            </div>
                        </div>
                    );
                })()}
            </div>

            {/* Tenant Portal PIN */}
            <div className="settings-section" style={{ position: 'relative' }}>
            {!isPaid && (
                <div style={{
                    position: 'absolute', inset: 0, zIndex: 10,
                    background: 'rgba(255,255,255,0.82)',
                    backdropFilter: 'blur(3px)',
                    borderRadius: 'inherit',
                    display: 'flex', flexDirection: 'column',
                    alignItems: 'center', justifyContent: 'center', gap: '0.75rem',
                }}>
                    <div style={{
                        width: 48, height: 48, borderRadius: '50%',
                        background: 'linear-gradient(135deg,#0F4C81,#0F4C81)',
                        display: 'flex', alignItems: 'center', justifyContent: 'center',
                        boxShadow: '0 4px 16px rgba(15, 76, 129,0.3)',
                    }}>
                        <Lock size={22} color="#fff" />
                    </div>
                    <p style={{ margin: 0, fontWeight: 700, color: '#102A43', fontSize: '0.9375rem' }}>ฟีเจอร์สำหรับแพ็กเกจที่ชำระเงิน</p>
                    <button
                        onClick={onUpgrade}
                        style={{
                            background: 'linear-gradient(135deg,#0F4C81,#E8740C)',
                            color: '#fff', border: 'none', borderRadius: '10px',
                            padding: '0.625rem 1.5rem', fontWeight: 700, fontSize: '0.875rem',
                            cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '0.375rem',
                            boxShadow: '0 4px 14px rgba(15, 76, 129,0.35)',
                        }}
                    >
                        <Zap size={15} /> ดูแพ็กเกจ
                    </button>
                </div>
            )}
                <h3 className="settings-title">
                    <Lock size={20} color="#15803D" />
                    พอร์ทัลผู้เช่า — PIN
                </h3>
                <p className="form-hint" style={{ marginBottom: 'var(--space-4)', fontSize: '0.875rem', color: 'var(--color-gray-500)' }}>
                    ถ้าตั้งค่า PIN ผู้เช่าต้องกรอก 4 หลักก่อนเข้าดูบิลและแจ้งซ่อม — ปล่อยว่างไว้เพื่อปิดการตรวจสอบ
                </p>
                <div className="form-group" style={{ marginBottom: 0 }}>
                    <label className="form-label">PIN (4 หลัก)</label>
                    <input
                        type="text"
                        className="form-input mono"
                        inputMode="numeric"
                        maxLength={4}
                        placeholder="ปล่อยว่าง = ไม่ต้องกรอก PIN"
                        style={{ maxWidth: '180px', padding: '0.75rem 1rem', fontSize: '1.25rem', letterSpacing: '0.25em' }}
                        value={portalPin}
                        onChange={e => {
                            const v = e.target.value.replace(/\D/g, '').slice(0, 4);
                            setPortalPin(v);
                        }}
                    />
                    {portalPin && portalPin.length !== 4 && (
                        <p className="form-hint" style={{ color: '#DC2626' }}>PIN ต้องมี 4 หลัก</p>
                    )}
                </div>
            </div>
            </>
            )}


            {/* Theme Settings (General Tab) */}
            {activeTab === 'general' && (
                <div className="settings-section">
                <h3 className="settings-title">
                    <Palette size={20} color="#0A6CC2" />
                    ธีมและสีสันของระบบ
                </h3>

                {/* Mode Toggle — Light / Dark / System */}
                <div style={{ marginBottom: '1.75rem' }}>
                    <div style={{ fontSize: '0.8125rem', fontWeight: 600, color: 'var(--color-gray-600)', marginBottom: '0.625rem' }}>
                        โหมดแสดงผล
                    </div>
                    <div style={{
                        display: 'inline-flex',
                        background: 'var(--color-gray-100)',
                        borderRadius: '12px',
                        padding: '4px',
                        gap: '3px',
                        border: '1px solid var(--color-gray-200)',
                    }}>
                        {([
                            { id: 'light'  as const, label: 'สว่าง', Icon: Sun     },
                            { id: 'dark'   as const, label: 'มืด',   Icon: Moon    },
                            { id: 'system' as const, label: 'ระบบ',  Icon: Monitor },
                        ]).map(({ id, label, Icon }) => {
                            const isActive = mode === id;
                            return (
                                <button
                                    key={id}
                                    id={`mode-btn-${id}`}
                                    onClick={() => onSetMode(id)}
                                    style={{
                                        display: 'flex', alignItems: 'center', gap: '0.375rem',
                                        padding: '0.5rem 1.125rem',
                                        borderRadius: '9px',
                                        border: 'none',
                                        cursor: 'pointer',
                                        fontSize: '0.8125rem', fontWeight: isActive ? 700 : 500,
                                        background: isActive ? 'var(--color-white)' : 'transparent',
                                        color: isActive ? 'var(--color-primary)' : 'var(--color-gray-500)',
                                        boxShadow: isActive ? 'var(--shadow-md)' : 'none',
                                        transition: 'all 0.18s ease',
                                        whiteSpace: 'nowrap',
                                    }}
                                >
                                    <Icon size={14} />
                                    {label}
                                </button>
                            );
                        })}
                    </div>
                    <p className="form-hint" style={{ marginTop: '0.5rem', fontSize: '0.8125rem' }}>
                        {mode === 'system' ? <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}><SettingsIcon size={14} /> ตามโหมดของอุปกรณ์ — เปลี่ยนอัตโนมัติเมื่อ OS สลับ</span> :
                         mode === 'dark'   ? <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}><Moon size={14} /> โหมดมืดไฮเทค — ดีไซน์ Deep Navy ถนอมสายตา</span> :
                                            <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}><Sun size={14} /> โหมดสว่างมินิมอล — สะอาดตา คมชัด อ่านง่าย</span>}
                    </p>
                </div>

                {/* Brand Identity & Color System */}
                <div style={{
                    background: 'var(--color-bg-alt)',
                    border: '1px solid rgba(10, 108, 194, 0.2)',
                    borderRadius: '14px',
                    padding: '1.25rem',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '1rem',
                }}>
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '0.5rem' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                            <div style={{
                                width: 8, height: 8, borderRadius: '50%',
                                background: '#22A35A',
                                boxShadow: '0 0 8px #22A35A',
                            }} />
                            <span style={{ fontSize: '0.875rem', fontWeight: 700, color: 'var(--color-text)' }}>
                                ธีมทางการ HorCare Gen Z Hi-Tech (Active Standard)
                            </span>
                        </div>
                        <span style={{
                            fontSize: '0.75rem', fontWeight: 600,
                            padding: '0.2rem 0.6rem', borderRadius: '20px',
                            background: 'rgba(10, 108, 194, 0.1)', color: '#0A6CC2',
                            border: '1px solid rgba(10, 108, 194, 0.2)',
                        }}>
                            มาตรฐานสากลเดี่ยว
                        </span>
                    </div>

                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))', gap: '0.75rem' }}>
                        {[
                            { name: 'Deep Navy', code: '#080C14', desc: 'พื้นหลังหลัก/มิติ', color: '#102A43' },
                            { name: 'Electric Cyan', code: '#0A6CC2', desc: 'สีปุ่มและไอคอน', color: '#0A6CC2' },
                            { name: 'Cyber Emerald', code: '#22A35A', desc: 'สถานะและผลรวม', color: '#22A35A' },
                            { name: 'Neon Orange', code: '#E8740C', desc: 'แจ้งเตือน/เน้นย้ำ', color: '#E8740C' },
                        ].map((swatch, idx) => (
                            <div key={idx} style={{
                                background: 'var(--color-card)',
                                border: '1px solid var(--color-gray-200)',
                                borderRadius: '10px',
                                padding: '0.625rem',
                                display: 'flex',
                                alignItems: 'center',
                                gap: '0.625rem',
                            }}>
                                <div style={{
                                    width: '28px', height: '28px', borderRadius: '8px',
                                    background: swatch.color, flexShrink: 0,
                                    border: '1px solid rgba(0,0,0,0.1)',
                                    boxShadow: `0 2px 8px ${swatch.color}44`,
                                }} />
                                <div>
                                    <div style={{ fontSize: '0.8rem', fontWeight: 700, color: 'var(--color-text)', lineHeight: 1.2 }}>
                                        {swatch.name}
                                    </div>
                                    <div style={{ fontSize: '0.7rem', color: 'var(--color-gray-500)', fontFamily: 'var(--font-mono)' }}>
                                        {swatch.code}
                                    </div>
                                </div>
                            </div>
                        ))}
                    </div>
                </div>
                </div>
            )}


            {/* Push Notifications (Integrations Tab) */}
            {activeTab === 'integrations' && (
            <>
            <div className="settings-section">
                <h3 className="settings-title">
                    <Bell size={20} color="#0F4C81" />
                    การแจ้งเตือน
                </h3>
                <p className="form-hint" style={{ marginBottom: '1.25rem', fontSize: '0.875rem' }}>
                    รับการแจ้งเตือนบนมือถือ/เดสก์ท็อปเมื่อลูกหอแจ้งซ่อม, ส่งสลิป หรือมีเหตุการณ์สำคัญ
                </p>

                {permission === 'unsupported' ? (
                    <div style={{
                        display: 'flex', alignItems: 'center', gap: '0.625rem',
                        padding: '0.875rem 1rem', borderRadius: '12px',
                        background: 'var(--color-gray-100)', border: '1px solid var(--color-gray-200)',
                        fontSize: '0.875rem', color: 'var(--color-gray-500)',
                    }}>
                        <BellOff size={18} />
                        เบราว์เซอร์นี้ไม่รองรับ Push Notification
                    </div>
                ) : permission === 'denied' ? (
                    <div style={{
                        display: 'flex', alignItems: 'flex-start', gap: '0.625rem',
                        padding: '0.875rem 1rem', borderRadius: '12px',
                        background: '#FDEBD3', border: '1px solid #FBD9A8',
                        fontSize: '0.875rem', color: '#9A3412',
                    }}>
                        <AlertTriangle size={18} style={{ flexShrink: 0, marginTop: '0.1rem' }} />
                        <div>
                            <div style={{ fontWeight: 700, marginBottom: '0.25rem' }}>การแจ้งเตือนถูกบล็อค</div>
                            <div>กรุณาเปิดใช้งานในการตั้งค่าเบราว์เซอร์ → Site Settings → Notifications → Allow</div>
                        </div>
                    </div>
                ) : permission === 'granted' ? (
                    <div>
                        <div style={{
                        display: 'flex', alignItems: 'center', justifyContent: 'space-between',
                        gap: '1rem', flexWrap: 'wrap',
                        padding: '1rem 1.25rem', borderRadius: '14px',
                        background: enabled
                            ? 'linear-gradient(135deg, rgba(15, 76, 129,0.08), rgba(15, 76, 129,0.04))'
                            : 'var(--color-gray-50)',
                        border: enabled
                            ? '1.5px solid rgba(15, 76, 129,0.3)'
                            : '1.5px solid var(--color-gray-200)',
                        transition: 'all 0.2s',
                    }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem' }}>
                            <div style={{
                                width: 42, height: 42, borderRadius: '12px', flexShrink: 0,
                                background: enabled
                                    ? 'linear-gradient(135deg, #0F4C81, #0F4C81)'
                                    : 'var(--color-gray-200)',
                                display: 'flex', alignItems: 'center', justifyContent: 'center',
                                transition: 'background 0.2s',
                            }}>
                                {enabled
                                    ? <BellRing size={20} color="#fff" />
                                    : <BellOff size={20} color="var(--color-gray-500)" />
                                }
                            </div>
                            <div>
                                <div style={{ fontWeight: 700, fontSize: '0.9375rem', color: 'var(--color-text)' }}>
                                    {enabled ? 'เปิดการแจ้งเตือนแล้ว' : 'ปิดการแจ้งเตือน'}
                                </div>
                                <div style={{ fontSize: '0.8rem', color: 'var(--color-text-muted)', marginTop: '0.125rem' }}>
                                    {enabled
                                        ? 'จะได้รับ push เมื่อลูกหอแจ้งซ่อมหรือส่งสลิป'
                                        : 'เปิดเพื่อรับแจ้งเตือนแบบ real-time'
                                    }
                                </div>
                            </div>
                        </div>
                        {/* Toggle switch */}
                        <button
                            onClick={() => toggleEnabled(!enabled)}
                            disabled={notifLoading}
                            style={{
                                position: 'relative',
                                width: 52, height: 28, borderRadius: 14,
                                border: 'none', cursor: 'pointer', padding: 0, flexShrink: 0,
                                background: enabled
                                    ? 'linear-gradient(135deg, #0F4C81, #0F4C81)'
                                    : 'var(--color-gray-300)',
                                transition: 'background 0.25s',
                                opacity: notifLoading ? 0.6 : 1,
                            }}
                            aria-label={enabled ? 'ปิดการแจ้งเตือน' : 'เปิดการแจ้งเตือน'}
                        >
                            <span style={{
                                position: 'absolute',
                                top: 3, left: enabled ? 27 : 3,
                                width: 22, height: 22, borderRadius: '50%',
                                background: '#fff',
                                boxShadow: '0 1px 4px rgba(0,0,0,0.25)',
                                transition: 'left 0.2s',
                                display: 'block',
                            }} />
                        </button>
                    </div>

                    {/* Test notification button */}
                    <div style={{ marginTop: '0.75rem', display: 'flex', justifyContent: 'flex-end' }}>
                        <button
                            type="button"
                            disabled={testNotifSending}
                            onClick={async () => {
                                setTestNotifSending(true);
                                try {
                                    await testNotification();
                                    toast.success('ส่งการแจ้งเตือนทดสอบแล้ว! ตรวจสอบข้อความแจ้งเตือนที่แถบด้านบนหรือหน้าจอมือถือ');
                                } catch {
                                    toast.error('ไม่สามารถส่งการแจ้งเตือนทดสอบได้');
                                } finally {
                                    setTestNotifSending(false);
                                }
                            }}
                            style={{
                                display: 'inline-flex', alignItems: 'center', gap: '0.5rem',
                                padding: '0.5rem 1rem', borderRadius: '10px',
                                border: '1px solid #dce5ef', background: '#f4f7fb',
                                color: '#3E5872', fontSize: '0.8125rem', fontWeight: 600,
                                cursor: 'pointer', transition: 'all 0.15s ease',
                            }}
                        >
                            <Bell size={14} color="#0F4C81" />
                            {testNotifSending ? 'กำลังส่งแจ้งเตือน...' : 'ทดสอบส่งการแจ้งเตือน'}
                        </button>
                    </div>
                </div>
                ) : (
                    /* permission === 'default' — not asked yet */
                    <div style={{
                        display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '0.875rem',
                        padding: '1.75rem 1.5rem', borderRadius: '16px', textAlign: 'center',
                        background: 'linear-gradient(135deg, rgba(15, 76, 129,0.06), rgba(15, 76, 129,0.03))',
                        border: '1.5px dashed rgba(15, 76, 129,0.3)',
                    }}>
                        <div style={{
                            width: 56, height: 56, borderRadius: '16px',
                            background: 'linear-gradient(135deg, #0F4C81, #0F4C81)',
                            display: 'flex', alignItems: 'center', justifyContent: 'center',
                            boxShadow: '0 4px 16px rgba(15, 76, 129,0.35)',
                        }}>
                            <Bell size={26} color="#fff" />
                        </div>
                        <div>
                            <div style={{ fontWeight: 700, fontSize: '1rem', color: 'var(--color-text)', marginBottom: '0.375rem' }}>
                                เปิดรับการแจ้งเตือน
                            </div>
                            <div style={{ fontSize: '0.8375rem', color: 'var(--color-text-muted)', lineHeight: 1.6, maxWidth: 300 }}>
                                รู้ทันทีเมื่อมีการแจ้งซ่อม, ชำระเงิน หรือเหตุการณ์สำคัญ — แม้ไม่ได้เปิดแอป
                            </div>
                        </div>
                        <button
                            className="btn btn-primary"
                            onClick={handleRequestNotif}
                            disabled={notifRequesting}
                            style={{ padding: '0.75rem 2rem', fontSize: '0.9375rem', borderRadius: '12px', gap: '0.5rem' }}
                        >
                            {notifRequesting
                                ? <span style={{ width: 16, height: 16, border: '2px solid rgba(255,255,255,0.4)', borderTopColor: '#fff', borderRadius: '50%', display: 'inline-block', animation: 'spin 0.8s linear infinite' }} />
                                : <Bell size={17} />
                            }
                            {notifRequesting ? 'กำลังขอสิทธิ์...' : 'เปิดรับการแจ้งเตือน'}
                        </button>
                    </div>
                )}
            </div>
            </>
            )}


            {activeTab !== 'account' && activeTab !== 'contract' && (
            <div className={`settings-savebar${dirty ? ' dirty' : ''}`} role="region" aria-label="บันทึกการตั้งค่า">
                <span className="settings-savebar-note" aria-live="polite">
                    {dirty ? 'มีการแก้ไขที่ยังไม่ได้บันทึก' : 'บันทึกล่าสุดแล้ว'}
                </span>
                {dirty && <button type="button" className="btn btn-outline" onClick={() => setPrevConfig({ ...config }) /* a fresh copy makes the form reload from the saved config */}>ยกเลิกการแก้ไข</button>}
                <button type="button" className="btn btn-primary" onClick={handleSave} disabled={!dirty}>
                    <Save size={18} />
                    บันทึกการตั้งค่า
                </button>
            </div>
            )}

            {/* Account Tab */}
            {activeTab === 'account' && (
            <>
            {/* Change Password */}
            <div className="settings-section" style={{ borderTop: '1px solid var(--color-gray-200)', paddingTop: 'var(--space-6)' }}>
                <h3 className="settings-title">
                    <Lock size={20} color="#737373" />
                    เปลี่ยนรหัสผ่าน
                </h3>

                <div className="form-group">
                    <label className="form-label">รหัสผ่านปัจจุบัน</label>
                    <div style={{ position: 'relative', maxWidth: '300px' }}>
                        <input
                            type={showPasswords ? 'text' : 'password'}
                            className="form-input"
                            style={{ padding: '0.75rem 1rem', fontSize: '1rem' }}
                            value={currentPassword}
                            onChange={e => setCurrentPassword(e.target.value)}
                            placeholder="ใส่รหัสผ่านปัจจุบัน"
                            autoComplete="current-password"
                        />
                        <button
                            type="button"
                            onClick={() => setShowPasswords(!showPasswords)}
                            style={{
                                position: 'absolute', right: '12px', top: '50%',
                                transform: 'translateY(-50%)', background: 'none',
                                border: 'none', cursor: 'pointer', color: 'var(--color-gray-400)',
                                padding: '8px'
                            }}
                        >
                            {showPasswords ? <EyeOff size={20} /> : <Eye size={20} />}
                        </button>
                    </div>
                </div>

                <div className="settings-grid" style={{ maxWidth: '620px' }}>
                    <div className="form-group">
                        <label className="form-label">รหัสผ่านใหม่</label>
                        <input
                            type={showPasswords ? 'text' : 'password'}
                            className="form-input"
                            style={{ padding: '0.75rem 1rem', fontSize: '1rem' }}
                            value={newPassword}
                            onChange={e => setNewPassword(e.target.value)}
                            placeholder="อย่างน้อย 6 ตัวอักษร"
                            autoComplete="new-password"
                        />
                    </div>
                    <div className="form-group">
                        <label className="form-label">ยืนยันรหัสผ่านใหม่</label>
                        <input
                            type={showPasswords ? 'text' : 'password'}
                            className="form-input"
                            style={{ padding: '0.75rem 1rem', fontSize: '1rem' }}
                            value={confirmPassword}
                            onChange={e => setConfirmPassword(e.target.value)}
                            placeholder="กรอกรหัสผ่านใหม่อีกครั้ง"
                            autoComplete="new-password"
                        />
                    </div>
                </div>

                {passwordError && (
                    <div style={{
                        background: 'var(--color-danger-ultra-light)',
                        color: 'var(--color-danger)',
                        padding: 'var(--space-3) var(--space-4)',
                        borderRadius: 'var(--radius-md)',
                        fontSize: '0.875rem',
                        marginBottom: 'var(--space-4)',
                        border: '1px solid rgba(239,68,68,0.15)'
                    }}>
                        <AlertTriangle size={16} style={{ display: 'inline', marginRight: 4, verticalAlign: 'text-bottom' }} /> {passwordError}
                    </div>
                )}

                {passwordStatus === 'success' && (
                    <div style={{
                        background: 'var(--color-success-ultra-light)',
                        color: 'var(--color-success)',
                        padding: 'var(--space-3) var(--space-4)',
                        borderRadius: 'var(--radius-md)',
                        fontSize: '0.875rem',
                        marginBottom: 'var(--space-4)',
                        display: 'flex', alignItems: 'center', gap: 'var(--space-2)',
                        border: '1px solid rgba(34, 163, 90,0.15)'
                    }}>
                        <Check size={16} /> เปลี่ยนรหัสผ่านเรียบร้อยแล้ว!
                    </div>
                )}

                <button
                    className="btn btn-secondary"
                    onClick={handleChangePassword}
                    disabled={passwordStatus === 'loading' || !currentPassword || !newPassword || !confirmPassword}
                    style={{
                        background: 'var(--color-gray-100)',
                        color: 'var(--color-gray-700)',
                        border: '1px solid var(--color-gray-200)',
                        padding: '0.75rem 1.5rem',
                        fontSize: '1rem'
                    }}
                >
                    <Lock size={18} />
                    {passwordStatus === 'loading' ? 'กำลังเปลี่ยน...' : 'เปลี่ยนรหัสผ่าน'}
                </button>
            </div>
            </>
            )}
            </div>
            </div>
            {showBankModal && uid && buildingId && (
                <BankAccountsModal
                    ownerUid={uid}
                    buildingId={buildingId}
                    accounts={bankAccounts}
                    loading={bankAccountsLoading}
                    canManage={canManageBankAccounts}
                    legacyPromptPay={config.bill_customization?.promptpay_number ?? null}
                    onClose={() => setShowBankModal(false)}
                />
            )}
        </div>
    );
}
