import { useState } from 'react';
import { bankByShort, bankLogoUrl } from '../../shared/banks';

/**
 * Bank logo. Loaded from a public CDN; if it can't load (offline, blocked, unknown bank) a
 * coloured badge with the bank's short code is shown instead, so the UI never has a broken image.
 */
export default function BankLogo({ short, size = 32 }: { short: string | null | undefined; size?: number }) {
    const bank = bankByShort(short);
    const [loaded, setLoaded] = useState(false);
    const [failed, setFailed] = useState(false);
    const label = (short ?? '?').slice(0, 5);
    const box: React.CSSProperties = {
        width: size, height: size, borderRadius: Math.round(size * 0.25), flexShrink: 0, overflow: 'hidden',
        display: 'inline-flex', alignItems: 'center', justifyContent: 'center', position: 'relative',
    };
    const badgeStyle: React.CSSProperties = {
        ...box,
        background: bank?.color ?? 'var(--color-gray-500, #557089)',
        color: '#FFFFFF',
        fontWeight: 700,
        letterSpacing: '-0.02em',
        fontSize: Math.max(8, Math.round(size * (label.length > 3 ? 0.24 : 0.31))),
    };

    if (!bank || failed) {
        return <span aria-label={bank?.name_th ?? short ?? 'ธนาคาร'} style={badgeStyle}>{label}</span>;
    }
    return (
        <span style={loaded ? { ...box, background: '#FFFFFF', border: '1px solid var(--color-gray-200, #DCE5EF)' } : badgeStyle}>
            {!loaded && <span>{label}</span>}
            <img
                src={bankLogoUrl(bank.short)}
                alt={bank.name_th}
                onLoad={e => { if (e.currentTarget.naturalWidth > 0) setLoaded(true); else setFailed(true); }}
                onError={() => setFailed(true)}
                style={{
                    width: '100%', height: '100%', objectFit: 'contain',
                    position: loaded ? 'static' : 'absolute', inset: 0, opacity: loaded ? 1 : 0,
                }}
            />
        </span>
    );
}
