import { admin } from './_firebase.js';

// What a bill records about going out on LINE (read by src/shared/billSendStatus.ts for the billing screen).
const del = () => admin.firestore.FieldValue.delete();
/** What a bill carries once it went out on LINE: when, and for which amount (a later edit shows as "ยอดเปลี่ยนหลังส่ง"). */
export const sentPatch = (total: unknown) => ({
    is_notified: true,
    line_sent_at: new Date().toISOString(),
    line_sent_total: Number(total) || 0,
    line_send_status: 'sent',
    line_send_error: del(),
    line_send_attempted_at: del(),
    line_send_lock_at: del(),
});
export const missPatch = (status: 'failed' | 'not_linked', error?: string) => ({
    line_send_status: status,
    line_send_attempted_at: new Date().toISOString(),
    line_send_lock_at: del(),
    ...(error ? { line_send_error: error.slice(0, 160) } : { line_send_error: del() }),
});
