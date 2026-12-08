/**
 * The A4 invoice's wording in every bill language. Words the old bill already had come from billTranslations, so a
 * tenant sees the same terms in LINE, the portal and on paper; the rest are the A4 document's own.
 */
import type { BillLanguage } from '../../types';
import { TRANSLATIONS } from '../../utils/i18n/billTranslations';

export interface InvoiceText {
    title: string;
    billed_to: string;
    unit: string;
    service_month: string;   // {month}
    invoice_no: string;
    issued: string;
    due: string;
    item: string;
    qty: string;
    rate: string;
    amount: string;
    rent: string;
    elec: string;
    water: string;
    water_flat: string;
    water_excess: string;
    meter: string;           // {from} {to}
    prorate: string;         // {days} {of}
    unit_label: string;
    amount_words: string;
    items_total: string;     // {n}
    grand_total: string;
    note: string;
    payment: string;
    paid_on: string;         // {date}
    paid_amount: string;     // {amount}
    ref: string;
    stamp: string;
    channel: string;
    account_no: string;
    account_name: string;
    promptpay: string;
    scan_hint: string;
    issuer_role: string;
    footer: string;
    tenant_of: string;       // {unit} {no}
    locale: string;
    // ── the receipt (ใบเสร็จรับเงิน) ──
    receipt_title: string;
    receipt_no: string;
    received_from: string;
    received_on: string;
    for_invoice: string;
    received_total: string;
    method: string;
    method_cash: string;
    method_transfer: string;
    method_qr: string;
    method_other: string;
    received_in: string;     // {amount}
    fx_rate: string;         // {code} {rate}
    receiver_role: string;
    receipt_footer: string;
}

