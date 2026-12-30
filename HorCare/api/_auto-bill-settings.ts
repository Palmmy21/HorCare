/**
 * The owner's "send the bills by itself on day N" setting, one per branch: bill_auto_send/{ownerUid}~{buildingId}.
 * A collection of its own (not data/config): the rules' catch-all keeps every client out of it, so only the owner can
 * change it, through /api/auto-bills; and the daily cron finds the branches that use it with one query.
 */
import { db } from './_firebase.js';
import type { AutoBillRun, AutoBillSettings } from '../src/shared/autoBill.js';

export interface AutoBillDoc extends AutoBillSettings {
    owner_uid: string;
    building_id: string;
    updated_at: string;
    updated_by: string;
    last_run?: AutoBillRun | null;
    /** A run is going through this branch (api/_auto-send-bills.ts). */
    running_at?: string | null;
}

export const autoBillRef = (ownerUid: string, buildingId: string) => db.doc(`bill_auto_send/${ownerUid}~${buildingId}`);

/** Every branch that has it switched on. */
export async function enabledAutoBills(): Promise<AutoBillDoc[]> {
    return (await db.collection('bill_auto_send').where('enabled', '==', true).get()).docs.map(d => d.data() as AutoBillDoc);
}
