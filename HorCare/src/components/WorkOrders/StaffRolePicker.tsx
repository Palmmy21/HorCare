import { Sparkles, Wrench } from 'lucide-react';
import { STAFF_ROLES, STAFF_ROLE_LABELS_TH, type StaffRole } from '../../shared/workOrders';

interface Props {
  value: StaffRole;
  onChange: (role: StaffRole) => void;
  disabled?: boolean;
  /** Whose label it is, for screen readers ("ตำแหน่งของ สมชาย"). */
  label: string;
}

/** ช่าง | แม่บ้าน — two buttons, the chosen one filled in. Used wherever an admin labels someone on the team. */
export default function StaffRolePicker({ value, onChange, disabled = false, label }: Props) {
  return (
    <div className="role-pick" role="radiogroup" aria-label={label}>
      {STAFF_ROLES.map(r => (
        <button key={r} type="button" role="radio" aria-checked={value === r} disabled={disabled}
          className={value === r ? 'is-on' : ''} onClick={() => { if (value !== r) onChange(r); }}>
          {r === 'technician' ? <Wrench size={15} aria-hidden /> : <Sparkles size={15} aria-hidden />} {STAFF_ROLE_LABELS_TH[r]}
        </button>
      ))}
    </div>
  );
}
