import { useEffect } from 'react';
import { X } from 'lucide-react';

/** The app's modal: Escape or a click outside closes it. */
export default function Dialog({ title, onClose, children, footer }: { title: string; onClose: () => void; children: React.ReactNode; footer: React.ReactNode }) {
    useEffect(() => {
        const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [onClose]);
    return (
        <div className="modal-overlay" onClick={onClose}>
            <div className="modal" role="dialog" aria-modal="true" aria-label={title} onClick={e => e.stopPropagation()}>
                <div className="modal-header rt-dialog-head">
                    <h2 className="modal-title">{title}</h2>
                    <button type="button" className="btn btn-ghost btn-sm" onClick={onClose} aria-label="ปิด"><X size={18} /></button>
                </div>
                <div className="modal-body">{children}</div>
                <div className="modal-footer">{footer}</div>
            </div>
        </div>
    );
}
