import { useMemo, useState } from 'react';
import { ArrowLeftRight, ArrowRight, BookOpen, BookOpenCheck, CreditCard, Globe2, Loader2, RefreshCw, Save, Send } from 'lucide-react';
import { toast } from 'react-hot-toast';
import type { DormConfig, MonthlyBill } from '../../types';
import {
  CURRENCIES, DEFAULT_ACCEPTED, currencyInfo, formatCode, formatMoney, formatRate, fromThb, fxNote, toThb,
} from '../../shared/currency';
import { useFxRates } from '../../hooks/useFxRates';
import { openView } from '../../utils/openView';
import { formatCurrency, formatMonthThai } from '../../utils/calculations';
import './CurrencyPage.css';

const when = (iso?: string) => {
  if (!iso) return '-';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '-' : d.toLocaleString('th-TH', { day: 'numeric', month: 'short', year: '2-digit', hour: '2-digit', minute: '2-digit' });
};

/**
 * เรียกเก็บและรับเงิน → สกุลเงินและอัตราแลกเปลี่ยน: today's rates against the baht, a converter, which currencies the
 * payment dialog offers, and every payment taken in another currency — with links to where that money goes next
 * (การชำระเงิน, สมุดบัญชี, ภาพรวมการเงิน).
 */
export default function CurrencyPage({ config, bills, onSaveConfig, canEdit = true, unitName = 'ห้อง' }: {
  config: DormConfig;
  bills: MonthlyBill[];
  onSaveConfig: (c: DormConfig) => Promise<void> | void;
  canEdit?: boolean;
  unitName?: string;
}) {
  const fx = useFxRates(true);
  const savedAccepted = config.currency_settings?.accepted ?? DEFAULT_ACCEPTED;
  const [accepted, setAccepted] = useState<string[]>(savedAccepted);
  const [saving, setSaving] = useState(false);
  const [amount, setAmount] = useState('100');
  const [code, setCode] = useState('USD');
  const [toBaht, setToBaht] = useState(true);
  const dirty = [...accepted].sort().join() !== [...savedAccepted].sort().join();

  const rate = fx.snap?.rates[code];
  const n = Number(amount.replace(/,/g, '')) || 0;
  const result = rate ? (toBaht ? formatMoney(toThb(n, rate), 'THB') : formatMoney(fromThb(n, code, rate), code)) : '-';

  const foreignPaid = useMemo(() => bills
    .filter(b => b.payment_status === 'paid' && b.paid_currency && b.paid_currency !== 'THB' && b.paid_foreign_amount)
    .sort((a, b) => (b.paid_at || '').localeCompare(a.paid_at || '')), [bills]);
  const byCurrency = useMemo(() => {
    const m = new Map<string, { foreign: number; thb: number; count: number }>();
    for (const b of foreignPaid) {
      const k = b.paid_currency!;
      const cur = m.get(k) ?? { foreign: 0, thb: 0, count: 0 };
      cur.foreign += b.paid_foreign_amount ?? 0;
      cur.thb += b.paid_amount ?? 0;
      cur.count += 1;
      m.set(k, cur);
    }
    return [...m.entries()].sort((a, b) => b[1].thb - a[1].thb);
  }, [foreignPaid]);

  const toggle = (c: string) => setAccepted(a => (a.includes(c) ? a.filter(x => x !== c) : [...a, c]));
  const save = async () => {
    setSaving(true);
    try {
      await onSaveConfig({ ...config, currency_settings: { ...(config.currency_settings ?? {}), accepted } });
      toast.success('บันทึกสกุลเงินที่รับแล้ว');
    } catch {
      toast.error('บันทึกไม่สำเร็จ ลองใหม่อีกครั้ง');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fx-page">
      <div className="page-header fx-head">
        <div>
          <h1 className="page-title fx-title"><Globe2 size={22} aria-hidden /> สกุลเงินและอัตราแลกเปลี่ยน</h1>
          <p className="page-subtitle">รับเงินจากผู้เช่าต่างชาติเป็นดอลลาร์ ยูโร หยวน จ๊าด กีบ ฯลฯ ระบบแปลงเป็นบาทด้วยอัตราล่าสุด บัญชีและรายงานยังเป็นบาททั้งหมด</p>
        </div>
      </div>

      {/* where this connects */}
      <nav className="fx-links" aria-label="ระบบที่เกี่ยวข้อง">
        <button type="button" className="fx-link" onClick={() => openView('payments')}>
          <CreditCard size={18} aria-hidden /><span><b>การชำระเงิน</b><small>กด "รับชำระ" แล้วเลือกสกุลเงินที่ผู้เช่าจ่าย</small></span><ArrowRight size={15} aria-hidden />
        </button>
        <button type="button" className="fx-link" onClick={() => openView('ledger')}>
          <BookOpen size={18} aria-hidden /><span><b>สมุดบัญชี</b><small>ลงบัญชีเป็นบาท พร้อมหมายเหตุสกุลเงินและอัตรา</small></span><ArrowRight size={15} aria-hidden />
        </button>
        <button type="button" className="fx-link" onClick={() => openView('accounting')}>
          <BookOpenCheck size={18} aria-hidden /><span><b>ภาพรวมการเงิน</b><small>รายรับรวม (เป็นบาท) ทุกช่องทาง</small></span><ArrowRight size={15} aria-hidden />
        </button>
        <button type="button" className="fx-link" onClick={() => openView('summary')}>
          <Send size={18} aria-hidden /><span><b>ออกบิล &amp; ส่งบิล</b><small>บิลและใบเสร็จรับเงินของแต่ละห้อง</small></span><ArrowRight size={15} aria-hidden />
        </button>
      </nav>

      <div className="fx-grid">
        <section className="card fx-card">
          <div className="fx-card-head">
            <h2 className="fx-h2">อัตราแลกเปลี่ยนวันนี้</h2>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => void fx.refresh()} disabled={fx.loading}>
              {fx.loading ? <Loader2 size={15} className="spin" aria-hidden /> : <RefreshCw size={15} aria-hidden />} อัปเดต
            </button>
          </div>
          <p className="fx-source">
            {fx.snap ? <>ที่มา {fx.snap.source} · อัตรา ณ {when(fx.snap.updated_at)} · ดึงเมื่อ {when(fx.snap.fetched_at)}</>
              : fx.error ? 'ดึงอัตราออนไลน์ไม่ได้ในขณะนี้ ตอนรับเงินยังกรอกอัตราเองได้' : 'กำลังดึงอัตราล่าสุด…'}
          </p>
          <p className="be-hint" style={{ marginTop: 0 }}>เป็นอัตรากลางของตลาด (แหล่งข้อมูลฟรีอัปเดตวันละครั้ง) ไม่ใช่อัตรารับซื้อของธนาคาร ตอนรับเงินแก้เป็นอัตราที่ได้จริงได้</p>

          <div className="fx-table-wrap">
            <table className="fx-table">
              <thead>
                <tr><th>สกุลเงิน</th><th className="r">1 หน่วย = บาท</th><th className="r">1,000 บาท =</th><th className="c">รับ</th></tr>
              </thead>
              <tbody>
                {CURRENCIES.filter(c => c.code !== 'THB').map(c => {
                  const r = fx.snap?.rates[c.code];
                  return (
                    <tr key={c.code}>
                      <td><span className="fx-flag" aria-hidden>{c.flag}</span> <b>{c.code}</b> <span className="fx-name">{c.name}</span></td>
                      <td className="r mono">{r ? formatRate(r) : '-'}</td>
                      <td className="r mono">{r ? formatMoney(fromThb(1000, c.code, r), c.code) : '-'}</td>
                      <td className="c">
                        <input type="checkbox" checked={accepted.includes(c.code)} disabled={!canEdit} onChange={() => toggle(c.code)}
                          aria-label={`รับเงินสกุล ${c.name}`} />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {canEdit && (
            <div className="fx-save">
              <span className="be-hint" style={{ margin: 0 }}>ติ๊ก "รับ" = แสดงเป็นปุ่มลัดตอนบันทึกรับชำระ (สกุลอื่นยังเลือกได้จาก "อื่นๆ")</span>
              <button type="button" className="btn btn-primary btn-sm" disabled={!dirty || saving} onClick={() => void save()}>
                {saving ? <Loader2 size={15} className="spin" aria-hidden /> : <Save size={15} aria-hidden />} บันทึก
              </button>
            </div>
          )}
        </section>

        <div className="fx-side">
          <section className="card fx-card">
            <h2 className="fx-h2">แปลงสกุลเงิน</h2>
            <div className="fx-conv">
              <input className="form-input mono fx-conv-amount" inputMode="decimal" value={amount} aria-label="จำนวนเงิน"
                onChange={e => setAmount(e.target.value.replace(/[^\d.,]/g, ''))} />
              <span className="fx-conv-unit">{toBaht ? '' : 'บาท'}</span>
              {toBaht && (
                <select className="form-input fx-conv-code" value={code} onChange={e => setCode(e.target.value)} aria-label="สกุลเงิน">
                  {CURRENCIES.filter(c => c.code !== 'THB').map(c => <option key={c.code} value={c.code}>{c.flag} {c.code}</option>)}
                </select>
              )}
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => setToBaht(v => !v)} aria-label="สลับทิศทาง" title="สลับทิศทาง">
                <ArrowLeftRight size={16} />
              </button>
              {!toBaht && (
                <select className="form-input fx-conv-code" value={code} onChange={e => setCode(e.target.value)} aria-label="สกุลเงินปลายทาง">
                  {CURRENCIES.filter(c => c.code !== 'THB').map(c => <option key={c.code} value={c.code}>{c.flag} {c.code}</option>)}
                </select>
              )}
            </div>
            <div className="fx-conv-result">= <b>{result}</b></div>
            {rate && <div className="be-hint">1 {code} = {formatRate(rate)} บาท · {currencyInfo(code).name}</div>}
          </section>

          <section className="card fx-card">
            <h2 className="fx-h2">รับเงินต่างสกุลแล้ว</h2>
            {byCurrency.length === 0 ? (
              <p className="be-hint">ยังไม่มีการรับเงินสกุลอื่น เมื่อบันทึกรับชำระเป็นดอลลาร์ ฯลฯ จะแสดงที่นี่</p>
            ) : (
              <ul className="fx-totals">
                {byCurrency.map(([c, v]) => (
                  <li key={c}>
                    <span><span aria-hidden>{currencyInfo(c).flag}</span> {formatCode(v.foreign, c)} <small>({v.count} รายการ)</small></span>
                    <b className="mono">{formatCurrency(v.thb)}</b>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      </div>

      {foreignPaid.length > 0 && (
        <section className="card fx-card" style={{ marginTop: 'var(--space-5)' }}>
          <div className="fx-card-head">
            <h2 className="fx-h2">รายการรับเงินต่างสกุล</h2>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => openView('payments')}>ไปหน้าการชำระเงิน <ArrowRight size={14} /></button>
          </div>
          <div className="fx-table-wrap">
            <table className="fx-table">
              <thead><tr><th>{unitName}</th><th>รอบบิล</th><th>วันที่รับ</th><th className="r">รับเป็น</th><th className="r">อัตรา</th><th className="r">มูลค่า (บาท)</th></tr></thead>
              <tbody>
                {foreignPaid.slice(0, 100).map(b => (
                  <tr key={b.id} title={fxNote(b)}>
                    <td><b>{b.room_number}</b></td>
                    <td>{formatMonthThai(b.month)}</td>
                    <td>{when(b.paid_at)}</td>
                    <td className="r mono">{formatCode(b.paid_foreign_amount ?? 0, b.paid_currency!)}</td>
                    <td className="r mono">{formatRate(b.fx_rate ?? 0)}{b.fx_source === 'manual' ? ' (กรอกเอง)' : ''}</td>
                    <td className="r mono">{formatCurrency(b.paid_amount ?? 0)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  );
}
