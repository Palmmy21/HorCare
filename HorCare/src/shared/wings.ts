// Buildings inside one property ("ตึก A", "ตึก B"), from each room's building_name. Pure.
// A property with rooms in two or more of them lets the owner work on one building at a time.

import { isBilled, isRecorded } from './meterReading.js';

interface WingRoom { id: string; building_name?: string; is_active?: boolean }
interface WingBill { room_id: string; month: string; total_bill: number; is_saved?: boolean }

const clean = (s?: string) => (typeof s === 'string' ? s.trim() : '');

/** The buildings named on the property's rooms, in natural order ('A' < 'B' < 'ตึก 2' < 'ตึก 10'). */
export function wingsOf(rooms: WingRoom[]): string[] {
    return [...new Set(rooms.map(r => clean(r.building_name)).filter(Boolean))]
        .sort((a, b) => a.localeCompare(b, 'th', { numeric: true }));
}

/** Whether the property has more than one building to choose between. */
export const hasWings = (rooms: WingRoom[]): boolean => wingsOf(rooms).length >= 2;

/** "A" → "ตึก A"; names that already say what they are ("อาคาร 2", "Tower B") are kept. */
export function wingLabel(name: string): string {
    return /^(ตึก|อาคาร|tower|building|block|บล็อก)/i.test(name) ? name : `ตึก ${name}`;
}

export function roomsInWing<T extends WingRoom>(rooms: T[], wing: string | null): T[] {
    return wing ? rooms.filter(r => clean(r.building_name) === wing) : rooms;
}

export function billsInWing<T extends WingBill>(bills: T[], rooms: WingRoom[]): T[] {
    const ids = new Set(rooms.map(r => r.id));
    return bills.filter(b => ids.has(b.room_id));
}

/**
 * The month's progress for a set of rooms. `docs` holds bills and vacant rooms' readings (shared/meterReading.ts):
 * both count as recorded, only bills count as money.
 */
export function monthStatsOf(rooms: WingRoom[], docs: WingBill[], month: string) {
    const monthDocs = docs.filter(b => b.month === month);
    const active = rooms.filter(r => r.is_active !== false);
    const savedCount = active.filter(r => monthDocs.some(b => b.room_id === r.id && isRecorded(b))).length;
    return {
        savedCount,
        totalRooms: active.length,
        totalRevenue: monthDocs.reduce((s, b) => (isBilled(b) ? s + b.total_bill : s), 0),
        isAllSaved: active.length > 0 && savedCount === active.length,
        progress: active.length > 0 ? (savedCount / active.length) * 100 : 0,
    };
}

/** The chosen building, still valid for these rooms (a renamed or emptied building falls back to all). */
export function validWing(saved: string | null | undefined, rooms: WingRoom[]): string | null {
    return saved && wingsOf(rooms).includes(saved) && hasWings(rooms) ? saved : null;
}

/**
 * What a room added while one building is on screen must carry so it shows there: its building. Without it the new
 * room exists but is hidden from that building's view, and adding it again is refused as a duplicate.
 */
export function newRoomInWing(wing: string | null): { building_name?: string } {
    return wing ? { building_name: wing } : {};
}

/**
 * The words for "that room number is taken" when the taken room may be outside what is on screen: where it is, and
 * how to see it. `shownIds` are the rooms on screen; `view` names the view ("ตึก นิแดง"), null for the whole branch.
 */
export function takenRoomMessage(
    number: string, everyRoom: { id: string; room_number: string; building_name?: string }[], shownIds: Set<string>,
    view: string | null, unitName = 'ห้อง',
): string | null {
    const key = number.trim().toLowerCase();
    const same = everyRoom.find(r => String(r.room_number ?? '').trim().toLowerCase() === key);
    if (!same) return null;
    if (shownIds.has(same.id) || !view) return `${unitName} ${same.room_number} มีอยู่แล้ว`;
    const where = clean(same.building_name) ? `อยู่ที่${wingLabel(clean(same.building_name))}` : 'แต่ยังไม่ได้ระบุตึก';
    return `${unitName} ${same.room_number} มีอยู่แล้ว ${where} ตอนนี้แสดงเฉพาะ${view} กดเลือกดูทั้งหมดด้านบนเพื่อดูและแก้ไข`;
}