const OWN: Record<BillLanguage, Omit<InvoiceText, 'title' | 'item' | 'rate' | 'amount' | 'elec' | 'water' | 'water_flat' | 'water_excess' | 'due' | 'issued' | 'unit' | 'unit_label' | 'scan_hint'>> = {
    th: {
        billed_to: 'เรียกเก็บจาก', service_month: 'ค่าบริการประจำเดือน {month}', invoice_no: 'เลขที่', qty: 'จำนวน',
        rent: 'ค่าเช่า', meter: 'มิเตอร์ {from} → {to}', prorate: 'คิดตามจริง {days} จาก {of} วัน',
        amount_words: 'จำนวนเงิน (ตัวอักษร)', items_total: 'รวม {n} รายการ', grand_total: 'ยอดชำระทั้งสิ้น', note: 'หมายเหตุ',
        payment: 'การชำระเงิน', paid_on: 'ได้รับชำระแล้ว เมื่อ {date}', paid_amount: 'จำนวน {amount} บาท', ref: 'อ้างอิง',
        stamp: 'ชำระแล้ว', channel: 'ช่องทางชำระเงิน', account_no: 'เลขที่บัญชี', account_name: 'ชื่อบัญชี', promptpay: 'พร้อมเพย์',
        issuer_role: 'ผู้ออกเอกสาร', footer: 'เอกสารนี้ออกโดยระบบ HorCare · หากชำระแล้วโปรดเก็บหลักฐานการโอนไว้',
        tenant_of: 'ผู้เช่า{unit} {no}', locale: 'th-TH',
        receipt_title: 'ใบเสร็จรับเงิน', receipt_no: 'เลขที่ใบเสร็จ', received_from: 'ได้รับเงินจาก', received_on: 'วันที่รับเงิน', for_invoice: 'อ้างอิงใบแจ้งหนี้', received_total: 'ยอดรับชำระ', method: 'ชำระโดย', method_cash: 'เงินสด', method_transfer: 'โอนเงิน', method_qr: 'QR / Payment Gateway', method_other: 'อื่นๆ', received_in: 'รับเป็นเงิน {amount}', fx_rate: 'อัตราแลกเปลี่ยน 1 {code} = {rate} บาท', receiver_role: 'ผู้รับเงิน', receipt_footer: 'ใบเสร็จนี้ออกโดยระบบ HorCare · ขอบคุณที่ชำระตรงเวลา',
    },
    en: {
        billed_to: 'Bill to', service_month: 'Charges for {month}', invoice_no: 'Invoice no.', qty: 'Qty',
        rent: 'Rent', meter: 'Meter {from} → {to}', prorate: 'Prorated: {days} of {of} days',
        amount_words: 'Amount in words', items_total: '{n} item(s)', grand_total: 'Total due', note: 'Note',
        payment: 'Payment', paid_on: 'Paid on {date}', paid_amount: 'amount {amount} THB', ref: 'Ref.',
        stamp: 'PAID', channel: 'How to pay', account_no: 'Account no.', account_name: 'Account name', promptpay: 'PromptPay',
        issuer_role: 'Issued by', footer: 'Issued by HorCare · Please keep your transfer slip',
        tenant_of: 'Tenant of {unit} {no}', locale: 'en-GB',
        receipt_title: 'Receipt', receipt_no: 'Receipt no.', received_from: 'Received from', received_on: 'Date received', for_invoice: 'For invoice', received_total: 'Amount received', method: 'Paid by', method_cash: 'Cash', method_transfer: 'Bank transfer', method_qr: 'QR / payment gateway', method_other: 'Other', received_in: 'Received as {amount}', fx_rate: 'Exchange rate 1 {code} = {rate} THB', receiver_role: 'Received by', receipt_footer: 'Issued by HorCare · Thank you for your payment',
    },
    my: {
        billed_to: 'ငွေတောင်းခံသူ', service_month: '{month} အတွက် ကျသင့်ငွေ', invoice_no: 'အမှတ်', qty: 'အရေအတွက်',
        rent: 'အခန်းခ', meter: 'မီတာ {from} → {to}', prorate: '{of} ရက်အနက် {days} ရက်',
        amount_words: 'ငွေပမာဏ (စာဖြင့်)', items_total: 'စုစုပေါင်း {n} ခု', grand_total: 'ပေးရန်စုစုပေါင်း', note: 'မှတ်ချက်',
        payment: 'ငွေပေးချေမှု', paid_on: '{date} တွင် ပေးချေပြီး', paid_amount: '{amount} ဘတ်', ref: 'ကိုးကား',
        stamp: 'ပေးချေပြီး', channel: 'ငွေပေးချေရန်', account_no: 'အကောင့်နံပါတ်', account_name: 'အကောင့်အမည်', promptpay: 'PromptPay',
        issuer_role: 'ထုတ်ပေးသူ', footer: 'HorCare မှ ထုတ်ပေးသည် · ငွေလွှဲပြေစာကို သိမ်းထားပါ',
        tenant_of: '{unit} {no} အငှားသူ', locale: 'my-MM',
        receipt_title: 'ငွေလက်ခံဖြတ်ပိုင်း', receipt_no: 'ဖြတ်ပိုင်းအမှတ်', received_from: 'ငွေပေးသူ', received_on: 'ငွေလက်ခံသည့်ရက်', for_invoice: 'ငွေတောင်းခံလွှာ', received_total: 'လက်ခံရရှိငွေ', method: 'ပေးချေနည်း', method_cash: 'ငွေသား', method_transfer: 'ဘဏ်လွှဲ', method_qr: 'QR', method_other: 'အခြား', received_in: '{amount} ဖြင့် လက်ခံ', fx_rate: 'ငွေလဲနှုန်း 1 {code} = {rate} ဘတ်', receiver_role: 'ငွေလက်ခံသူ', receipt_footer: 'HorCare မှ ထုတ်ပေးသည် · ကျေးဇူးတင်ပါသည်',
    },
    zh: {
        billed_to: '付款人', service_month: '{month} 费用', invoice_no: '账单编号', qty: '数量',
        rent: '租金', meter: '读数 {from} → {to}', prorate: '按实际 {days}/{of} 天计算',
        amount_words: '金额（大写）', items_total: '共 {n} 项', grand_total: '应付总额', note: '备注',
        payment: '付款', paid_on: '已于 {date} 付款', paid_amount: '金额 {amount} 泰铢', ref: '参考号',
        stamp: '已付款', channel: '付款方式', account_no: '账号', account_name: '户名', promptpay: 'PromptPay',
        issuer_role: '开单人', footer: '本单据由 HorCare 系统开具 · 请保留转账凭证',
        tenant_of: '{unit} {no} 租户', locale: 'zh-CN',
        receipt_title: '收据', receipt_no: '收据编号', received_from: '付款人', received_on: '收款日期', for_invoice: '对应账单', received_total: '实收金额', method: '付款方式', method_cash: '现金', method_transfer: '银行转账', method_qr: '二维码 / 支付网关', method_other: '其他', received_in: '以 {amount} 支付', fx_rate: '汇率 1 {code} = {rate} 泰铢', receiver_role: '收款人', receipt_footer: '本收据由 HorCare 系统开具 · 感谢您的付款',
    },
    lo: {
        billed_to: 'ເກັບເງິນຈາກ', service_month: 'ຄ່າບໍລິການປະຈຳເດືອນ {month}', invoice_no: 'ເລກທີ', qty: 'ຈຳນວນ',
        rent: 'ຄ່າເຊົ່າ', meter: 'ມິເຕີ {from} → {to}', prorate: 'ຄິດຕາມຈິງ {days} ຈາກ {of} ວັນ',
        amount_words: 'ຈຳນວນເງິນ (ຕົວໜັງສື)', items_total: 'ລວມ {n} ລາຍການ', grand_total: 'ຍອດຊຳລະທັງໝົດ', note: 'ໝາຍເຫດ',
        payment: 'ການຊຳລະເງິນ', paid_on: 'ໄດ້ຮັບຊຳລະແລ້ວ ວັນທີ {date}', paid_amount: 'ຈຳນວນ {amount} ບາດ', ref: 'ອ້າງອີງ',
        stamp: 'ຊຳລະແລ້ວ', channel: 'ຊ່ອງທາງຊຳລະເງິນ', account_no: 'ເລກບັນຊີ', account_name: 'ຊື່ບັນຊີ', promptpay: 'PromptPay',
        issuer_role: 'ຜູ້ອອກເອກະສານ', footer: 'ເອກະສານນີ້ອອກໂດຍລະບົບ HorCare · ກະລຸນາເກັບຫຼັກຖານການໂອນໄວ້',
        tenant_of: 'ຜູ້ເຊົ່າ{unit} {no}', locale: 'lo-LA',
        receipt_title: 'ໃບຮັບເງິນ', receipt_no: 'ເລກທີໃບຮັບເງິນ', received_from: 'ໄດ້ຮັບເງິນຈາກ', received_on: 'ວັນທີຮັບເງິນ', for_invoice: 'ອ້າງອີງໃບແຈ້ງໜີ້', received_total: 'ຍອດຮັບຊຳລະ', method: 'ຊຳລະໂດຍ', method_cash: 'ເງິນສົດ', method_transfer: 'ໂອນເງິນ', method_qr: 'QR', method_other: 'ອື່ນໆ', received_in: 'ຮັບເປັນເງິນ {amount}', fx_rate: 'ອັດຕາແລກປ່ຽນ 1 {code} = {rate} ບາດ', receiver_role: 'ຜູ້ຮັບເງິນ', receipt_footer: 'ອອກໂດຍລະບົບ HorCare · ຂອບໃຈທີ່ຊຳລະ',
    },
    vi: {
        billed_to: 'Người thanh toán', service_month: 'Phí tháng {month}', invoice_no: 'Số hóa đơn', qty: 'Số lượng',
        rent: 'Tiền thuê', meter: 'Chỉ số {from} → {to}', prorate: 'Tính theo thực tế {days}/{of} ngày',
        amount_words: 'Số tiền bằng chữ', items_total: '{n} khoản', grand_total: 'Tổng phải trả', note: 'Ghi chú',
        payment: 'Thanh toán', paid_on: 'Đã thanh toán ngày {date}', paid_amount: 'số tiền {amount} THB', ref: 'Mã tham chiếu',
        stamp: 'ĐÃ THANH TOÁN', channel: 'Cách thanh toán', account_no: 'Số tài khoản', account_name: 'Tên tài khoản', promptpay: 'PromptPay',
        issuer_role: 'Người lập', footer: 'Phát hành bởi HorCare · Vui lòng giữ biên lai chuyển khoản',
        tenant_of: 'Người thuê {unit} {no}', locale: 'vi-VN',
        receipt_title: 'Biên lai', receipt_no: 'Số biên lai', received_from: 'Nhận từ', received_on: 'Ngày nhận', for_invoice: 'Theo hóa đơn', received_total: 'Số tiền đã nhận', method: 'Hình thức', method_cash: 'Tiền mặt', method_transfer: 'Chuyển khoản', method_qr: 'QR / cổng thanh toán', method_other: 'Khác', received_in: 'Nhận bằng {amount}', fx_rate: 'Tỷ giá 1 {code} = {rate} THB', receiver_role: 'Người nhận tiền', receipt_footer: 'Phát hành bởi HorCare · Cảm ơn bạn đã thanh toán',
    },
};

export function invoiceText(lang: BillLanguage): InvoiceText {
    const l = OWN[lang] ? lang : 'th';
    const t = TRANSLATIONS[l];
    return {
        ...OWN[l],
        title: t.invoice_title,
        unit: t.room,
        issued: t.bill_date,
        due: t.due_date,
        item: t.item,
        rate: t.rate_per_unit,
        amount: t.amount_thb,
        elec: t.electricity,
        water: t.water,
        water_flat: t.water_flat,
        water_excess: t.water_excess,
        unit_label: t.unit_label,
        scan_hint: t.scan_promptpay,
    };
}

/** Fill {placeholders}. */
export const fill = (s: string, v: Record<string, string | number>) => s.replace(/\{(\w+)\}/g, (_, k) => String(v[k] ?? ''));
