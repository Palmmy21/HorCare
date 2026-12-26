import { useState, useEffect, memo } from 'react';
import { CHECKOUT_AMOUNTS } from '../../shared/plans';
import toast from 'react-hot-toast';
import {
    Check, X, Clock, ChevronLeft, ShieldCheck, Zap, MessageCircle, Loader2,
    Home, Building, Building2, CreditCard, Sparkles, Briefcase,
} from 'lucide-react';
import type { UserProfile, PlanName, BillingCycle } from '../../types';
import { canStartTrial, trialDaysLeft, TRIAL_DAYS } from '../../shared/trial';
import { apiPost } from '../../utils/api';

/* ----------- Free trial strip ----------- */
function TrialStrip({ profile, isGuest, onNeedAuth }: { profile?: UserProfile | null; isGuest?: boolean; onNeedAuth?: () => void }) {
    const [starting, setStarting] = useState(false);
    const daysLeft = trialDaysLeft(profile);

    if (!isGuest && daysLeft > 0) {
        return (
            <div className="pp-trial pp-trial-on">
                <Sparkles size={20} aria-hidden className="pp-trial-icon" />
                <div className="pp-trial-text">
                    <strong>กำลังทดลองใช้ HorCare Pro</strong>
                    <span>เหลืออีก {daysLeft} วัน · ใช้ได้ทุกฟีเจอร์ สมัครแพ็กเกจก่อนหมดเขตเพื่อใช้งานต่อเนื่อง</span>
                </div>
            </div>
        );
    }
    if (!isGuest && !canStartTrial(profile)) return null;

    const start = async () => {
        if (isGuest) { onNeedAuth?.(); return; }
        setStarting(true);
        try {
            await apiPost('trial', {});
            toast.success(`เริ่มทดลองใช้ HorCare Pro ${TRIAL_DAYS} วันแล้ว ใช้ได้ทุกฟีเจอร์`);
        } catch (err) {
            toast.error(err instanceof Error ? err.message : 'เริ่มทดลองใช้ไม่สำเร็จ');
        } finally {
            setStarting(false);
        }
    };

    return (
        <div className="pp-trial">
            <Sparkles size={20} aria-hidden className="pp-trial-icon" />
            <div className="pp-trial-text">
                <strong>ทดลองใช้ HorCare Pro ฟรี {TRIAL_DAYS} วัน</strong>
                <span>ใช้ได้ทุกฟีเจอร์ ไม่ต้องผูกบัตร ครบกำหนดแล้วกลับเป็นแผนฟรีเอง ข้อมูลไม่หาย</span>
            </div>
            <button type="button" className="btn btn-primary pp-trial-btn" onClick={start} disabled={starting}>
                {starting ? <Loader2 size={16} className="pp-spin" aria-hidden /> : null}
                {isGuest ? 'สมัครและเริ่มทดลองใช้' : 'เริ่มทดลองใช้ฟรี'}
            </button>
        </div>
    );
}

/* ----------- Plan definitions (stable ref) ----------- */
interface Plan {
    id: PlanName;
    name: string;
    icon: React.ElementType;
    roomRange: string;
    monthlyPrice: number;
    yearlyPrice: number;
    originalYearlyPrice: number;
    features: string[];
}

