import { describe, expect, it } from 'vitest';
import { billSendState, billingWayOf, needsSending, summarizeSendStates, type BillSendFacts } from './billSendStatus';

const onLine = { line_user_id: 'U1' };
const offLine = {};
const saved = (over: Partial<BillSendFacts> = {}): BillSendFacts => ({ is_saved: true, total_bill: 3116, ...over });

describe('billSendState', () => {
    it('no bill: waiting, or empty when the room is vacant', () => {
        expect(billSendState(undefined, onLine)).toBe('no_bill');
        expect(billSendState(saved({ is_saved: false }), onLine)).toBe('no_bill');
        expect(billSendState(undefined, offLine, { vacant: true })).toBe('vacant');
    });
    it('sent, and older bills with only the flag count as sent', () => {
        expect(billSendState(saved({ is_notified: true, line_sent_at: '2026-12-01T01:00:00Z', line_sent_total: 3116 }), onLine)).toBe('sent');
        expect(billSendState(saved({ is_notified: true }), onLine)).toBe('sent');
    });
    it('the amount changed after sending: the tenant has the old one', () => {
        expect(billSendState(saved({ is_notified: true, line_sent_at: '2026-12-01T01:00:00Z', line_sent_total: 3000 }), onLine)).toBe('changed');
        // meters recorded again cleared is_notified; same total = still sent, other total = changed
        expect(billSendState(saved({ is_notified: false, line_sent_at: '2026-12-01T01:00:00Z', line_sent_total: 3116 }), onLine)).toBe('sent');
        expect(billSendState(saved({ is_notified: false, line_sent_at: '2026-12-01T01:00:00Z', line_sent_total: 2900 }), onLine)).toBe('changed');
    });
    it('not on LINE, failed, never sent', () => {
        expect(billSendState(saved(), offLine)).toBe('not_linked');
        expect(billSendState(saved({ line_send_status: 'failed', line_send_attempted_at: '2026-12-01T01:00:00Z' }), onLine)).toBe('failed');
        expect(billSendState(saved(), onLine)).toBe('not_sent');
    });
});

describe('needsSending', () => {
    it('picks only bills not sent as they are now', () => {
        expect(needsSending(saved())).toBe(true);
        expect(needsSending(saved({ is_notified: true }))).toBe(false);
        expect(needsSending(saved({ is_notified: true, line_sent_at: 'x', line_sent_total: 1 }))).toBe(true);
        expect(needsSending(saved({ is_saved: false }))).toBe(false);
    });
});

describe('summarizeSendStates', () => {
    it('counts what is due and what is still missing', () => {
        const s = summarizeSendStates([
            { state: 'sent', onLine: true }, { state: 'not_sent', onLine: true }, { state: 'failed', onLine: true },
            { state: 'not_linked', onLine: false }, { state: 'no_bill', onLine: true }, { state: 'vacant', onLine: false },
        ]);
        expect(s.due).toBe(5);
        expect(s.missing).toBe(4);
        expect(s.sendableNow).toBe(2);
    });
});

describe('billingWayOf', () => {
    it('flat with no excess needs no reading; by the unit or with excess does; no meters = rent bill', () => {
        expect(billingWayOf(true, { type: 'normal' }, { type: 'normal' })).toBe('meter');
        expect(billingWayOf(true, { type: 'flat_rate_tier' }, { type: 'flat_rate_tier', excess_unit_rate: 0 })).toBe('flat');
        expect(billingWayOf(true, { type: 'flat_rate_tier' }, { type: 'flat_rate_tier', excess_unit_rate: 20 })).toBe('meter');
        expect(billingWayOf(false, { type: 'normal' }, { type: 'normal' })).toBe('no_meters');
    });
});
