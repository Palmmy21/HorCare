import type { VercelRequest, VercelResponse } from '@vercel/node';
import { admin } from './_firebase.js';
import { authorize } from './_rbac.js';
import { ownerLicense } from './_plan-gate.js';
import { rateLimitBy } from './_abuse-guard.js';
import { AiError, aiGenerate } from './_ai.js';

import { errorInfo } from '../src/shared/errorInfo.js';
import { isProOrAbove } from '../src/shared/plans.js';

// น้องแคร์ is a HorCare Pro (and Business) feature
const isPro = isProOrAbove;

export default async function handler(req: VercelRequest, res: VercelResponse) {
    if (req.method !== 'POST') {
        return res.status(405).json({ error: 'Method not allowed' });
    }

    try {
        // The plan that counts is the OWNER's (a team member's own account is on the free plan). The panel sends the
        // owner and property it shows; older clients send none, and then the caller is the owner.
        const body = (req.body ?? {}) as { owner_uid?: unknown; building_id?: unknown };
        let ownerUid: string;
        let callerUid: string;
        if (typeof body.owner_uid === 'string' && body.owner_uid) {
            const ctx = await authorize(req, res, { ownerUid: body.owner_uid, buildingId: body.building_id, permission: 'finance.read' });
            if (!ctx) return;
            ownerUid = ctx.ownerUid;
            callerUid = ctx.uid;
        } else {
            const authHeader = req.headers.authorization;
            if (!authHeader?.startsWith('Bearer ')) {
                return res.status(401).json({ error: 'Unauthorized' });
            }
            callerUid = ownerUid = (await admin.auth().verifyIdToken(authHeader.split('Bearer ')[1])).uid;
        }

        if (!isPro(await ownerLicense(ownerUid))) {
            return res.status(403).json({ error: 'Nong Care AI is available for Pro plan only.' });
        }
        // every question is a paid AI call: a person asks at most this many an hour
        if (!(await rateLimitBy(callerUid, 'nong-care', 60, 3600)).ok) {
            return res.status(429).json({ error: 'rate_limited', details: 'ถามบ่อยเกินไป กรุณารอสักครู่แล้วลองใหม่' });
        }

        const { prompt, context } = req.body;
        if (!prompt || typeof prompt !== 'string') {
            return res.status(400).json({ error: 'Prompt is required' });
        }
        // bounded so one call cannot carry an oversized prompt to the AI provider
        if (prompt.length > 2000 || JSON.stringify(context ?? null).length > 40_000) {
            return res.status(400).json({ error: 'too_large', details: 'คำถามหรือข้อมูลยาวเกินไป' });
        }

        const systemPrompt = `คุณคือ "น้องแคร์" (Nong Care) ผู้ช่วยอัจฉริยะด้านการเงินและภาษีสำหรับเจ้าของหอพัก
คุณได้รับข้อมูลสถิติของหอพัก (Context) ในรูปแบบ JSON ดังนี้:
${JSON.stringify(context, null, 2)}

กฎการตอบ:
- ตอบเป็นภาษาไทยด้วยน้ำเสียงสุภาพ เป็นมืออาชีพ
- ห้ามใช้ Emoji เด็ดขาดในข้อความตอบกลับ
- วิเคราะห์ข้อมูลจาก Context เพื่อตอบคำถามเรื่อง รายรับ รายจ่าย กำไร และภาษีเบื้องต้น
- หากคำถามไม่อยู่ในข้อมูล ให้แนะนำตามหลักการจัดการหอพักทั่วไป
- ใช้ Markdown ในการจัดรูปแบบ (เช่น ตัวหนา, bullet points) เพื่อให้อ่านง่าย`;

        // Uses the configured text model (OpenRouter or Gemini — see _ai.ts). An empty answer
        // falls back to an apology; any other failure is reported as before.
        const answer = await aiGenerate({
            kind: 'text', system: systemPrompt, prompt: 'คำถามจากเจ้าของหอพัก: ' + prompt, temperature: 0.7,
        }).catch(err => {
            if (err instanceof AiError && err.code === 'empty_response') return null;
            throw err;
        });
        const reply = answer ?? 'ขออภัยค่ะ น้องแคร์ไม่สามารถประมวลผลคำถามนี้ได้ในขณะนี้';

        return res.status(200).json({ reply });

    } catch (errRaw) {
        const err = errorInfo(errRaw);
        console.error('Nong Care Error:', errRaw);
        return res.status(500).json({ error: 'Internal server error', details: err.message });
    }
}
