import type { VercelRequest, VercelResponse } from '@vercel/node';
import { admin } from './_firebase.js';

export const config = { maxDuration: 15 };

const EMAIL_FROM = process.env.EMAIL_FROM || 'onboarding@resend.dev';

async function sendResendEmail(apiKey: string, to: string, verifyLink: string): Promise<void> {
    const html = `<!DOCTYPE html>
<html lang="th">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>ยืนยันอีเมล HorCare</title>
  <link href="https://fonts.googleapis.com/css2?family=Anuphan:wght@400;500;600;700&display=swap" rel="stylesheet" />
</head>
<body style="margin:0;padding:0;background:#F4F7FB;font-family:'Anuphan',-apple-system,BlinkMacSystemFont,'Segoe UI','Noto Sans Thai',Roboto,sans-serif;color:#29435E;">
  <table width="100%" cellpadding="0" cellspacing="0" style="background:#F4F7FB;padding:40px 16px;">
    <tr>
      <td align="center">
        <table width="560" cellpadding="0" cellspacing="0" style="max-width:560px;width:100%;background:#FFFFFF;border:1px solid #DCE5EF;border-radius:12px;overflow:hidden;">

          <!-- Shell Blue Header -->
          <tr>
            <td style="background:#0A5DAA;padding:32px 36px;text-align:left;">
              <div style="font-size:18px;font-weight:600;color:#FFFFFF;letter-spacing:-0.01em;margin-bottom:8px;">HorCare</div>
              <h1 style="margin:0;color:#FFFFFF;font-size:22px;font-weight:600;line-height:1.3;">ยืนยันอีเมลของคุณ</h1>
              <p style="margin:6px 0 0;color:rgba(255,255,255,0.82);font-size:14px;">ขั้นตอนเดียวเพื่อรักษาความปลอดภัยบัญชีของคุณ</p>
            </td>
          </tr>

          <!-- Body -->
          <tr>
            <td style="padding:32px 36px;">
              <p style="margin:0 0 8px;color:#1A3350;font-size:15px;font-weight:600;line-height:1.6;">สวัสดีครับ</p>
              <p style="margin:0 0 24px;color:#29435E;font-size:14px;line-height:1.65;">
                ขอบคุณที่สมัครใช้งาน <strong>HorCare</strong> ระบบจัดการหอพักและพื้นที่เช่า<br/>
                กดปุ่มด้านล่างเพื่อยืนยันอีเมลและเริ่มใช้งานได้ทันที
              </p>

              <!-- CTA Button -->
              <table width="100%" cellpadding="0" cellspacing="0">
                <tr>
                  <td align="left" style="padding:4px 0 28px;">
                    <a href="${verifyLink}"
                       style="display:inline-block;background:#0A6CC2;color:#FFFFFF;text-decoration:none;font-size:14px;font-weight:600;padding:12px 24px;border-radius:8px;">
                      ยืนยันอีเมลของฉัน
                    </a>
                  </td>
                </tr>
              </table>

              <!-- Security note -->
              <div style="background:#F4F7FB;border:1px solid #DCE5EF;border-radius:8px;padding:14px 16px;margin-bottom:20px;">
                <p style="margin:0;color:#557089;font-size:13px;line-height:1.6;">
                  ลิงก์นี้ใช้ได้ครั้งเดียวและจะหมดอายุใน 24 ชั่วโมง หากคุณไม่ได้สมัครบัญชีนี้ สามารถละเว้นอีเมลฉบับนี้ได้ทันที
                </p>
              </div>

              <!-- Fallback link -->
              <p style="margin:0;color:#557089;font-size:12px;line-height:1.6;">
                หากปุ่มไม่ทำงาน ให้คัดลอกลิงก์นี้วางในเบราว์เซอร์:<br/>
                <a href="${verifyLink}" style="color:#0A6CC2;word-break:break-all;">${verifyLink}</a>
              </p>
            </td>
          </tr>

          <!-- Footer -->
          <tr>
            <td style="background:#F4F7FB;border-top:1px solid #DCE5EF;padding:18px 36px;text-align:left;">
              <p style="margin:0;color:#557089;font-size:12px;line-height:1.6;">
                HorCare Property Care · ส่งถึง <strong style="color:#1A3350;">${to}</strong>
              </p>
            </td>
          </tr>

        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;

    const res = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
            'Authorization': `Bearer ${apiKey}`,
            'Content-Type': 'application/json',
        },
        body: JSON.stringify({
            from: `HorCare <${EMAIL_FROM}>`,
            to: [to],
            subject: 'ยืนยันอีเมลของคุณ — HorCare',
            html,
        }),
    });

    if (!res.ok) {
        const body = await res.text();
        throw new Error(`Resend API error ${res.status}: ${body}`);
    }
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
    if (req.method === 'OPTIONS') { res.status(200).end(); return; }
    if (req.method !== 'POST') { res.status(405).json({ error: 'Method not allowed' }); return; }

    try {
        // Verify Firebase ID token
        const authHeader = req.headers.authorization;
        if (!authHeader?.startsWith('Bearer ')) {
            res.status(401).json({ error: 'unauthenticated' });
            return;
        }
        const idToken = authHeader.split('Bearer ')[1];
        const decoded = await admin.auth().verifyIdToken(idToken);

        // Get user record from Firebase Auth
        const userRecord = await admin.auth().getUser(decoded.uid);

        if (userRecord.emailVerified) {
            res.status(200).json({ data: { alreadyVerified: true } });
            return;
        }

        if (!userRecord.email) {
            res.status(400).json({ error: 'User has no email address' });
            return;
        }

        const apiKey = process.env.RESEND_API_KEY?.trim();
        if (!apiKey) {
            res.status(503).json({ error: 'resend_not_configured' });
            return;
        }

        // Generate Firebase email verification link
        let appUrl = (process.env.APP_URL ?? '').replace(/\/$/, '');
        if (!appUrl.startsWith('http')) appUrl = `https://${appUrl || 'hor-care.vercel.app'}`;
        const verifyLink = await admin.auth().generateEmailVerificationLink(userRecord.email, {
            url: `${appUrl}/?verified=1`,
        });

        // Send via Resend
        await sendResendEmail(apiKey, userRecord.email, verifyLink);

        console.log(`send-verify-email: sent to ${userRecord.email} uid=${decoded.uid}`);
        res.status(200).json({ data: { sent: true } });

    } catch (err: unknown) {
        console.error('send-verify-email error:', err);
        const errMsg = (err as Error).message || '';
        if (errMsg.includes('TOO_MANY_ATTEMPTS_TRY_LATER') || errMsg.includes('too-many-requests')) {
            res.status(429).json({ error: 'TOO_MANY_ATTEMPTS: ส่งบ่อยเกินไป กรุณารอสักครู่แล้วลองใหม่' });
        } else if (errMsg.startsWith('Resend API error')) {
            res.status(502).json({ error: 'resend_delivery_failed' });
        } else {
            res.status(500).json({ error: 'Internal Server Error' });
        }
    }
}
