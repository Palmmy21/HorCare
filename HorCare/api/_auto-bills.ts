/**
 * /api/auto-bills — ส่งบิลอัตโนมัติ, the setting of one branch (owner only).
 *
 *   get  { owner_uid, building_id }
 *   save { owner_uid, building_id, settings: { enabled, day, bill_month, late_rooms } }
 *
 * Both answer { settings, last_run, today }; settings is null while the owner has never set it (= off).
 * Switching it on, or moving the day, counts from tomorrow: saving never sends anything the same day.
 */
import type { VercelRequest, VercelResponse } from '@vercel/node';
import { authorize, buildingExists, ownerLicenseActive } from './_rbac.js';
import { requireLinePlan } from './_plan-gate.js';
import { writeAudit } from './_audit.js';
import { autoBillRef, type AutoBillDoc } from './_auto-bill-settings.js';
import { addDays, cleanAutoBill, type AutoBillSettings } from '../src/shared/autoBill.js';
import { todayTh } from '../src/shared/market.js';

export const config = { maxDuration: 15 };

const settingsOf = (d: AutoBillDoc | undefined): AutoBillSettings | null =>
    d ? { enabled: d.enabled, day: d.day, bill_month: d.bill_month, late_rooms: d.late_rooms, starts_on: d.starts_on } : null;

export default async function handler(req: VercelRequest, res: VercelResponse) {
    if (req.method !== 'POST') { res.status(405).json({ error: 'method_not_allowed' }); return; }
    const body = (req.body ?? {}) as { action?: unknown; owner_uid?: unknown; building_id?: unknown; settings?: unknown };
    const buildingId = typeof body.building_id === 'string' ? body.building_id : '';
    if (!buildingId || buildingId.includes('/')) { res.status(400).json({ error: 'invalid_input' }); return; }
    const ctx = await authorize(req, res, { ownerUid: body.owner_uid, buildingId, permission: 'property.update' });
    if (!ctx) return;
    if (!ctx.isOwner) { res.status(403).json({ error: 'owner_only' }); return; }
    if (!(await buildingExists(ctx.ownerUid, buildingId))) { res.status(404).json({ error: 'property_not_found' }); return; }

    const ref = autoBillRef(ctx.ownerUid, buildingId);
    const current = (await ref.get()).data() as AutoBillDoc | undefined;
    const today = todayTh();

    if (body.action === 'get') {
        res.status(200).json({ settings: settingsOf(current), last_run: current?.last_run ?? null, today });
        return;
    }
    if (body.action !== 'save') { res.status(400).json({ error: 'unknown_action' }); return; }

    const input = cleanAutoBill(body.settings);
    if (!input) { res.status(400).json({ error: 'invalid_input' }); return; }
    if (input.enabled) { // switching off always works, also after the plan ended
        if (!(await ownerLicenseActive(ctx.ownerUid))) { res.status(402).json({ error: 'license_expired' }); return; }
        if (!(await requireLinePlan(res, ctx.ownerUid))) return;
    }
    const same = current?.enabled && current.day === input.day && current.bill_month === input.bill_month;
    const settings: AutoBillSettings = { ...input, starts_on: same ? current.starts_on : addDays(today, 1) };
    await ref.set({
        ...settings, owner_uid: ctx.ownerUid, building_id: buildingId, updated_at: new Date().toISOString(), updated_by: ctx.uid,
    }, { merge: true });
    await writeAudit({
        ownerUid: ctx.ownerUid, propertyId: buildingId, userId: ctx.uid, userName: ctx.displayName, role: 'owner',
        action: 'UPDATE', resourceType: 'config', resourceId: 'bill_auto_send', resourceLabel: 'ส่งบิลอัตโนมัติ',
        before: settingsOf(current), after: settings, req,
    });
    res.status(200).json({ settings, last_run: current?.last_run ?? null, today });
}