const PLANS: Plan[] = [
    {
        id: 'small', name: 'Start', icon: Home, roomRange: 'สูงสุด 50 ห้อง · 1 หอ',
        monthlyPrice: CHECKOUT_AMOUNTS.monthly_small, yearlyPrice: CHECKOUT_AMOUNTS.yearly_small, originalYearlyPrice: 1788,
        features: [
            'ห้องสูงสุด 50 ห้อง · 1 หอพัก',
            'จดมิเตอร์ไฟ / น้ำ + ออกบิลอัตโนมัติ',
            'ส่งบิลผ่าน LINE อัตโนมัติ',
            'QR โอนเงินในบิล',
            'หน้าแจ้งซ่อม (Maintenance board)',
            'ระบบจัดการ (สต็อก / ทรัพย์สิน / ค่าใช้จ่าย)',
            'หน้าจัดการการชำระเงิน',
            'Export PDF / สรุปยอดรายเดือน',
            '[no] Multi-หอ',
            '[no] ข้อมูลผู้เช่าเต็มรูปแบบ',
        ],
    },
    {
        id: 'medium', name: 'Plus', icon: Building, roomRange: 'สูงสุด 150 ห้อง · 5 หอ',
        monthlyPrice: CHECKOUT_AMOUNTS.monthly_medium, yearlyPrice: CHECKOUT_AMOUNTS.yearly_medium, originalYearlyPrice: 3108,
        features: [
            'ห้องสูงสุด 150 ห้อง · 5 หอพัก',
            'ทุกอย่างของ Start',
            'อ่านมิเตอร์จากรูปถ่ายด้วย AI',
            'Multi-หอ (สลับจัดการหลายอาคาร)',
            'ข้อมูลผู้เช่าเต็มรูปแบบ (สัญญา / มัดจำ)',
            'Dashboard วิเคราะห์รายได้ & vacancy',
            'Export รายงาน PDF / Excel',
            '[soon] ทีมงานสูงสุด 3 คน (RBAC)',
            '[soon] รายงานภาษี / บัญชี',
        ],
    },
    {
        id: 'large', name: 'HorCare', icon: Building2, roomRange: 'ไม่จำกัดห้อง · 5 สาขา',
        monthlyPrice: CHECKOUT_AMOUNTS.monthly_large, yearlyPrice: CHECKOUT_AMOUNTS.yearly_large, originalYearlyPrice: 4788,
        features: [
            'ห้องไม่จำกัด · สูงสุด 5 สาขา',
            'ผู้ช่วย AI ส่วนตัว "น้องแคร์"',
            'ตรวจสอบสลิปอัตโนมัติด้วย AI',
            'จดมิเตอร์ไฟ / น้ำ + ออกบิลอัตโนมัติ',
            'ส่งบิลและแจ้งเตือนผ่าน LINE อัตโนมัติ',
            'QR โอนเงินในบิล สลิปเข้าอัตโนมัติ',
            'อ่านมิเตอร์จากรูปถ่ายด้วย AI',
            'ติดต่อทีมงานแบบ real-time (LINE)',
            'ทีมงาน HorCare ดูแลเซ็ตอัพให้',
            'บัญชีทีมงาน ช่าง แม่บ้าน แยกสิทธิ์ตามหน้าที่',
            'LINE OA ของหอเอง · กล่องข้อความ · ประกาศ',
            'แผนผังห้อง ที่จอดรถ ใบแจ้งหนี้ พัสดุ สมุดบัญชี',
            'หน้าประกาศห้องว่างออนไลน์',
            'แอดมินเน็ต ดูเครื่องที่ใช้อยู่ ตัดเน็ต จำกัดความเร็ว (MikroTik)',
            'พิมพ์ QR ให้ผู้เช่าต่อ WiFi',
            'Priority Support ตลอด 24 ชม.',
        ],
    },
    {
        id: 'business', name: 'Business', icon: Briefcase, roomRange: 'ไม่จำกัดห้อง · ไม่จำกัดสาขา',
        monthlyPrice: CHECKOUT_AMOUNTS.monthly_business, yearlyPrice: CHECKOUT_AMOUNTS.yearly_business, originalYearlyPrice: 8148,
        features: [
            'สำหรับเจ้าของธุรกิจหลายแห่ง: ไม่จำกัดสาขาและห้อง',
            'ทุกอย่างของ HorCare Pro',
            'สรุปรวมรายได้ อัตราเข้าพัก และงานค้างของทุกสาขาในหน้าเดียว',
            'ดูยอด / บิลค้าง / ห้องว่างทุกสาขาผ่าน LINE ในคำสั่งเดียว (#ยอด)',
            'ทีมงาน ช่าง และแม่บ้าน ดูแลหลายสาขาในบัญชีเดียว',
            'ทีมงาน HorCare ช่วยย้ายข้อมูลทุกสาขาให้',
            'Priority Support ตลอด 24 ชม.',
        ],
    },
];

const LINE_URL = `https://line.me/R/oaMessage/${encodeURIComponent('@127qwwfi')}/?${encodeURIComponent('สนใจสมัครแพ็กเกจ HorCare')}`;
const baht = (n: number) => `฿${n.toLocaleString('th-TH')}`;
const cycleLabel = (c: BillingCycle) => (c === 'monthly' ? 'รายเดือน' : 'รายปี');

