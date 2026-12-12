import { Lock } from 'lucide-react';

/**
 * A short "this needs a paid plan" note inside a section: what is paused, and the way to the plans.
 * The server refuses the same actions (api/_plan-gate.ts), so this only explains what the person would hit.
 */
export default function PlanLockNote({ children, onUpgrade }: { children: React.ReactNode; onUpgrade?: () => void }) {
    return (
        <div className="plan-lock-note" role="note">
            <Lock size={16} aria-hidden className="plan-lock-note-icon" />
            <div className="plan-lock-note-text">{children}</div>
            {onUpgrade && <button type="button" className="btn btn-primary btn-sm" onClick={onUpgrade}>ดูแพ็กเกจ</button>}
        </div>
    );
}
