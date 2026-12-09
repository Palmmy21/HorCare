import { useEffect, useState } from 'react';
import { getToken } from 'firebase/messaging';
import { messagingPromise } from '../firebase/config';
import { apiPost } from '../utils/api';

const VAPID_KEY = import.meta.env.VITE_FIREBASE_VAPID_KEY as string | undefined;
/** The separate worker notifications used to come through. Two workers on one site is what phones drop pushes for. */
const LEGACY_SCOPE = '/firebase-cloud-messaging-push-scope';

/** The app's one service worker (VitePWA's sw.js, which also shows pushes: public/push-sw.js). */
async function appWorker(): Promise<ServiceWorkerRegistration | null> {
    if (!('serviceWorker' in navigator)) return null;
    // the worker is registered by the app on load; wait for it, but not forever
    const ready = await Promise.race([
        navigator.serviceWorker.ready,
        new Promise<null>(r => setTimeout(() => r(null), 10_000)),
    ]);
    return ready ?? (await navigator.serviceWorker.getRegistration('/')) ?? null;
}

async function dropLegacyWorker(): Promise<void> {
    try {
        const regs = await navigator.serviceWorker.getRegistrations();
        await Promise.all(regs.filter(r => new URL(r.scope).pathname.startsWith(LEGACY_SCOPE)).map(r => r.unregister()));
    } catch { /* nothing to clean up */ }
}

export type PushSetup = 'off' | 'no_key' | 'unsupported' | 'working' | 'ready' | 'failed';

/**
 * Register this device for notifications that arrive with the app closed. `permission` is passed so that the moment
 * the person allows notifications (from the bell), the device registers — without waiting for the next visit.
 *
 * The token is sent to the server every time the app opens (and when it comes back to the front after a day), so a
 * token the browser rotated is never left stale; the server drops tokens that FCM says are gone.
 */
export function useFCMToken(uid: string | null, permission?: string) {
    const [token, setToken] = useState<string | null>(null);
    const [status, setStatus] = useState<PushSetup>('off');
    const [error, setError] = useState<string | null>(null);

    useEffect(() => {
        if (!uid) return;
        if (!VAPID_KEY) { setStatus('no_key'); return; }
        if (!('Notification' in window) || !('serviceWorker' in navigator)) { setStatus('unsupported'); return; }
        if (Notification.permission !== 'granted') { setStatus('off'); return; }

        let cancelled = false;
        let lastSync = 0;

        async function sync() {
            setStatus('working');
            try {
                const messaging = await messagingPromise;
                if (!messaging) { if (!cancelled) setStatus('unsupported'); return; }
                const reg = await appWorker();
                if (!reg) throw new Error('service worker not available');
                await dropLegacyWorker();
                const fcmToken = await getToken(messaging, { vapidKey: VAPID_KEY, serviceWorkerRegistration: reg });
                if (cancelled || !fcmToken) return;
                // Through the server, not straight to the database: the rules only let an account with its own
                // active plan write here, which a staff account (accounting, front desk, …) never has.
                await apiPost('alerts', { action: 'token_save', token: fcmToken, ua: navigator.userAgent.slice(0, 100) });
                lastSync = Date.now();
                if (!cancelled) { setToken(fcmToken); setStatus('ready'); setError(null); }
            } catch (e: unknown) {
                if (!cancelled) { setStatus('failed'); setError((e as Error)?.message ?? String(e)); }
            }
        }

        void sync();
        // an app left open in a tab for days: re-register when it comes back to the front
        const onVisible = () => { if (document.visibilityState === 'visible' && Date.now() - lastSync > 24 * 3600_000) void sync(); };
        document.addEventListener('visibilitychange', onVisible);
        return () => { cancelled = true; document.removeEventListener('visibilitychange', onVisible); };
    }, [uid, permission]);

    return { token, status, error };
}