/** Yearly price against twelve months at the full yearly list price, rounded down so the claim is never overstated */
const yearlySavings = (plan: Plan) => Math.floor((1 - plan.yearlyPrice / plan.originalYearlyPrice) * 100);

function parseFeature(f: string): { label: string; kind: 'yes' | 'no' | 'soon' } {
    if (f.startsWith('[soon]')) return { label: f.slice(7), kind: 'soon' };
    if (f.startsWith('[no]')) return { label: f.slice(5), kind: 'no' };
    return { label: f, kind: 'yes' };
}

/* ----------- Plan card ----------- */
const PlanCard = memo(function PlanCard({ plan, cycle, isCurrent, isUpgrade, wide, onSelect }: {
    plan: Plan; cycle: BillingCycle; isCurrent?: boolean; isUpgrade?: boolean; wide?: boolean; onSelect: (p: Plan) => void;
}) {
    const price = cycle === 'monthly' ? plan.monthlyPrice : plan.yearlyPrice;
    const savings = yearlySavings(plan);
    const Icon = plan.icon;
    const cta = isCurrent ? `ต่ออายุ ${plan.name}` : isUpgrade ? `อัปเกรดเป็น ${plan.name}` : `สมัคร ${plan.name}`;

    return (
        <article className={`panel pp-card${wide ? ' pp-card-wide' : ''}`} aria-labelledby={`pp-name-${plan.id}`}>
            <div className="pp-buy">
                <div className="pp-plan-head">
                    <h2 id={`pp-name-${plan.id}`} className="pp-plan-name">
                        <Icon size={18} aria-hidden /> {plan.name}
                    </h2>
                    {isCurrent && <span className="badge badge-gray">แพ็กเกจปัจจุบัน</span>}
                </div>
                <p className="pp-plan-scope">{plan.roomRange}</p>

                <div className="pp-price" key={cycle}>
                    <span className="pp-price-value">{baht(price)}</span>
                    <span className="pp-price-per">/ {cycle === 'monthly' ? 'เดือน' : 'ปี'}</span>
                </div>
                <p className="pp-price-note">
                    {cycle === 'yearly' ? (
                        <>เฉลี่ย {baht(Math.round(plan.yearlyPrice / 12))} / เดือน · <s>{baht(plan.originalYearlyPrice)}</s> ประหยัด {savings}%</>
                    ) : (
                        <>หรือ {baht(plan.yearlyPrice)} / ปี ประหยัด {savings}%</>
                    )}
                </p>

                <button type="button" id={`pricing-btn-${plan.id}`} className="btn btn-primary pp-cta" onClick={() => onSelect(plan)}>
                    {cta} <Zap size={16} aria-hidden />
                </button>
                <p className="pp-pay-note"><CreditCard size={14} aria-hidden /> ชำระด้วย QR PromptPay หรือบัตร ผ่าน Stripe</p>
            </div>

            <ul className="pp-features" aria-label={`สิ่งที่ได้ในแพ็กเกจ ${plan.name}`}>
                {plan.features.map(f => {
                    const { label, kind } = parseFeature(f);
                    return (
                        <li key={f} className={`pp-feature pp-feature-${kind}`}>
                            {kind === 'yes' && <Check size={16} className="pp-feature-icon" aria-hidden />}
                            {kind === 'no' && <X size={16} className="pp-feature-icon" aria-label="ไม่รวม" />}
                            {kind === 'soon' && <Clock size={16} className="pp-feature-icon" aria-hidden />}
                            <span>{label}</span>
                            {kind === 'soon' && <span className="badge badge-gray">เร็วๆ นี้</span>}
                        </li>
                    );
                })}
            </ul>
        </article>
    );
});

