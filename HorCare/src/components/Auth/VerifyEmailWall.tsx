import { useState } from 'react';
import { MailCheck, RefreshCw, LogOut, Send } from 'lucide-react';

interface VerifyEmailWallProps {
    email: string;
    onResend: () => Promise<void>;
    onRefresh: () => Promise<boolean>;
    onLogout: () => void;
}

/**
 * เต็มจอ กั้นการใช้งานจนกว่าผู้ใช้จะยืนยันอีเมล.
 * กันสมัครด้วยอีเมลปลอม + กันเปิดหลายบัญชีรับ trial ฟรีไม่จำกัด.
 */
export default function VerifyEmailWall({ email, onResend, onRefresh, onLogout }: VerifyEmailWallProps) {
    const [resending, setResending] = useState(false);
    const [checking, setChecking] = useState(false);
    const [msg, setMsg] = useState<{ text: string; tone: 'ok' | 'err' } | null>(null);

    const handleResend = async () => {
        setResending(true);
        setMsg(null);
        try {
            await onResend();
            setMsg({ text: 'ส่งอีเมลยืนยันใหม่แล้ว — เช็กกล่องจดหมาย (รวมถึง Junk/Spam)', tone: 'ok' });
        } catch (e: unknown) {
            const code = (e as { code?: string }).code;
            setMsg({
                text: code === 'auth/too-many-requests'
                    ? 'ส่งบ่อยเกินไป กรุณารอสักครู่แล้วลองใหม่'
                    : 'ส่งอีเมลไม่สำเร็จ กรุณาลองใหม่อีกครั้ง',
                tone: 'err',
            });
        } finally {
            setResending(false);
        }
    };

    const handleRefresh = async () => {
        setChecking(true);
        setMsg(null);
        try {
            const verified = await onRefresh();
            if (!verified) {
                setMsg({ text: 'ยังไม่พบการยืนยัน — กดลิงก์ในอีเมลก่อน แล้วลองใหม่อีกครั้ง', tone: 'err' });
            }
            // ยืนยันแล้ว: state ใน useAuth จะอัปเดตเอง แล้ว gate นี้จะหายไป
        } catch {
            setMsg({ text: 'ตรวจสอบไม่สำเร็จ กรุณาลองใหม่', tone: 'err' });
        } finally {
            setChecking(false);
        }
    };

    return (
        <div style={{
            display: 'flex', alignItems: 'center', justifyContent: 'center',
            minHeight: '100vh', padding: '1.5rem',
            background: 'var(--color-gray-50, #F4F7FB)',
        }}>
            <div style={{
                width: '100%', maxWidth: '440px',
                background: 'var(--color-white, #FFFFFF)',
                border: '1px solid var(--color-gray-200, #DCE5EF)',
                borderRadius: '12px', padding: '2rem 1.75rem',
                textAlign: 'center', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '1rem',
                boxShadow: '0 1px 2px rgba(16, 42, 67, 0.05)',
            }}>
                <div style={{
                    width: 56, height: 56, borderRadius: '12px',
                    background: 'var(--color-primary-ultra-light, rgba(10, 108, 194, 0.08))',
                    border: '1px solid var(--color-gray-200, #DCE5EF)',
                    display: 'flex', alignItems: 'center', justifyContent: 'center',
                }}>
                    <MailCheck size={28} color="var(--color-primary, #0A6CC2)" />
                </div>

                <h2 style={{ color: 'var(--color-gray-900, #102A43)', fontWeight: 600, fontSize: '1.375rem', margin: 0 }}>
                    ยืนยันอีเมลของคุณ
                </h2>

                <p style={{ color: 'var(--color-gray-600, #3E5872)', fontSize: '0.875rem', lineHeight: 1.65, margin: 0 }}>
                    เราได้ส่งลิงก์ยืนยันไปที่<br />
                    <strong style={{ color: 'var(--color-gray-900, #102A43)', wordBreak: 'break-all' }}>{email}</strong><br />
                    กดลิงก์ในอีเมลเพื่อเปิดใช้งานบัญชี แล้วกดปุ่มด้านล่าง
                </p>

                {msg && (
                    <div style={{
                        width: '100%', padding: '0.625rem 0.875rem', borderRadius: '8px',
                        fontSize: '0.8125rem', lineHeight: 1.5,
                        background: msg.tone === 'ok' ? 'var(--color-success-ultra-light, rgba(21, 128, 61, 0.09))' : 'var(--color-danger-ultra-light, rgba(198, 40, 40, 0.08))',
                        color: msg.tone === 'ok' ? 'var(--color-success, #15803D)' : 'var(--color-danger, #C62828)',
                    }}>{msg.text}</div>
                )}

                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.625rem', width: '100%', marginTop: '0.25rem' }}>
                    <button
                        onClick={handleRefresh}
                        disabled={checking}
                        className="btn btn-primary"
                        style={{ width: '100%', justifyContent: 'center', opacity: checking ? 0.65 : 1 }}
                    >
                        <RefreshCw size={16} className={checking ? 'spin' : ''} /> ฉันยืนยันแล้ว
                    </button>
                    <button
                        onClick={handleResend}
                        disabled={resending}
                        className="btn btn-outline"
                        style={{ width: '100%', justifyContent: 'center', opacity: resending ? 0.65 : 1 }}
                    >
                        <Send size={15} /> ส่งอีเมลอีกครั้ง
                    </button>
                </div>

                <button
                    onClick={onLogout}
                    className="btn btn-ghost btn-sm"
                    style={{ marginTop: '0.25rem' }}
                >
                    <LogOut size={15} /> ออกจากระบบ
                </button>
            </div>
        </div>
    );
}
