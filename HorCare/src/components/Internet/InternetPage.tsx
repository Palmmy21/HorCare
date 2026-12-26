import { useState } from 'react';
import { ExternalLink, Lock, QrCode, Router as RouterIcon, Wifi } from 'lucide-react';
import type { Room } from '../../types';
import NetworkAdmin from './NetworkAdmin';
import RouterLinks from './RouterLinks';
import WifiCards from './WifiCards';
import './InternetPage.css';

interface Props {
    /** Whose data: the organisation's owner. */
    ownerUid: string;
    /** Who is looking: the router notice is remembered per person. */
    userUid: string;
    /** null when the property could not be found: nothing can be saved then. */
    buildingId: string | null;
    buildingName?: string;
    rooms: Room[];
    /** "ห้อง", "แผง", … */
    unitName: string;
    /** Only the owner connects routers and edits; an assistant looks, names, blocks and limits. */
    canEdit: boolean;
    noticeAccepted: boolean;
    /** HorCare Pro and above, or the trial (the API checks the same). */
    hasPro: boolean;
    onLocked: (feature: string) => void;
    onOpenManual: (section: 'internet' | 'router-links') => void;
}

type Tab = 'admin' | 'wifi' | 'routers';
const TABS: { id: Tab; label: string; icon: typeof Wifi; paid: boolean }[] = [
    { id: 'admin', label: 'แอดมินเน็ต', icon: Wifi, paid: true },
    { id: 'wifi', label: 'QR WiFi', icon: QrCode, paid: true },
    { id: 'routers', label: 'เข้าหน้าเราเตอร์', icon: ExternalLink, paid: false },
];

/** อินเทอร์เน็ต: who is on the network and what to do about them, Wi-Fi QR cards (both paid), and links to a router's own page (free). */
export default function InternetPage(p: Props) {
    const [tab, setTab] = useState<Tab>(p.hasPro ? 'admin' : 'routers');
    // the plan ended while the page was open
    const shown = !p.hasPro && tab !== 'routers' ? 'routers' : tab;
    return (
        <div className="rt-page">
            <div className="page-header">
                <h1 className="page-title rt-title"><RouterIcon size={28} aria-hidden /> อินเทอร์เน็ต</h1>
                <p className="page-subtitle">ดูว่าใครใช้เน็ตอยู่ ตัดเน็ต จำกัดความเร็ว และพิมพ์ QR ให้ผู้เช่าต่อ WiFi</p>
            </div>
            <div className="nt-tabs" role="tablist" aria-label="อินเทอร์เน็ต">
                {TABS.map(t => {
                    const locked = t.paid && !p.hasPro;
                    return (
                        <button key={t.id} type="button" role="tab" aria-selected={shown === t.id} className={`nt-tab${shown === t.id ? ' is-on' : ''}`}
                            onClick={() => (locked ? p.onLocked(t.label) : setTab(t.id))}>
                            <t.icon size={16} aria-hidden /> {t.label}{locked && <Lock size={13} aria-label="เฉพาะ HorCare Pro ขึ้นไป" />}
                        </button>
                    );
                })}
            </div>
            {shown === 'admin' && <NetworkAdmin ownerUid={p.ownerUid} buildingId={p.buildingId} rooms={p.rooms} unitName={p.unitName} onOpenManual={() => p.onOpenManual('internet')} />}
            {shown === 'wifi' && <WifiCards ownerUid={p.ownerUid} buildingId={p.buildingId} buildingName={p.buildingName} rooms={p.rooms} unitName={p.unitName} />}
            {shown === 'routers' && (
                <RouterLinks ownerUid={p.ownerUid} userUid={p.userUid} buildingId={p.buildingId} buildingName={p.buildingName}
                    canEdit={p.canEdit} noticeAccepted={p.noticeAccepted} onOpenManual={() => p.onOpenManual('router-links')} />
            )}
        </div>
    );
}