/* ----------- Confirm before leaving for Stripe ----------- */
function ConfirmDialog({ plan, cycle, busy, onClose, onConfirm }: {
    plan: Plan; cycle: BillingCycle; busy: boolean; onClose: () => void; onConfirm: () => void;
}) {
    const price = cycle === 'monthly' ? plan.monthlyPrice : plan.yearlyPrice;

    useEffect(() => {
        const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !busy) onClose(); };
        document.addEventListener('keydown', onKey);
        return () => document.removeEventListener('keydown', onKey);
    }, [busy, onClose]);

    return (
        <div className="modal-overlay" onClick={() => !busy && onClose()}>
            <div className="modal pp-dialog" role="dialog" aria-modal="true" aria-labelledby="pp-dialog-title" onClick={e => e.stopPropagation()}>
                <div className="modal-body">
                    <h2 id="pp-dialog-title" className="pp-dialog-title">ยืนยันการสมัคร</h2>
                    <dl className="pp-summary">
                        <div><dt>แพ็กเกจ</dt><dd>{plan.name} · {cycleLabel(cycle)}</dd></div>
                        <div><dt>ใช้งานได้</dt><dd>{cycle === 'monthly' ? '1 เดือน' : '1 ปี'} นับจากวันที่ชำระ</dd></div>
                        <div className="pp-summary-total"><dt>ยอดชำระ</dt><dd>{baht(price)}</dd></div>
                    </dl>
                    <p className="pp-dialog-note">
                        <ShieldCheck size={16} aria-hidden />
                        <span>ระบบจะเปิดหน้าชำระเงินของ Stripe ในแท็บใหม่ จ่ายด้วย QR PromptPay หรือบัตรได้ แพ็กเกจจะเปิดใช้ทันทีหลังชำระสำเร็จ</span>
                    </p>
                </div>
                <div className="modal-footer">
                    <button type="button" className="btn btn-secondary" onClick={onClose} disabled={busy}>ยกเลิก</button>
                    <button type="button" className="btn btn-primary" onClick={onConfirm} disabled={busy}>
                        {busy ? <Loader2 size={16} className="pp-spin" aria-hidden /> : <ShieldCheck size={16} aria-hidden />}
                        {busy ? 'กำลังเปิดหน้าชำระเงิน…' : 'ไปหน้าชำระเงิน'}
                    </button>
                </div>
            </div>
        </div>
    );
}

/* ----------- Main PricingPage ----------- */
interface PricingPageProps {
    profile?: UserProfile | null;
    onBack?: () => void;
    /** ผู้ใช้ยังไม่ได้ล็อกอิน — แสดงแผนได้ แต่คลิกซื้อ → เรียก onNeedAuth แทน checkout */
    isGuest?: boolean;
    onNeedAuth?: (planId: string, cycle: BillingCycle) => void;
    /** Guest pressed "start the free trial": sign up first */
    onTrialNeedAuth?: () => void;
    /** Pre-select a plan from the guest flow after login */
    initialPlanId?: string;
    initialCycle?: BillingCycle;
    onSubscribed?: () => void;
}

