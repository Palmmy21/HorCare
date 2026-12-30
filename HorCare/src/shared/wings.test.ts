import { describe, expect, it } from 'vitest';
import { billsInWing, hasWings, monthStatsOf, roomsInWing, validWing, wingLabel, wingsOf } from './wings';
import { newRoomInWing, takenRoomMessage } from './wings';

const rooms = [
  { id: 'a1', building_name: 'A', is_active: true },
  { id: 'a2', building_name: ' A ', is_active: true },
  { id: 'b1', building_name: 'B', is_active: true },
  { id: 'b2', building_name: 'B', is_active: false },
  { id: 'x', is_active: true },
];
const bills = [
  { room_id: 'a1', month: '2026-10', total_bill: 4000, is_saved: true },
  { room_id: 'b1', month: '2026-10', total_bill: 3000, is_saved: true },
  { room_id: 'a1', month: '2026-09', total_bill: 3900, is_saved: true },
];

describe('buildings within a property', () => {
  it('lists the named buildings in natural order', () => {
    expect(wingsOf(rooms)).toEqual(['A', 'B']);
    expect(wingsOf([{ id: '1', building_name: 'ตึก 10' }, { id: '2', building_name: 'ตึก 2' }])).toEqual(['ตึก 2', 'ตึก 10']);
    expect(hasWings(rooms)).toBe(true);
    expect(hasWings([{ id: '1', building_name: 'A' }, { id: '2' }])).toBe(false); // one building: nothing to choose
  });

  it('labels buildings the way people say them', () => {
    expect(wingLabel('A')).toBe('ตึก A');
    expect(wingLabel('อาคาร 2')).toBe('อาคาร 2');
    expect(wingLabel('Tower B')).toBe('Tower B');
  });

  it("scopes rooms, bills and the month's figures to one building", () => {
    const a = roomsInWing(rooms, 'A');
    expect(a.map(r => r.id)).toEqual(['a1', 'a2']);
    expect(roomsInWing(rooms, null)).toHaveLength(5);
    expect(billsInWing(bills, a).map(b => b.total_bill)).toEqual([4000, 3900]);
    expect(monthStatsOf(a, billsInWing(bills, a), '2026-10')).toEqual({ savedCount: 1, totalRooms: 2, totalRevenue: 4000, isAllSaved: false, progress: 50 });
  });

  it('forgets a choice that no longer exists', () => {
    expect(validWing('A', rooms)).toBe('A');
    expect(validWing('C', rooms)).toBeNull();
    expect(validWing('A', [{ id: '1', building_name: 'A' }])).toBeNull();
    expect(validWing(null, rooms)).toBeNull();
  });
});

// พี่เมย์'s report (Dec 30, 2026): in the branch's "นิแดง" view, adding room 16 said it already existed, though the list
// showed no 16. The first try had made a room with no building, hidden from that view; the second was a duplicate.
describe('adding a room while one building is on screen', () => {
  const branch = [
    { id: 'r12', room_number: 'ห้อง-12', building_name: 'นิแดง' },
    { id: 'r13', room_number: 'ห้อง-13', building_name: 'นิแดง' },
    { id: 'x1', room_number: '101', building_name: 'โกดัง' },
  ];

  it('the new room carries the building, so it shows in that view', () => {
    const added = { id: 'r16', room_number: '16', ...newRoomInWing('นิแดง') };
    expect(roomsInWing([...branch, added], 'นิแดง').map(r => r.id)).toContain('r16');
    // before the fix it had no building and the view lost it
    expect(roomsInWing([...branch, { id: 'r16', room_number: '16' }], 'นิแดง').map(r => r.id)).not.toContain('r16');
    expect(newRoomInWing(null)).toEqual({});
  });

  it('a taken number says where the room is when the view hides it', () => {
    const everyRoom = [...branch, { id: 'r16', room_number: '16' }];
    const shown = new Set(roomsInWing(everyRoom, 'นิแดง').map(r => r.id));
    expect(takenRoomMessage('16', everyRoom, shown, 'ตึก นิแดง')).toBe('ห้อง 16 มีอยู่แล้ว แต่ยังไม่ได้ระบุตึก ตอนนี้แสดงเฉพาะตึก นิแดง กดเลือกดูทั้งหมดด้านบนเพื่อดูและแก้ไข');
    expect(takenRoomMessage(' 101 ', everyRoom, shown, 'ตึก นิแดง')).toContain('อยู่ที่ตึก โกดัง');
    expect(takenRoomMessage('ห้อง-12', everyRoom, shown, 'ตึก นิแดง')).toBe('ห้อง ห้อง-12 มีอยู่แล้ว');
    expect(takenRoomMessage('17', everyRoom, shown, 'ตึก นิแดง')).toBeNull();
    // "16" and "ห้อง-16" are different numbers
    expect(takenRoomMessage('16', [{ id: 'a', room_number: 'ห้อง-16', building_name: 'นิแดง' }], new Set(), 'ตึก นิแดง')).toBeNull();
  });
});
