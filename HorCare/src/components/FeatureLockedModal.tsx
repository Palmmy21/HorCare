import { X, Lock, Sparkles, ArrowUpRight } from 'lucide-react';
import { STARTING_PLAN, baht } from '../shared/plans';
import { TRIAL_DAYS } from '../shared/trial';

interface Props {
  featureName: string;
  onClose: () => void;
  onUpgrade: () => void;
  canStartTrial?: boolean;
  onStartTrial?: () => void;
}

/**
 * Modal แสดงเมื่อผู้ใช้แผน Free พยายามเข้าถึงฟีเจอร์ขั้นสูง (ออกแบบตามระบบ The Calm Ledger)
 */
export default function FeatureLockedModal({ featureName, onClose, onUpgrade, canStartTrial, onStartTrial }: Props) {
  return (
    <div
      className="modal-overlay"
      onClick={onClose}
    >
      <div
        className="modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="feature-locked-title"
        onClick={e => e.stopPropagation()}
        style={{
          maxWidth: '420px',
          width: '100%',
          background: 'var(--color-white, #FFFFFF)',
          border: '1px solid var(--color-gray-200, #DCE5EF)',
          borderRadius: '12px',
          padding: '1.5rem',
          boxShadow: '0 24px 48px -12px rgba(16, 42, 67, 0.24)',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: '0.75rem', marginBottom: '1rem' }}>
          <div style={{
            width: 44, height: 44, borderRadius: '10px',
            background: 'var(--color-primary-ultra-light, rgba(10, 108, 194, 0.08))',
            border: '1px solid var(--color-gray-200, #DCE5EF)',
            display: 'flex', alignItems: 'center', justifyContent: 'center',
            flexShrink: 0,
          }}>
            <Lock size={20} color="var(--color-primary, #0A6CC2)" />
          </div>
          <button
            type="button"
            className="btn-icon"
            onClick={onClose}
            aria-label="ปิดหน้าต่าง"
          >
            <X size={18} />
          </button>
        </div>

        <h3 id="feature-locked-title" style={{ color: 'var(--color-gray-900, #102A43)', fontWeight: 600, fontSize: '1.125rem', margin: '0 0 0.375rem' }}>
          ปลดล็อกเมนู “{featureName}”
        </h3>
        <p style={{ color: 'var(--color-gray-600, #3E5872)', fontSize: '0.875rem', lineHeight: 1.6, margin: '0 0 1rem' }}>
          ฟีเจอร์นี้อยู่ในแพ็กเกจเสริมสำหรับจัดการหอพักเต็มรูปแบบ (ส่งบิลอัตโนมัติผ่าน LINE, ระบบแจ้งซ่อม/แม่บ้าน, พัสดุ และบัญชี)
        </p>

        <div style={{
          background: 'var(--color-gray-50, #F4F7FB)',
          border: '1px solid var(--color-gray-200, #DCE5EF)',
          borderRadius: '8px', padding: '0.75rem 0.875rem',
          marginBottom: '1.25rem',
          fontSize: '0.8125rem', color: 'var(--color-gray-700, #29435E)', lineHeight: 1.55,
        }}>
          แพ็กเกจเริ่มต้นเพียง <strong style={{ color: 'var(--color-gray-900, #102A43)', fontVariantNumeric: 'tabular-nums' }}>{baht(STARTING_PLAN.monthly)}/เดือน</strong> ({STARTING_PLAN.name}) หรือ <strong style={{ color: 'var(--color-gray-900, #102A43)', fontVariantNumeric: 'tabular-nums' }}>{baht(STARTING_PLAN.yearly)}/ปี</strong>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
          {canStartTrial && onStartTrial && (
            <button
              type="button"
              className="btn btn-primary"
              onClick={onStartTrial}
              style={{ width: '100%', justifyContent: 'center' }}
            >
              <Sparkles size={16} /> ทดลองใช้ Pro ฟรี {TRIAL_DAYS} วัน (ไม่ต้องผูกบัตร)
            </button>
          )}
          <div style={{ display: 'flex', gap: '0.625rem' }}>
            <button
              type="button"
              className="btn btn-outline"
              onClick={onClose}
              style={{ flex: 1, justifyContent: 'center' }}
            >
              ไว้ทีหลัง
            </button>
            <button
              type="button"
              className={canStartTrial && onStartTrial ? 'btn btn-secondary' : 'btn btn-primary'}
              onClick={onUpgrade}
              style={{ flex: 1.5, justifyContent: 'center' }}
            >
              ดูแพ็กเกจทั้งหมด <ArrowUpRight size={15} />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