export default function PricingPage({ profile, onBack, isGuest, onNeedAuth, onTrialNeedAuth, initialPlanId, initialCycle }: PricingPageProps) {
    const [cycle, setCycle] = useState<BillingCycle>(initialCycle ?? 'monthly');
    const [selectedPlan, setSelectedPlan] = useState<Plan | null>(() =>
        initialPlanId ? PLANS.find(p => p.id === initialPlanId) ?? null : null
    );
    const [processing, setProcessing] = useState(false);

    const handlePlanSelect = (plan: Plan) => {
        if (isGuest) onNeedAuth?.(plan.id, cycle);
        else setSelectedPlan(plan);
    };

    const handleConfirmPayment = async () => {
        if (!selectedPlan) return;

        const checkoutTab = window.open('', '_blank');
        setProcessing(true);
        try {
            const { getAuth } = await import('firebase/auth');
            const app = (await import('../../firebase/config')).default;
            const token = await getAuth(app).currentUser?.getIdToken();
            if (!token) throw new Error('กรุณาเข้าสู่ระบบใหม่อีกครั้ง');

            const res = await fetch('/api/create-checkout', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
                body: JSON.stringify({ plan: selectedPlan.id, cycle }),
            });
            if (!res.ok) {
                const errorData = await res.json().catch(() => ({}));
                throw new Error(errorData.error || `HTTP ${res.status}`);
            }
            const { data } = await res.json();
            if (!data?.url) throw new Error('ไม่ได้รับลิงก์หน้าชำระเงิน');

            if (checkoutTab) checkoutTab.location.href = data.url;
            else window.location.href = data.url;
            setSelectedPlan(null);
        } catch (err: unknown) {
            checkoutTab?.close();
            console.error('Checkout error:', err);
            toast.error(`เปิดหน้าชำระเงินไม่สำเร็จ: ${err instanceof Error ? err.message : String(err)}`);
        } finally {
            setProcessing(false);
        }
    };

    const currentPlanId = profile && profile.license !== 'free' ? profile.plan_name : undefined;
    const currentPlan = PLANS.find(p => p.id === currentPlanId);
    const largePlan = PLANS.find(p => p.id === 'large')!;
    const businessPlan = PLANS.find(p => p.id === 'business')!;
    // HorCare Pro beside Business; owners on a smaller plan also see theirs to renew
    const cards = currentPlan && currentPlan.id !== 'large' && currentPlan.id !== 'business' ? [currentPlan, largePlan, businessPlan] : [largePlan, businessPlan];
    const periodEnd = profile?.current_period_end
        ? new Date(profile.current_period_end).toLocaleDateString('th-TH', { year: 'numeric', month: 'short', day: 'numeric' })
        : null;

    return (
        <div className="pricing-page">
            <div className="pricing-inner">
                {onBack && (
                    <button type="button" className="btn btn-ghost btn-sm pp-back" onClick={onBack}>
                        <ChevronLeft size={16} /> ย้อนกลับ
                    </button>
                )}

                <header className="pp-head">
                    <h1 className="page-title">{currentPlan ? 'จัดการแพ็กเกจ' : 'แพ็กเกจ HorCare'}</h1>
                    <p className="page-subtitle">
                        {currentPlan
                            ? <>ตอนนี้ใช้ <strong>{currentPlan.name}</strong>{profile?.license === 'active' ? ' แบบตลอดชีพ' : periodEnd ? ` · ใช้ได้ถึง ${periodEnd}` : ''}</>
                            : 'จดมิเตอร์ ออกบิล ส่ง LINE และตรวจสลิป ครบในที่เดียว'}
                    </p>
                </header>

                <TrialStrip profile={profile} isGuest={isGuest} onNeedAuth={onTrialNeedAuth} />

                <div className="seg pp-cycle" role="group" aria-label="รอบการชำระ">
                    {(['monthly', 'yearly'] as BillingCycle[]).map(c => (
                        <button
                            key={c}
                            type="button"
                            id={`billing-toggle-${c}`}
                            className={`seg-item${cycle === c ? ' active' : ''}`}
                            onClick={() => setCycle(c)}
                            aria-pressed={cycle === c}
                        >
                            {cycleLabel(c)}
                            {c === 'yearly' && <span className="pp-cycle-save">ประหยัด {yearlySavings(largePlan)}%</span>}
                        </button>
                    ))}
                </div>

                <div className={`pp-cards pp-cards-${cards.length}`}>
                    {cards.map(p => (
                        <PlanCard
                            key={p.id}
                            plan={p}
                            cycle={cycle}
                            wide={cards.length === 1}
                            isCurrent={p.id === currentPlanId}
                            isUpgrade={!!currentPlan && p.id !== currentPlanId}
                            onSelect={handlePlanSelect}
                        />
                    ))}
                </div>

                <ul className="pp-trust">
                    <li><ShieldCheck size={16} aria-hidden /> ชำระเงินผ่าน Stripe ปลอดภัย</li>
                    <li><Zap size={16} aria-hidden /> เปิดใช้ทันทีหลังชำระ</li>
                    <li>
                        <MessageCircle size={16} aria-hidden />
                        <span>มีคำถาม? <a href={LINE_URL} target="_blank" rel="noopener noreferrer">คุยกับทีมงานทาง LINE</a></span>
                    </li>
                </ul>
            </div>

            {selectedPlan && (
                <ConfirmDialog
                    plan={selectedPlan}
                    cycle={cycle}
                    busy={processing}
                    onClose={() => setSelectedPlan(null)}
                    onConfirm={handleConfirmPayment}
                />
            )}
        </div>
    );
}
