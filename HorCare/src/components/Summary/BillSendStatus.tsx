// Which rooms have this month's bill (ใบแจ้งหนี้) and which are still waiting: the counts on the billing screen, and the
// badge each room carries in the bill list. The state comes from src/shared/billSendStatus.ts.
import { AlertTriangle, CheckCircle, Clock, FileWarning, Link2Off, MessageCircle, RefreshCw, XCircle, Home } from 'lucide-react';
import { SEND_STATE_LABEL, type BillSendState, type SendSummary } from '../../shared/billSendStatus';

export type SendFilter = BillSendState | 'missing' | 'all';

const ICONS: Record<BillSendState, typeof CheckCircle> = {
    sent: CheckCircle, changed: RefreshCw, failed: XCircle, not_linked: Link2Off, not_sent: Clock, no_bill: FileWarning, vacant: Home,
};

/** Order of the chips: what needs the owner first. */
const CHIP_ORDER: BillSendState[] = ['no_bill', 'failed', 'changed', 'not_sent', 'not_linked', 'sent', 'vacant'];

export function SendStateBadge({ state, short }: { state: BillSendState; short?: boolean }) {
    const { label, tone } = SEND_STATE_LABEL[state];
    const Icon = ICONS[state];
    return (
        <span className={`badge send-state send-state-${tone}`} title={label}>
            <Icon size={12} /> {short && state === 'sent' ? 'ส่งแล้ว' : label}
        </span>
    );
}

interface PanelProps {
    summary: SendSummary;
    filter: SendFilter;
    onFilter: (f: SendFilter) => void;
    unitName: string;
    /** Send on LINE to every room still waiting that is on LINE; omitted when this account may not send bills. */
    onSendMissing?: () => void;
    sending?: boolean;
    /** The plan has no LINE sending: the button opens the upgrade instead. */
    lineLocked?: boolean;
}

export default function BillSendStatusPanel({ summary, filter, onFilter, unitName, onSendMissing, sending, lineLocked }: PanelProps) {
    const { counts, due, missing, sendableNow } = summary;
    const allDone = due > 0 && missing === 0;
    return (
        <div className={`card mb-6 send-status-panel ${allDone ? 'is-done' : missing > 0 ? 'has-missing' : ''}`}>
            <div className="send-status-head">
                <div>
                    <h3 className="card-title" style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                        {allDone ? <CheckCircle size={20} color="#15803D" /> : <MessageCircle size={20} />}
                        {allDone ? `ส่งบิลครบทุก${unitName}แล้ว` : 'สถานะส่งใบแจ้งหนี้เดือนนี้'}
                    </h3>
                    <p className="send-status-sub">
                        ส่งแล้ว <strong>{counts.sent}</strong> จาก {due} {unitName}
                        {missing > 0 && <> · ยังไม่ได้รับ <strong className="text-danger">{missing}</strong> {unitName}</>}
                    </p>
                </div>
                {onSendMissing && sendableNow > 0 && (
                    <button type="button" className={`btn btn-sm ${lineLocked ? 'btn-outline' : 'btn-line'}`} onClick={onSendMissing} disabled={sending}
                        title={`ส่งบิลทาง LINE ให้${unitName}ที่ยังไม่ได้รับ ${unitName}ที่ได้รับแล้วจะไม่ถูกส่งซ้ำ`}>
                        <MessageCircle size={15} /> {sending ? 'กำลังส่ง...' : `ส่งให้${unitName}ที่ยังไม่ได้รับ (${sendableNow})`}
                    </button>
                )}
            </div>
            <div className="send-status-chips" role="group" aria-label="กรองตามสถานะการส่งบิล">
                <button type="button" className={`send-chip ${filter === 'all' ? 'active' : ''}`} onClick={() => onFilter('all')}>
                    ทั้งหมด <span>{due + counts.vacant}</span>
                </button>
                {missing > 0 && (
                    <button type="button" className={`send-chip send-chip-missing ${filter === 'missing' ? 'active' : ''}`} onClick={() => onFilter('missing')}>
                        <AlertTriangle size={12} /> ยังไม่ได้รับ <span>{missing}</span>
                    </button>
                )}
                {CHIP_ORDER.filter(s => counts[s] > 0).map(s => {
                    const Icon = ICONS[s];
                    return (
                        <button key={s} type="button" className={`send-chip send-chip-${SEND_STATE_LABEL[s].tone} ${filter === s ? 'active' : ''}`} onClick={() => onFilter(filter === s ? 'all' : s)}>
                            <Icon size={12} /> {SEND_STATE_LABEL[s].label} <span>{counts[s]}</span>
                        </button>
                    );
                })}
            </div>
            {counts.not_linked > 0 && (
                <p className="send-status-note">
                    {counts.not_linked} {unitName}ยังไม่ผูก LINE ระบบส่งให้ไม่ได้ ให้พิมพ์หรือดาวน์โหลดรูปบิลไปให้ผู้เช่า หรือให้ผู้เช่าลงทะเบียน LINE ก่อน
                </p>
            )}
        </div>
    );
}
