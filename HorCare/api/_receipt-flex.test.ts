import { describe, expect, it } from 'vitest';
import { buildReceiptFlex } from './_line.js';
import type { MonthlyBill } from '../src/types/index.js';

const bill = {
    id: 'b1', room_id: 'r1', room_number: '204', month: '2026-12', prev_elec: 100, curr_elec: 220, elec_units: 120, elec_bill: 960,
    prev_water: 10, curr_water: 22, water_units: 12, water_bill: 216, water_flat_amount: 0, water_excess_units: 0, water_excess_amount: 0,
    common_fee: 0, room_rent: 3500, total_bill: 4676, is_saved: true, is_locked: false, is_notified: false, created_at: '', updated_at: '',
    payment_status: 'paid', payment_method: 'cash', paid_amount: 4676,
} as MonthlyBill;
const text = (o: unknown) => JSON.stringify(o);

describe('LINE receipt card', () => {
    it('shows the receipt number, the amount, how it was paid and every line', () => {
        const s = text(buildReceiptFlex(bill, 'หอพักสุขใจ', new Date('2026-12-05T08:30:00Z')));
        expect(s).toContain('RCT-202612-204');
        expect(s).toContain('฿4,676.00');
        expect(s).toContain('เงินสด');
        expect(s).toContain('5 ธ.ค. 2569 · 15:30');
        expect(s).toContain('ค่าไฟฟ้า');
        expect(s).not.toContain('footer');
    });

    it('a foreign payment shows the currency and the rate', () => {
        const s = text(buildReceiptFlex({ ...bill, paid_currency: 'USD', paid_foreign_amount: 132.8, fx_rate: 35.2112676 }, 'x', new Date(), { lang: 'en' }));
        expect(s).toContain('Received as USD 132.80');
        expect(s).toContain('1 USD = 35.2113 THB');
        expect(text(buildReceiptFlex({ ...bill, paid_currency: 'LAK', paid_foreign_amount: 7570000, fx_rate: 0.000618 }, 'x', new Date()))).toContain('LAK 7,570,000');
    });

    it('has a "save receipt" button when there is a link to the A4 receipt', () => {
        const card = buildReceiptFlex(bill, 'x', new Date(), { receiptUrl: 'https://app/?p=abc&receipt=b1' }) as { contents: { footer: { contents: { action: { uri: string; label: string } }[] } } };
        const btn = card.contents.footer.contents[0].action;
        expect(btn.uri).toBe('https://app/?p=abc&receipt=b1');
        expect(btn.label).toBe('บันทึกใบเสร็จรับเงิน');
    });
});
