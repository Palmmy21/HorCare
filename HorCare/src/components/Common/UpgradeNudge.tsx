import { useState } from 'react';
import { Crown, X } from 'lucide-react';

/**
 * A one-line "Pro would do this for you" card, shown to free owners at the moment the paid feature would help
 * (bills unpaid, bills just issued, rooms near the free limit). Closing it hides that card for the rest of the month
 * in this browser; storage may be blocked, then it just comes back next time.
 */
export default function UpgradeNudge({ id, title, children, canStartTrial, trialDays, onStartTrial, onUpgrade }: {
    /** Names the card for "closed this month". */
    id: string;
    title: string;
    children: React.ReactNode;
    canStartTrial: boolean;
    trialDays: number;
    onStartTrial: () => void;
    onUpgrade: () => void;
}) {
    const key = `horcare_nudge_${id}_${new Date().toISOString().slice(0, 7)}`;
    const [closed, setClosed] = useState(() => { try { return localStorage.getItem(key) === '1'; } catch { return false; } });
    if (closed) return null;
    const close = () => {
        setClosed(true);
        try { localStorage.setItem(key, '1'); } catch { /* storage blocked */ }
    };
    return (
        <aside className="upgrade-nudge" aria-label={title}>
            <Crown size={18} aria-hidden className="upgrade-nudge-icon" />
            <div className="upgrade-nudge-text">
                <strong>{title}</strong>
                <span>{children}</span>
            </div>
            <button type="button" className="btn btn-primary btn-sm" onClick={canStartTrial ? onStartTrial : onUpgrade}>
                {canStartTrial ? `ทดลองใช้ Pro ฟรี ${trialDays} วัน` : 'ดูแพ็กเกจ'}
            </button>
            <button type="button" className="upgrade-nudge-close" onClick={close} aria-label="ปิด (ไม่แสดงอีกในเดือนนี้)">
                <X size={16} aria-hidden />
            </button>
        </aside>
    );
}
