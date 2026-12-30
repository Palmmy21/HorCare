/**
 * What a property is called for the people who WORK there: the branch name the owner sees in the branch picker
 * (`buildings/{id}.name`), so someone who works at several branches always knows which one a job or a meter round is for.
 * The name printed on bills (`bill_customization.dorm_name`) is for tenants: several branches often share it, and renaming a
 * branch does not change it, so it is only the fallback here.
 */
import { db } from './_firebase.js';

/** `fallback`: a name recorded earlier, used only when the property itself has none. */
export async function placeNameOf(ownerUid: string, buildingId: string, fallback?: string): Promise<string> {
    const base = `users/${ownerUid}/buildings/${buildingId}`;
    const name = ((await db.doc(base).get()).data() as { name?: string } | undefined)?.name?.trim();
    if (name) return name;
    const cfg = (await db.doc(`${base}/data/config`).get()).data() as { bill_customization?: { dorm_name?: string } } | undefined;
    return cfg?.bill_customization?.dorm_name?.trim() || fallback || 'อาคาร';
}
