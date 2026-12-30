/**
 * ช่าง / แม่บ้าน is one label on one person, but a person can have two records at a property:
 *
 *   staff/{id}         who gets jobs on LINE            (ระบบจัดการ → ทีมช่าง/แม่บ้าน)
 *   housekeepers/{id}  the account they sign in with    (phone + passcode, or made for LINE sign-in)
 *
 * matched by phone, or by `staff_id` on an account made for LINE sign-in. Whichever one an admin changes, both follow.
 * The label never decides whether someone may sign in, so changing it neither ends a session nor opens one.
 */
import { db } from './_firebase.js';
import { phoneKey } from '../src/shared/staffPortal.js';
import type { StaffRole, WorkStaff } from '../src/shared/workOrders.js';

export interface AccountRecord { phone?: unknown; via_line?: unknown; staff_id?: unknown }

/** The digits people are matched by; '' when there is no usable phone (then two records are never "the same phone"). */
export const personKey = (phone: unknown): string => {
    const key = phoneKey(String(phone ?? ''));
    return key.length === 9 ? key : '';
};

/** Is this sign-in account the staff member's? Same phone, or — for someone with no phone on file — the one made for them. */
export function isAccountOf(account: AccountRecord, staff: Pick<WorkStaff, 'id' | 'phone'>): boolean {
    const key = personKey(staff.phone);
    if (key) return personKey(account.phone) === key;
    return account.via_line === true && account.staff_id === staff.id;
}

/** Give one person this label at this property, on every record they have there. `phone` / `staffId`: whichever are known. */
export async function setTeamLabel(ownerUid: string, buildingId: string, person: { phone?: unknown; staffId?: string }, role: StaffRole): Promise<void> {
    const base = `users/${ownerUid}/buildings/${buildingId}`;
    const key = personKey(person.phone);
    const [staff, accounts] = await Promise.all([db.collection(`${base}/staff`).get(), db.collection(`${base}/housekeepers`).get()]);
    const writes: Promise<unknown>[] = [];
    for (const d of staff.docs) {
        const s = d.data() as WorkStaff;
        if ((d.id === person.staffId || (key && personKey(s.phone) === key)) && s.role !== role) writes.push(d.ref.update({ role }));
    }
    for (const d of accounts.docs) {
        const a = d.data() as AccountRecord & { role?: unknown };
        const mine = (key && personKey(a.phone) === key) || (person.staffId && a.via_line === true && a.staff_id === person.staffId);
        if (mine && a.role !== role) writes.push(d.ref.update({ role }));
    }
    await Promise.all(writes);
}
