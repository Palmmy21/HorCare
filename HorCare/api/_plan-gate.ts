/**
 * Plan checks on the server. The app hides what a plan does not include, but anything that costs HorCare money per
 * use (a LINE push through a HorCare OA, an AI call) must also be refused here, where a direct API call cannot skip it.
 *
 * The plan belongs to the owner: a team member acting on the owner's property is checked against the owner's plan.
 * A running trial counts as Pro (effectiveLicense).
 */
import type { VercelResponse } from '@vercel/node';
import { db } from './_firebase.js';
import { effectiveLicense } from '../src/shared/trial.js';
import { isBusinessPlan, isPaidPlan, isPlusOrAbove, isProOrAbove } from '../src/shared/plans.js';

export const PLAN_REQUIRED = 'plan_required';
export const LINE_PLAN_MESSAGE = 'การส่งข้อความทาง LINE ใช้ได้ในแพ็กเกจที่ชำระเงิน (HorCare Pro ขึ้นไป) หรือช่วงทดลองใช้';

/** The owner's plan as it counts right now ('free' when the profile is missing). */
export async function ownerLicense(ownerUid: string): Promise<string> {
    const snap = await db.doc(`users/${ownerUid}`).get();
    return effectiveLicense(snap.data() as Parameters<typeof effectiveLicense>[0]);
}

/** May this owner's property send LINE pushes (bills, reminders, announcements, chat, team alerts)? Any paid plan. */
export async function ownerCanSendLine(ownerUid: string): Promise<boolean> {
    return isPaidPlan(await ownerLicense(ownerUid));
}

/** May this owner's property use the AI helpers billed per call (meter / parcel / import reading)? Plus and above. */
export async function ownerCanUseAi(ownerUid: string): Promise<boolean> {
    return isPlusOrAbove(await ownerLicense(ownerUid));
}

/** For a batch over many owners (the reminder cron): each owner's plan read once. */
export function lineGate(): (ownerUid: string) => Promise<boolean> {
    const cache = new Map<string, Promise<boolean>>();
    return (ownerUid) => {
        let p = cache.get(ownerUid);
        if (!p) { p = ownerCanSendLine(ownerUid).catch(() => false); cache.set(ownerUid, p); }
        return p;
    };
}

/** Answers 402 plan_required and returns false when the owner's plan cannot send LINE; true otherwise. */
export async function requireLinePlan(res: VercelResponse, ownerUid: string): Promise<boolean> {
    if (await ownerCanSendLine(ownerUid)) return true;
    res.status(402).json({ error: PLAN_REQUIRED, message: LINE_PLAN_MESSAGE });
    return false;
}

/** What a feature needs: any paid plan (or a trial), Plus and above, HorCare Pro and above, or Business. */
export type PlanLevel = 'paid' | 'plus' | 'pro' | 'business';

const LEVEL_CHECK: Record<PlanLevel, (license: string) => boolean> = {
    paid: isPaidPlan, plus: isPlusOrAbove, pro: isProOrAbove, business: isBusinessPlan,
};
export const PLAN_LEVEL_MESSAGE: Record<PlanLevel, string> = {
    paid: 'ฟีเจอร์นี้ใช้ได้ในแพ็กเกจที่ชำระเงิน (HorCare Pro ขึ้นไป) หรือช่วงทดลองใช้',
    plus: 'ฟีเจอร์นี้ใช้ได้ในแพ็กเกจ HorCare Pro ขึ้นไป หรือช่วงทดลองใช้',
    pro: 'ฟีเจอร์นี้ใช้ได้ในแพ็กเกจ HorCare Pro ขึ้นไป หรือช่วงทดลองใช้',
    business: 'ฟีเจอร์นี้ใช้ได้ในแพ็กเกจ Business',
};

/** Does the owner's plan (a running trial counts as Pro) reach this level? */
export async function ownerHasPlan(ownerUid: string, level: PlanLevel): Promise<boolean> {
    return LEVEL_CHECK[level](await ownerLicense(ownerUid));
}

/** Answers 402 plan_required (with what is needed) and returns false when the owner's plan is below `level`. */
export async function requirePlan(res: VercelResponse, ownerUid: string, level: PlanLevel): Promise<boolean> {
    if (await ownerHasPlan(ownerUid, level)) return true;
    res.status(402).json({ error: PLAN_REQUIRED, plan: level, message: PLAN_LEVEL_MESSAGE[level] });
    return false;
}
