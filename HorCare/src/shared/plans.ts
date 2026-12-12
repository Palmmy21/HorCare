// Plan keys and what each one unlocks. One place for the app and the API, so adding a plan cannot miss a check.
// Internal keys stay small / medium / large (no Firestore migration); display names Start / Plus / HorCare Pro / Business.

export const PLAN_KEYS = ['small', 'medium', 'large', 'business'] as const;
export type PlanKey = (typeof PLAN_KEYS)[number];

const LICENSE_RE = /^(monthly|yearly)_(small|medium|large|business)$/;

/** 'monthly_large' → { cycle: 'monthly', plan: 'large' }; null for 'free', 'active' or anything unknown. */
export function parsePlan(license: string | null | undefined): { cycle: 'monthly' | 'yearly'; plan: PlanKey } | null {
    const m = (license ?? '').match(LICENSE_RE);
    return m ? { cycle: m[1] as 'monthly' | 'yearly', plan: m[2] as PlanKey } : null;
}

/** Any paid plan, or the lifetime licence. */
export function isPaidPlan(license: string | null | undefined): boolean {
    return license === 'active' || parsePlan(license) !== null;
}

/** Plus and above: AI meter reading, parcel label reading. */
export function isPlusOrAbove(license: string | null | undefined): boolean {
    if (license === 'active') return true;
    const p = parsePlan(license)?.plan;
    return p === 'medium' || p === 'large' || p === 'business';
}

/** HorCare Pro and above: น้องแคร์ AI and the rest of the top tier. */
export function isProOrAbove(license: string | null | undefined): boolean {
    if (license === 'active') return true;
    const p = parsePlan(license)?.plan;
    return p === 'large' || p === 'business';
}

/** Business (or the lifetime licence): what only the multi-branch plan has (cross-branch figures, unlimited branches). */
export function isBusinessPlan(license: string | null | undefined): boolean {
    return license === 'active' || parsePlan(license)?.plan === 'business';
}

/** Rooms per property on the free plan. Kept generous: the free plan is meant to run a whole small property. */
export const FREE_MAX_ROOMS = 250;
/** Rooms per property for each plan (Start and Plus are closed to new customers; their owners keep these). */
export const PLAN_MAX_ROOMS: Record<PlanKey, number> = { small: 50, medium: 150, large: Infinity, business: Infinity };
/** Properties (branches) per account for each plan. HorCare Pro is for one owner's few properties; more is Business. */
export const PLAN_MAX_BUILDINGS: Record<PlanKey, number> = { small: 1, medium: 5, large: 3, business: Infinity };

/** Most rooms one property may have on this plan. Checked by the app and by the API that creates rooms. */
export function maxRoomsFor(license: string | null | undefined): number {
    if (license === 'active') return Infinity;
    const p = parsePlan(license)?.plan;
    return p ? PLAN_MAX_ROOMS[p] : FREE_MAX_ROOMS;
}

/** Most properties this account may have on this plan. Checked by the app and by the API that creates properties. */
export function maxBuildingsFor(license: string | null | undefined): number {
    if (license === 'active') return Infinity;
    const p = parsePlan(license)?.plan;
    return p ? PLAN_MAX_BUILDINGS[p] : 1;
}

/** One-time checkout amounts in baht, by license key (Stripe price_data; PromptPay cannot do subscriptions). */
export const CHECKOUT_AMOUNTS: Record<string, number> = {
    monthly_small: 149, yearly_small: 950,
    monthly_medium: 259, yearly_medium: 1590,
    monthly_large: 399, yearly_large: 2990,
    monthly_business: 679, yearly_business: 5000,
};

/**
 * The plans on sale to new customers right now. Start and Plus are closed: owners already on one may still renew it
 * (canBuyPlan), nobody new can buy it.
 */
export const OPEN_PLANS: readonly PlanKey[] = ['large', 'business'];

export const PLAN_DISPLAY_NAMES: Record<PlanKey, string> = { small: 'Start', medium: 'Plus', large: 'HorCare Pro', business: 'Business' };

/** May this account check out `plan`? An open plan, or a renewal of the closed plan it is on already. */
export function canBuyPlan(plan: string, currentPlan: string | null | undefined): boolean {
    return (OPEN_PLANS as readonly string[]).includes(plan) || (!!currentPlan && plan === currentPlan);
}

/** The cheapest plan on sale: what "เริ่มต้น ฿…" says everywhere, so a price change cannot leave an old figure behind. */
export const STARTING_PLAN: { plan: PlanKey; name: string; monthly: number; yearly: number } = (() => {
    const plan = [...OPEN_PLANS].sort((a, b) => CHECKOUT_AMOUNTS[`monthly_${a}`] - CHECKOUT_AMOUNTS[`monthly_${b}`])[0];
    return { plan, name: PLAN_DISPLAY_NAMES[plan], monthly: CHECKOUT_AMOUNTS[`monthly_${plan}`], yearly: CHECKOUT_AMOUNTS[`yearly_${plan}`] };
})();

export const baht = (n: number): string => `฿${n.toLocaleString('en-US')}`;
