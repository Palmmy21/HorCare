/**
 * POST /api/read-meter
 *
 * รับรูปมิเตอร์ (base64 JPEG/PNG) และส่งให้ Gemini Vision อ่านค่า
 * เฉพาะผู้ใช้ระดับ Plus (medium) และ Pro (large) เท่านั้น
 *
 * Request body (JSON):
 *   { imageBase64: string, mimeType: 'image/jpeg' | 'image/png' }
 *
 * Response:
 *   { reading: number | null, meterType: 'electric' | 'water' | 'unknown',
 *     confidence: 'high' | 'low', note: string }
 */

import type { VercelRequest, VercelResponse } from '@vercel/node';
import { db, admin } from './_firebase.js';
import { authorize } from './_rbac.js';
import { ownerCanUseAi } from './_plan-gate.js';
import { rateLimitBy } from './_abuse-guard.js';
import { aiGenerate, extractJson } from './_ai.js';

import { errorInfo } from '../src/shared/errorInfo.js';


// ── Gemini Vision call ────────────────────────────────────────────────────────
interface GeminiResult {
    reading: number | null;
    meterType: 'electric' | 'water' | 'unknown';
    confidence: 'high' | 'low';
    note: string;
}

async function callGeminiVision(
    imageBase64: string,
    mimeType: string,
): Promise<GeminiResult> {
    const prompt = `คุณคือผู้เชี่ยวชาญอ่านค่ามิเตอร์ไฟฟ้าและมิเตอร์น้ำประปา

ดูรูปและตอบ JSON ตามรูปแบบนี้เท่านั้น (ห้ามอธิบายเพิ่ม):
{
  "reading": <ตัวเลขที่อ่านได้ เป็น integer หรือ null ถ้าอ่านไม่ได้>,
  "meterType": "<"electric" ถ้าเป็นมิเตอร์ไฟ | "water" ถ้าเป็นมิเตอร์น้ำ | "unknown" ถ้าไม่แน่ใจ>",
  "confidence": "<"high" ถ้ามั่นใจ | "low" ถ้าไม่แน่ใจ เช่น รูปพร่ามัว>",
  "note": "<หมายเหตุสั้นๆ ถ้ามีปัญหา เช่น 'รูปพร่ามัว' หรือ '' ถ้าไม่มี>"
}

กฎการอ่าน:
- อ่านเฉพาะตัวเลขบนหน้าปัทม์หลัก (ตัวเลขดำบนพื้นขาว หรือ LCD)
- ไม่นับตัวเลขสีแดงหรือตัวเลขทศนิยมหลังจุด (ถ้ามี)
- ถ้ารูปมืด เบลอ หรือไม่ใช่รูปมิเตอร์ ให้ใส่ reading: null และ confidence: "low"`;

    const rawText = await aiGenerate({
        kind: 'vision', prompt, images: [{ base64: imageBase64, mimeType }], json: true, temperature: 0, maxTokens: 300,
    });

    // Parse JSON response
    try {
        const parsed = (extractJson(rawText) ?? {}) as Partial<GeminiResult>;
        return {
            reading: typeof parsed.reading === 'number' ? Math.round(parsed.reading) : null,
            meterType: (['electric', 'water', 'unknown'].includes(parsed.meterType ?? ''))
                ? (parsed.meterType as GeminiResult['meterType'])
                : 'unknown',
            confidence: parsed.confidence === 'high' ? 'high' : 'low',
            note: typeof parsed.note === 'string' ? parsed.note.slice(0, 200) : '',
        };
    } catch {
        // ถ้า parse JSON ไม่ได้ — fallback
        return { reading: null, meterType: 'unknown', confidence: 'low', note: 'อ่านผลจาก AI ไม่สำเร็จ' };
    }
}

// ── Main handler ──────────────────────────────────────────────────────────────
export default async function handler(req: VercelRequest, res: VercelResponse) {
    // CORS
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'POST,OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

    if (req.method === 'OPTIONS') { res.status(200).end(); return; }
    if (req.method !== 'POST') {
        res.status(405).json({ error: 'Method not allowed' });
        return;
    }

    try {
        // ── Auth + plan: the caller may record meters on that property, and the OWNER's plan is Plus or above ──
        // (a team member's own account is on the free plan; the plan that counts is the owner's, as everywhere else).
        // Older clients send no owner_uid: they are the owner themselves.
        const body = (req.body ?? {}) as { owner_uid?: unknown; building_id?: unknown };
        let ownerUid: string;
        let callerUid: string;
        if (typeof body.owner_uid === 'string' && body.owner_uid) {
            const ctx = await authorize(req, res, { ownerUid: body.owner_uid, buildingId: body.building_id, permission: 'meter.record', housekeeper: true });
            if (!ctx) return;
            ownerUid = ctx.ownerUid;
            callerUid = ctx.uid;
        } else {
            const authHeader = req.headers.authorization;
            if (!authHeader?.startsWith('Bearer ')) {
                res.status(401).json({ error: 'unauthenticated' });
                return;
            }
            callerUid = ownerUid = (await admin.auth().verifyIdToken(authHeader.split('Bearer ')[1])).uid;
        }
        if (!(await ownerCanUseAi(ownerUid))) {
            res.status(403).json({ error: 'feature_locked', message: 'ฟีเจอร์นี้สำหรับแพ็กเกจ Plus และ Pro เท่านั้น' });
            return;
        }
        // every photo is a paid AI call: far above a real round of meter reading, low enough to stop a loop
        if (!(await rateLimitBy(callerUid, 'read-meter', 300, 3600)).ok) {
            res.status(429).json({ error: 'rate_limited', message: 'อ่านรูปบ่อยเกินไป กรุณารอสักครู่แล้วลองใหม่' });
            return;
        }
        const uid = ownerUid;

        // ── Validate input ────────────────────────────────────────────────────
        const { imageBase64, mimeType } = (req.body ?? {}) as {
            imageBase64?: string;
            mimeType?: string;
        };

        if (!imageBase64 || typeof imageBase64 !== 'string') {
            res.status(400).json({ error: 'imageBase64 is required' });
            return;
        }

        const safeMime = mimeType?.startsWith('image/') ? mimeType : 'image/jpeg';

        // ── Size guard: base64 ของ 4MB จริงๆ ≈ 5.5MB string ────────────────
        if (imageBase64.length > 6_000_000) {
            res.status(400).json({ error: 'image_too_large', message: 'รูปใหญ่เกิน กรุณาลดขนาดก่อน' });
            return;
        }

        // ── Call Gemini ───────────────────────────────────────────────────────
        const result = await callGeminiVision(imageBase64, safeMime);

        // Log usage (best-effort, ไม่ block response)
        db.collection(`users/${uid}/meter_ocr_log`)
            .add({
                at: admin.firestore.FieldValue.serverTimestamp(),
                meterType: result.meterType,
                confidence: result.confidence,
                success: result.reading !== null,
            })
            .catch(() => { /* best-effort */ });

        res.status(200).json({ data: result });

    } catch (errRaw) {
        const err = errorInfo(errRaw);
        console.error('[read-meter] error:', err?.message ?? errRaw);
        res.status(500).json({ error: 'internal_error', message: `API Error: ${err?.message || 'เกิดข้อผิดพลาด กรุณาลองใหม่'}` });
    }
}
