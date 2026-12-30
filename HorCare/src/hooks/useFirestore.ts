import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import {
    collection, doc, setDoc, addDoc, updateDoc, deleteDoc, deleteField, onSnapshot, query, where, orderBy, serverTimestamp, runTransaction
} from 'firebase/firestore';
import { db } from '../firebase/config';
import { logActivity, diffFields } from '../utils/auditLog';
import { apiPost, ApiError } from '../utils/api';
import { toast } from 'react-hot-toast';
import { findDuplicates, MAX_BULK_ROOMS } from '../utils/bulkRooms';
import { defaultRentType } from '../utils/workspaceTerminology';
import type { DormConfig, Room, MonthlyBill, UserProfile, Fine, CommonFee, BillAdjustment } from '../types';
import { getCurrentMonth, calculateFullBill, elecFlatFields, getEffectiveRates, getNextMonth, getPreviousMonth, rentForRecalc, rentOnlyAmounts, roomFees } from '../utils/calculations';
import { adjustmentsTotal } from '../shared/billAdjustments';
import { isBilled, isReadingOnly } from '../shared/meterReading';
import { monthStatsOf } from '../shared/wings';
import { cleanInvoiceHeader, type InvoiceHeader } from '../shared/invoiceTemplate';

// How many months of bills the realtime listener keeps in memory, anchored on the
// selected month. Bounds reads + memory regardless of how long a dorm has existed —
// the single most important change for supporting many dorms. Older months load
// automatically when the user navigates to them (the window re-anchors).
const BILLS_WINDOW_MONTHS = 6;

// pure, so it is tested without Firebase (src/utils/nextBillPatch.ts)
export { nextBillPatch } from '../utils/nextBillPatch';
import { nextBillPatch } from '../utils/nextBillPatch';

const DEFAULT_CONFIG: DormConfig = {
    building_type: 'dormitory',
    electricity_rate: 8,
    water_config: {
        type: 'flat_rate_tier',
        flat_price: 250,
        flat_limit_unit: 10,
        excess_unit_rate: 25
    },
    commercial_water_config: {
        type: 'normal',
        unit_rate: 24
    },
    room_rent: 3500
};

export function useFirestore(userId: string | null, buildingId: string | null, anchorMonth?: string) {
    const [config, setConfigState] = useState<DormConfig>(DEFAULT_CONFIG);
    const [rooms, setRoomsState] = useState<Room[]>([]);
    // every month document: bills, and the readings of vacant rooms (shared/meterReading.ts)
    const [monthDocs, setMonthDocs] = useState<MonthlyBill[]>([]);
    /** What was billed. A vacant room's reading is not in here, so no total, list or export can count it. */
    const bills = useMemo(() => monthDocs.filter(isBilled), [monthDocs]);
    const readings = useMemo(() => monthDocs.filter(isReadingOnly), [monthDocs]);
    const [fines, setFinesState] = useState<Fine[]>([]);
    const [commonFees, setCommonFeesState] = useState<CommonFee[]>([]);
    const [loading, setLoading] = useState(true);

    // Base path scoped to the active building
    const userPath = userId && buildingId
        ? `users/${userId}/buildings/${buildingId}`
        : null;

    // Month window the bills listener subscribes to, anchored on the selected month.
    // 'YYYY-MM' strings compare lexicographically, so a range query on `month` works
    // with the automatic single-field index — no composite index needed.
    const { windowStart, windowEnd } = useMemo(() => {
        const anchor = anchorMonth || getCurrentMonth();
        let start = anchor;
        for (let i = 0; i < BILLS_WINDOW_MONTHS; i++) start = getPreviousMonth(start);
        return { windowStart: start, windowEnd: getNextMonth(anchor) };
    }, [anchorMonth]);

    // Loading coordination across config/rooms (per building) and bills (per window).
    const loadedRef = useRef({ config: false, rooms: false, bills: false, fines: false, commonFees: false });
    // Track whether we've already run self-heal for this building session.
    const syncedDormCodeRef = useRef<string | null>(null);
    const settle = () => {
        const l = loadedRef.current;
        if (l.config && l.rooms && l.bills && l.fines && l.commonFees) setLoading(false);
    };

    // Config + rooms — re-subscribe only when the active building changes.
    useEffect(() => {
        if (!userPath) {
            setLoading(false);
            return;
        }

        // New building → show the loading screen until its data arrives.
        setLoading(true);
        loadedRef.current = { config: false, rooms: false, bills: false, fines: false, commonFees: false };

        const unsubConfig = onSnapshot(doc(db, userPath, 'data', 'config'), async (snap) => {
            if (snap.exists()) {
                // Always merge with DEFAULT_CONFIG so missing fields (old data) never crash
                const raw = snap.data() as Partial<DormConfig>;
                const merged: DormConfig = {
                    ...DEFAULT_CONFIG,
                    ...raw,
                    water_config: { ...DEFAULT_CONFIG.water_config, ...raw.water_config },
                    commercial_water_config: raw.commercial_water_config
                        ? { ...DEFAULT_CONFIG.water_config, ...raw.commercial_water_config }
                        : undefined,
                };
                setConfigState(merged);

                // ── Self-heal: ลูกค้าเก่าที่มี dorm_code แต่ dorm_codes collection ว่าง ──
                // (เกิดจาก Firestore rules เดิมที่ block การเขียน)
                // ตรวจครั้งเดียวต่อ building session เพื่อไม่ให้ query ซ้ำซ้อน
                const dc = merged.dorm_code;
                if (dc && userId && buildingId && syncedDormCodeRef.current !== dc) {
                    syncedDormCodeRef.current = dc;
                    try {
                        // dorm_codes is write-only for clients (rules: read false), so upsert without reading first.
                        // Rules allow it only when the code is new or already ours.
                        await setDoc(doc(db, 'dorm_codes', dc), {
                            uid: userId,
                            building_id: buildingId,
                            dorm_name: merged.bill_customization?.dorm_name || '',
                            due_day: merged.bill_customization?.due_day || 5,
                            updated_at: serverTimestamp(),
                        }, { merge: true });
                    } catch (e) {
                        // ไม่ block การโหลดแอป — log เพื่อ debug เท่านั้น
                        console.warn('[HorCare] dorm_code self-heal failed:', e);
                    }
                }
            } else {
                setDoc(doc(db, userPath, 'data', 'config'), DEFAULT_CONFIG);
                setConfigState(DEFAULT_CONFIG);
            }
            loadedRef.current.config = true;
            settle();
        });

        const roomsRef = collection(db, userPath, 'rooms');
        const roomsQuery = query(roomsRef, orderBy('room_number'));
        const unsubRooms = onSnapshot(roomsQuery, (snap) => {
            // Firestore orders room_number as text (1, 10, 11, 2 …); every screen wants it the way people count (1, 2, … 10).
            const roomList: Room[] = snap.docs
                .map(d => ({ ...d.data(), id: d.id } as Room))
                .sort((a, b) => String(a.room_number ?? '').localeCompare(String(b.room_number ?? ''), 'th', { numeric: true }));
            setRoomsState(roomList);
            loadedRef.current.rooms = true;
            settle();
        });

        const finesRef = collection(db, userPath, 'fines');
        const unsubFines = onSnapshot(finesRef, (snap) => {
            const list: Fine[] = snap.docs.map(d => ({ ...d.data(), id: d.id } as Fine));
            list.sort((a, b) => b.date.localeCompare(a.date));
            setFinesState(list);
            loadedRef.current.fines = true;
            settle();
        }, () => { loadedRef.current.fines = true; settle(); });

        const commonFeesRef = collection(db, userPath, 'common_fees');
        const unsubCommonFees = onSnapshot(commonFeesRef, (snap) => {
            const list: CommonFee[] = snap.docs.map(d => ({ ...d.data(), id: d.id } as CommonFee));
            list.sort((a, b) => a.created_at.localeCompare(b.created_at));
            setCommonFeesState(list);
            loadedRef.current.commonFees = true;
            settle();
        }, () => { loadedRef.current.commonFees = true; settle(); });

        return () => {
            unsubConfig();
            unsubRooms();
            unsubFines();
            unsubCommonFees();
        };
    }, [userPath]); // eslint-disable-line react-hooks/exhaustive-deps -- buildingId/userId captured via userPath

    // Bills — re-subscribe when the building OR the month window changes. Navigating
    // to an older month re-anchors the window silently (no full-screen reload).
    useEffect(() => {
        if (!userPath) return;

        const billsRef = collection(db, userPath, 'bills');
        const billsQuery = query(
            billsRef,
            where('month', '>=', windowStart),
            where('month', '<=', windowEnd),
        );
        const unsubBills = onSnapshot(billsQuery, (snap) => {
            const billList: MonthlyBill[] = snap.docs.map(d => ({ ...d.data(), id: d.id } as MonthlyBill));
            setMonthDocs(billList);
            loadedRef.current.bills = true;
            settle();
        });

        return () => unsubBills();
    }, [userPath, windowStart, windowEnd]);

    // Reprice this month's (and the selected month's) unlocked bills with new rates — readings kept, locked months untouched.
    const repriceOpenBills = useCallback(async (newConfig: DormConfig, roomList: Room[]) => {
        if (!userPath) return;
        const monthsToRecalc = [...new Set([getCurrentMonth(), anchorMonth].filter(Boolean))] as string[];

        for (const month of monthsToRecalc) {
            const billsInMonth = bills.filter(b => b.month === month && !b.is_locked);
            for (const existingBill of billsInMonth) {
                const room = roomList.find(r => r.id === existingBill.room_id);
                if (!room) continue;

                const effectiveRent = rentForRecalc(['semester', 'yearly', 'daily'].includes(room.rent_type) ? 0 : (room.rent_amount ?? newConfig.room_rent), existingBill);
                if (existingBill.rent_only) {
                    const amounts = rentOnlyAmounts(effectiveRent, roomFees(commonFees, room), room, month);
                    await updateDoc(doc(db, userPath, 'bills', existingBill.id), {
                        ...amounts, total_bill: amounts.total_bill + adjustmentsTotal(existingBill), updated_at: new Date().toISOString(),
                    });
                    continue;
                }
                const { electricityRate, waterConfig, electricityConfig } = getEffectiveRates(room, newConfig);

                const calculation = calculateFullBill(
                    existingBill.prev_elec,
                    existingBill.curr_elec,
                    existingBill.prev_water,
                    existingBill.curr_water,
                    newConfig,
                    effectiveRent,
                    room.tenant_count,
                    electricityRate,
                    waterConfig,
                    roomFees(commonFees, room),
                    room.common_fee_overrides,
                    month,
                    electricityConfig
                );

                const updatedBill: Partial<MonthlyBill> = {
                    elec_units: calculation.elec_units,
                    elec_bill: calculation.elec_bill,
                    ...elecFlatFields(calculation, existingBill),
                    water_units: calculation.water_units,
                    water_bill: calculation.water_bill,
                    water_flat_amount: calculation.water_flat_amount,
                    water_excess_units: calculation.water_excess_units,
                    water_excess_amount: calculation.water_excess_amount,
                    room_rent: effectiveRent,
                    common_fee: calculation.common_fee,
                    applied_common_fees: calculation.applied_common_fees,
                    total_bill: calculation.total_bill + adjustmentsTotal(existingBill),
                    updated_at: new Date().toISOString()
                };

                await updateDoc(doc(db, userPath, 'bills', existingBill.id), updatedBill);
            }
        }
    }, [userPath, bills, commonFees, anchorMonth]);

    // Save config
    const saveConfig = useCallback(async (newConfig: DormConfig) => {
        if (!userPath || !userId || !buildingId) return;
        await setDoc(doc(db, userPath, 'data', 'config'), newConfig);

        // Only the names of the changed settings are logged — values can be large
        // (logo base64) or sensitive (portal PIN).
        const changedKeys = (Object.keys(newConfig) as (keyof DormConfig)[])
            .filter(k => JSON.stringify(newConfig[k]) !== JSON.stringify(config[k]));
        if (changedKeys.length > 0) {
            logActivity({
                action: 'UPDATE', resourceType: 'config', resourceId: 'config',
                resourceLabel: 'Property settings', note: `changed: ${changedKeys.join(', ')}`,
            });
        }

        // Sync dorm logo to building document
        try {
            const logo = newConfig.bill_customization?.dorm_logo;
            await updateDoc(doc(db, `users/${userId}/buildings`, buildingId), {
                logo: logo || null
            });
        } catch (err) {
            console.warn('Could not sync logo to building document:', err);
        }

        // Recalculate all unlocked bills for the current UI month and calendar month
        // to reflect the new global settings
        await repriceOpenBills(newConfig, rooms);

        // Sync dorm_code lookup table so LINE webhook can find this building
        if (newConfig.dorm_code) {
            try {
                await setDoc(doc(db, 'dorm_codes', newConfig.dorm_code), {
                    uid: userId,
                    building_id: buildingId,
                    dorm_name: newConfig.bill_customization?.dorm_name || '',
                    due_day: newConfig.bill_customization?.due_day || 5,
                    updated_at: serverTimestamp()
                });
            } catch (e) {
                console.error('Failed to sync dorm_code lookup table:', e);
                throw e; // re-throw ให้ UI แสดง error ได้
            }
        }
    }, [userPath, userId, buildingId, rooms, config, repriceOpenBills]);

    /**
     * Rates and per-room billing modes set on the meter page: saved by /api/rates (which checks who may, housekeepers
     * included, and writes the audit log), then this month's open bills are repriced here as saveConfig does.
     */
    const saveRates = useCallback(async (
        rates: Pick<Partial<DormConfig>, 'electricity_rate' | 'electricity_config' | 'water_config' | 'commercial_water_config'>,
        roomModes: { room_id: string; elec_mode: Room['elec_mode']; water_mode: Room['water_mode'] }[] = [],
    ) => {
        if (!userId || !buildingId) return;
        await apiPost('rates', { action: 'save', owner_uid: userId, building_id: buildingId, rates, room_modes: roomModes });
        const newConfig: DormConfig = { ...config, ...rates };
        const modeOf = new Map(roomModes.map(m => [m.room_id, m]));
        const newRooms = rooms.map(r => {
            const m = modeOf.get(r.id);
            return m ? { ...r, elec_mode: m.elec_mode ?? null, water_mode: m.water_mode ?? null } : r;
        });
        // the rates are saved at this point; a bill that cannot be repriced is reported, not a failed save
        try {
            await repriceOpenBills(newConfig, newRooms);
            return { repriced: true };
        } catch (err) {
            console.error('Repricing open bills after a rate change failed:', err);
            return { repriced: false };
        }
    }, [userId, buildingId, config, rooms, repriceOpenBills]);

    // Room operations — created through /api/inventory, which checks the plan's room limit (api/_inventory.ts)
    const createRooms = useCallback(async (docs: Partial<Room>[]): Promise<string[]> => {
        if (!userId || !buildingId) throw new Error('no_property');
        try {
            const r = await apiPost<{ created: number; ids: string[] }>('inventory', {
                action: 'room_create', owner_uid: userId, building_id: buildingId,
                rooms: JSON.parse(JSON.stringify(docs)) as Partial<Room>[], // Firestore refuses undefined
            });
            return r.ids;
        } catch (err) {
            if (err instanceof ApiError && err.code === 'duplicate_room_numbers') {
                const e = new Error('duplicate_room_numbers') as Error & { duplicates?: string[] };
                e.duplicates = Array.isArray(err.data.duplicates) ? err.data.duplicates as string[] : [];
                throw e;
            }
            throw err;
        }
    }, [userId, buildingId]);

    const newRoomDefaults = useCallback((): Omit<Room, 'id' | 'room_number'> => ({
        room_type: config.building_type === 'commercial' ? 'commercial' : 'dormitory',
        current_meter_elec: 0,
        current_meter_water: 0,
        is_active: true,
        rent_amount: config.room_rent,
        rent_type: defaultRentType(config.building_type, config.market_config?.default_rent_cycle),
    }), [config.room_rent, config.building_type, config.market_config?.default_rent_cycle]);

    /** One room. A refusal (the plan's room limit, a lost connection) is shown here; returns undefined then. */
    /** `extra`: what the room gets from where it was added, e.g. the building (ตึก) the owner is looking at. */
    const addRoom = useCallback(async (roomNumber: string, extra: Partial<Room> = {}) => {
        if (!userPath) return;
        try {
            const [roomId] = await createRooms([{ ...newRoomDefaults(), ...extra, room_number: roomNumber }]);
            const newRoom: Room = { ...newRoomDefaults(), ...extra, id: roomId, room_number: roomNumber };
            logActivity({
                action: 'CREATE', resourceType: 'room', resourceId: roomId,
                resourceLabel: `Room ${roomNumber}`, after: { room_number: roomNumber, rent_amount: newRoom.rent_amount },
            });
            return newRoom;
        } catch (err) {
            toast.error((err as Error).message === 'duplicate_room_numbers' ? `ห้อง ${roomNumber} มีอยู่แล้ว` : `เพิ่มห้องไม่สำเร็จ: ${(err as Error).message}`);
            return undefined;
        }
    }, [userPath, createRooms, newRoomDefaults]);

    /**
     * Create many rooms. Rejects (creating nothing) if any room number already exists in this property or repeats
     * inside the request, or if they would pass the plan's room limit (ApiError 'room_limit', with the message).
     */
    const addRoomsBulk = useCallback(async (inputs: Partial<Room>[]): Promise<{ created: number; ids: string[] }> => {
        if (!userPath) throw new Error('no_property');
        if (inputs.length === 0) return { created: 0, ids: [] };
        if (inputs.length > MAX_BULK_ROOMS) throw new Error('too_many');

        const dupes = findDuplicates(
            inputs.map(i => String(i.room_number ?? '')),
            rooms.map(r => r.room_number),
        );
        if (dupes.length > 0) {
            const err = new Error('duplicate_room_numbers') as Error & { duplicates?: string[] };
            err.duplicates = dupes;
            throw err;
        }

        const docs = inputs.map(input => ({ ...newRoomDefaults(), ...input, room_number: String(input.room_number).trim() }));
        const ids = await createRooms(docs);

        logActivity({
            action: 'CREATE', resourceType: 'room', resourceId: null,
            resourceLabel: `${docs.length} rooms (${docs[0].room_number} – ${docs[docs.length - 1].room_number})`,
            after: { count: docs.length, first: docs[0].room_number, last: docs[docs.length - 1].room_number },
            note: 'bulk create',
        });
        return { created: ids.length, ids };
    }, [userPath, rooms, createRooms, newRoomDefaults]);

    const updateRoom = useCallback(async (roomId: string, updates: Partial<Room>) => {
        if (!userPath) return;

        // 1. Update the room
        await updateDoc(doc(db, userPath, 'rooms', roomId), updates);

        const roomDiff = diffFields(rooms.find(r => r.id === roomId), updates);
        if (roomDiff) {
            logActivity({
                action: 'UPDATE',
                // Meter edits get their own resource type so they are easy to filter.
                resourceType: 'current_meter_elec' in updates || 'current_meter_water' in updates ? 'meter' : 'room',
                resourceId: roomId,
                resourceLabel: `Room ${rooms.find(r => r.id === roomId)?.room_number ?? roomId}`,
                before: roomDiff.before, after: roomDiff.after,
            });
        }

        // 2. Recalculate this room's bills for the months the owner can be working
        // in: the current calendar month AND the month selected in the UI. Meter
        // readings are kept from the bill snapshot — only the amounts are repriced
        // with the new room settings. Locked (closed) months are never touched.
        const currentRoom = rooms.find(r => r.id === roomId);
        if (!currentRoom) return;

        const newRoom = { ...currentRoom, ...updates };

        const effectiveRent = ['semester', 'yearly', 'daily'].includes(newRoom.rent_type) ? 0 : (newRoom.rent_amount ?? config.room_rent);
        const { electricityRate, waterConfig, electricityConfig } = getEffectiveRates(newRoom, config);

        const monthsToRecalc = [...new Set([getCurrentMonth(), anchorMonth].filter(Boolean))] as string[];

        for (const month of monthsToRecalc) {
            // a vacant room's reading has no amounts to reprice
            const existingBill = bills.find(b => b.room_id === roomId && b.month === month);
            if (!existingBill || existingBill.is_locked) continue;

            // Use meter readings from the existing bill (snapshot)
            const billRent = rentForRecalc(effectiveRent, existingBill);
            if (existingBill.rent_only) {
                const amounts = rentOnlyAmounts(billRent, roomFees(commonFees, newRoom), newRoom, month);
                await updateDoc(doc(db, userPath, 'bills', existingBill.id), {
                    ...amounts, total_bill: amounts.total_bill + adjustmentsTotal(existingBill), tenant_count: newRoom.tenant_count || 1, updated_at: new Date().toISOString(),
                });
                continue;
            }
            const calculation = calculateFullBill(
                existingBill.prev_elec,
                existingBill.curr_elec,
                existingBill.prev_water,
                existingBill.curr_water,
                config,
                billRent,
                newRoom.tenant_count,
                electricityRate,
                waterConfig,
                roomFees(commonFees, newRoom),
                newRoom.common_fee_overrides,
                month,
                electricityConfig
            );

            const updatedBill: Partial<MonthlyBill> = {
                elec_units: calculation.elec_units,
                elec_bill: calculation.elec_bill,
                ...elecFlatFields(calculation, existingBill),
                water_units: calculation.water_units,
                water_bill: calculation.water_bill,
                water_flat_amount: calculation.water_flat_amount,
                water_excess_units: calculation.water_excess_units,
                water_excess_amount: calculation.water_excess_amount,
                room_rent: billRent,
                common_fee: calculation.common_fee,
                applied_common_fees: calculation.applied_common_fees,
                total_bill: calculation.total_bill + adjustmentsTotal(existingBill),
                tenant_count: newRoom.tenant_count || 1, // Update snapshot of tenant count
                updated_at: new Date().toISOString()
            };

            await updateDoc(doc(db, userPath, 'bills', existingBill.id), updatedBill);
        }
    }, [userPath, bills, rooms, config, commonFees, anchorMonth]);

    const deleteRoom = useCallback(async (roomId: string) => {
        if (!userPath) return;
        const existing = rooms.find(r => r.id === roomId);
        await deleteDoc(doc(db, userPath, 'rooms', roomId));
        logActivity({
            action: 'DELETE', resourceType: 'room', resourceId: roomId,
            resourceLabel: `Room ${existing?.room_number ?? roomId}`,
            before: existing ? { room_number: existing.room_number, rent_amount: existing.rent_amount } : null,
        });
    }, [userPath, rooms]);

    const deleteBill = useCallback(async (billId: string) => {
        if (!userPath) return;
        await deleteDoc(doc(db, userPath, 'bills', billId));
    }, [userPath]);

    /**
     * Rent-only bills (Summary → ออกบิลค่าเช่า): rent + the room's fees, no meter lines, for rooms with no bill this month.
     * Re-reads every bill inside the transaction, so a room that got a bill meanwhile (meter recording) is skipped.
     */
    const createRentBills = useCallback(async (
        items: { room: Room; rent: number; prorate?: MonthlyBill['rent_prorate'] }[], month: string,
    ): Promise<{ created: number; skipped: number }> => {
        if (!userPath) return { created: 0, skipped: 0 };
        let created = 0, skipped = 0;
        for (let i = 0; i < items.length; i += 100) {
            const chunk = items.slice(i, i + 100);
            await runTransaction(db, async tx => {
                const refs = chunk.map(it => doc(db, userPath, 'bills', `bill_${it.room.id}_${month}`));
                const snaps = await Promise.all(refs.map(r => tx.get(r)));
                const now = new Date().toISOString();
                chunk.forEach((it, j) => {
                    if (snaps[j].exists()) { skipped++; return; }
                    const prev = monthDocs.filter(b => b.room_id === it.room.id && b.month < month).sort((a, b) => b.month.localeCompare(a.month))[0];
                    const elec = prev?.curr_elec ?? it.room.current_meter_elec ?? 0;
                    const water = prev?.curr_water ?? it.room.current_meter_water ?? 0;
                    const bill: MonthlyBill = {
                        id: refs[j].id, room_id: it.room.id, room_number: it.room.room_number, month,
                        prev_elec: elec, curr_elec: elec, prev_water: water, curr_water: water,
                        ...rentOnlyAmounts(it.rent, roomFees(commonFees, it.room), it.room, month),
                        ...(it.prorate ? { rent_prorate: it.prorate } : {}),
                        tenant_count: it.room.tenant_count ?? 1,
                        rent_only: true, is_saved: true, is_locked: false, is_notified: false, created_at: now, updated_at: now,
                    };
                    tx.set(refs[j], JSON.parse(JSON.stringify(bill)));
                    created++;
                });
            });
        }
        if (created) {
            logActivity({ action: 'CREATE', resourceType: 'bill', resourceId: null, resourceLabel: `${created} rent bills ${month}`, note: 'rent-only bills issued' });
        }
        return { created, skipped };
    }, [userPath, monthDocs, commonFees]);

    /**
     * Extra charges / discounts and the note on one bill (Summary → แก้ไขบิล). The total is re-based on the server copy
     * inside a transaction, so a meter re-save in between is never overwritten; a closed or paid bill is refused.
     */
    const updateBillExtras = useCallback(async (billId: string, adjustments: BillAdjustment[], note: string, dueDate?: string | null) => {
        if (!userPath) return;
        const ref = doc(db, userPath, 'bills', billId);
        const before = await runTransaction(db, async tx => {
            const snap = await tx.get(ref);
            if (!snap.exists()) throw new Error('bill_not_found');
            const cur = snap.data() as MonthlyBill;
            if (cur.is_locked) throw new Error('bill_locked');
            if (isReadingOnly(cur)) throw new Error('reading_only');
            if (cur.payment_status === 'paid' || cur.payment_status === 'pending') throw new Error('bill_paid');
            const base = (Number(cur.total_bill) || 0) - adjustmentsTotal(cur);
            const total = Math.round((base + adjustments.reduce((sum, a) => sum + a.amount, 0)) * 100) / 100;
            // dueDate: a day sets this bill's own due date, null goes back to the calculated one, undefined leaves it
            // (written only when it changes, so an edit that leaves the date alone touches the same fields as before)
            const dueChanged = dueDate !== undefined && (dueDate ?? null) !== (cur.due_date ?? null);
            tx.update(ref, { adjustments, bill_note: note, total_bill: total, updated_at: new Date().toISOString(), ...(dueChanged ? { due_date: dueDate } : {}) });
            return cur;
        });
        logActivity({
            action: 'UPDATE', resourceType: 'bill', resourceId: billId,
            resourceLabel: `Room ${before.room_number} ${before.month}`,
            before: { total_bill: before.total_bill, adjustments: before.adjustments ?? [] },
            after: { adjustments },
            note: 'bill extras edited',
        });
    }, [userPath]);

    /**
     * One bill's own invoice header (แก้ไขบิล → หัวใบแจ้งหนี้). Wording only — no amount changes — so a paid bill may
     * still have its header fixed; a closed month's bill keeps what was sent. null clears it (back to the template).
     */
    const updateBillHeader = useCallback(async (billId: string, header: InvoiceHeader | null) => {
        if (!userPath) return;
        const ref = doc(db, userPath, 'bills', billId);
        const clean = cleanInvoiceHeader(header) ?? null;
        await runTransaction(db, async tx => {
            const snap = await tx.get(ref);
            if (!snap.exists()) throw new Error('bill_not_found');
            if ((snap.data() as MonthlyBill).is_locked) throw new Error('bill_locked');
            tx.update(ref, { invoice_header: clean, updated_at: new Date().toISOString() });
        });
        logActivity({ action: 'UPDATE', resourceType: 'bill', resourceId: billId, resourceLabel: `Bill ${billId}`, after: { invoice_header: clean }, note: 'invoice header edited' });
    }, [userPath]);

    // Partial update of payment fields (manual confirm / undo from PaymentsPage)
    const updateBillPayment = useCallback(async (billId: string, fields: Partial<MonthlyBill>) => {
        if (!userPath) return;
        await updateDoc(doc(db, userPath, 'bills', billId), fields);

        const bill = bills.find(b => b.id === billId);
        const pick = (b: Partial<MonthlyBill> | undefined) => b && ({
            payment_status: b.payment_status, payment_method: b.payment_method,
            paid_amount: b.paid_amount, paid_at: b.paid_at,
        });
        logActivity({
            action: 'PAYMENT_MODIFY', resourceType: 'payment', resourceId: billId,
            resourceLabel: `Room ${bill?.room_number ?? ''} ${bill?.month ?? ''}`.trim(),
            before: pick(bill), after: pick({ ...bill, ...fields }),
        });
    }, [userPath, bills]);

    // Bill operations
    const saveBill = useCallback(async (bill: MonthlyBill) => {
        if (!userPath) return bill;
        const billRef = doc(db, userPath, 'bills', bill.id);
        const nextMonth = getNextMonth(bill.month);
        const nextMonthBill = monthDocs.find(b => b.room_id === bill.room_id && b.month === nextMonth);
        const nextRef = nextMonthBill ? doc(db, userPath, 'bills', nextMonthBill.id) : null;
        const room = rooms.find(r => r.id === bill.room_id);

        // One transaction for the bill, the room's meters and next month's opening readings, re-reading the lock
        // flags from the server: a closed month is never changed, even from a screen that has not refreshed yet.
        const previous = await runTransaction(db, async tx => {
            const curSnap = await tx.get(billRef);
            const nextSnap = nextRef ? await tx.get(nextRef) : null;
            const cur = curSnap.exists() ? (curSnap.data() as MonthlyBill) : undefined;
            if (cur?.is_locked) throw new Error('bill_locked');
            // a vacant room's reading never replaces a bill already made (maybe sent, maybe paid): that is the owner's step
            // on the billing screen (/api/room-tenancy to_reading)
            if (isReadingOnly(bill) && cur && isBilled(cur)) throw new Error('bill_exists');

            // merge keeps what the meter screen does not own (payment, slip, reminder fields, charges added by hand)
            // and the creation time; the total it sends has no hand-added charges, so those are counted back in
            const metered = cur?.rent_only ? { ...bill, rent_only: false } : bill; // recording the meters turns a rent-only bill into a normal one
            const withExtras = metered.adjustments ? metered : { ...metered, total_bill: metered.total_bill + adjustmentsTotal(cur) };
            // a bill made from a reading is issued now: its due date counts from today, not from the day the meter was read
            const issuedAt = cur && isReadingOnly(cur) === isReadingOnly(bill) ? cur.created_at ?? bill.created_at : bill.created_at;
            // billed at the full rent now: a "part of the month" note left from the bill before would contradict it, and
            // the next recalculation would go by it
            const wholeMonth = cur?.rent_prorate && !bill.rent_prorate ? { rent_prorate: deleteField() } : {};
            tx.set(billRef, { ...withExtras, created_at: issuedAt, ...wholeMonth }, { merge: true });
            tx.update(doc(db, userPath, 'rooms', bill.room_id), {
                current_meter_elec: bill.curr_elec,
                current_meter_water: bill.curr_water
            });

            // Next month's bill starts from these readings — unless that month is already closed: its total
            // has gone out to the tenant and into the books, so it stays as issued.
            const next = nextSnap?.exists() ? ({ ...nextSnap.data(), id: nextSnap.id } as MonthlyBill) : null;
            if (next && !next.is_locked && room) {
                tx.update(nextRef!, nextBillPatch(bill, next, room, nextMonth, config, commonFees));
            }
            return cur;
        });

        // Meter readings: log only when a reading actually changed (e.g. "Room 305 Meter 1,245 → 1,285").
        if (!previous || previous.curr_elec !== bill.curr_elec || previous.curr_water !== bill.curr_water) {
            logActivity({
                action: previous ? 'UPDATE' : 'CREATE', resourceType: 'meter', resourceId: bill.id,
                resourceLabel: `Room ${bill.room_number} ${bill.month}`,
                ...(isReadingOnly(bill) ? { note: 'ห้องว่าง: จดเลขอย่างเดียว ไม่มีบิล' } : {}),
                before: previous ? { curr_elec: previous.curr_elec, curr_water: previous.curr_water } : null,
                after: { curr_elec: bill.curr_elec, curr_water: bill.curr_water },
            });
        }

        if (previous && isReadingOnly(previous) !== isReadingOnly(bill)) {
            logActivity({
                action: 'CREATE', resourceType: 'bill', resourceId: bill.id, resourceLabel: `Room ${bill.room_number} ${bill.month}`,
                after: { total_bill: bill.total_bill }, note: 'ออกบิลจากเลขมิเตอร์ที่จดไว้ตอนห้องว่าง',
            });
        }

        return bill;
    }, [userPath, monthDocs, rooms, config, commonFees]);


    /** The room's document of the month: its bill, or a vacant room's reading. */
    const getBillForRoom = useCallback((roomId: string, month: string): MonthlyBill | undefined => {
        return monthDocs.find(b => b.room_id === roomId && b.month === month);
    }, [monthDocs]);

    const getBillsForMonth = useCallback((month: string): MonthlyBill[] => {
        return bills.filter(b => b.month === month);
    }, [bills]);

    const getPreviousBill = useCallback((roomId: string, currentMonth: string): MonthlyBill | undefined => {
        const roomBills = monthDocs
            .filter(b => b.room_id === roomId && b.month < currentMonth)
            .sort((a, b) => b.month.localeCompare(a.month));
        return roomBills[0];
    }, [monthDocs]);

    // Close month
    const closeMonth = useCallback(async (month: string) => {
        if (!userPath) return;
        const monthBills = monthDocs.filter(b => b.month === month);

        // Lock all bills for this month
        const lockPromises = monthBills.map(bill =>
            updateDoc(doc(db, userPath, 'bills', bill.id), { is_locked: true })
        );

        // Update room meters
        const meterPromises = rooms.map(room => {
            const bill = monthBills.find(b => b.room_id === room.id);
            if (bill) {
                return updateDoc(doc(db, userPath, 'rooms', room.id), {
                    current_meter_elec: bill.curr_elec,
                    current_meter_water: bill.curr_water
                });
            }
            return Promise.resolve();
        });

        await Promise.all([...lockPromises, ...meterPromises]);
    }, [userPath, monthDocs, rooms]);

    // Unlock month
    const unlockMonth = useCallback(async (month: string) => {
        if (!userPath) return;
        const monthBills = monthDocs.filter(b => b.month === month);

        // Unlock all bills for this month
        const unlockPromises = monthBills.map(bill =>
            updateDoc(doc(db, userPath, 'bills', bill.id), { is_locked: false })
        );

        await Promise.all(unlockPromises);
    }, [userPath, monthDocs]);

    // Stats
    const getMonthStats = useCallback((month: string = getCurrentMonth()) => monthStatsOf(rooms, monthDocs, month), [monthDocs, rooms]);

    // Admin functions
    const getAllUsers = useCallback(async () => {
        const usersRef = collection(db, 'users');
        // Fetch all and sort client-side to avoid index requirement
        const snap = await import('firebase/firestore').then(m => m.getDocs(usersRef));
        return snap.docs
            .map(d => d.data() as UserProfile)
            .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());
    }, []);

    const updateUserLicense = useCallback(async (targetUid: string, updates: Partial<UserProfile>) => {
        await updateDoc(doc(db, 'users', targetUid), updates);
    }, []);

    // ── Fines CRUD ──────────────────────────────────────────────────────────────
    const addFine = useCallback(async (data: Omit<Fine, 'id' | 'created_at'>) => {
        if (!userPath) return;
        const now = new Date().toISOString();
        await addDoc(collection(db, userPath, 'fines'), { ...data, created_at: now });
    }, [userPath]);

    const updateFine = useCallback(async (fineId: string, updates: Partial<Fine>) => {
        if (!userPath) return;
        await updateDoc(doc(db, userPath, 'fines', fineId), { ...updates, updated_at: new Date().toISOString() });
    }, [userPath]);

    const deleteFine = useCallback(async (fineId: string) => {
        if (!userPath) return;
        await deleteDoc(doc(db, userPath, 'fines', fineId));
    }, [userPath]);

    // ── Common Fees CRUD ────────────────────────────────────────────────────────
    const addCommonFee = useCallback(async (data: Omit<CommonFee, 'id' | 'created_at'>) => {
        if (!userPath) return;
        const now = new Date().toISOString();
        await addDoc(collection(db, userPath, 'common_fees'), { ...data, created_at: now });
    }, [userPath]);

    const updateCommonFee = useCallback(async (feeId: string, updates: Partial<CommonFee>) => {
        if (!userPath) return;
        await updateDoc(doc(db, userPath, 'common_fees', feeId), { ...updates, updated_at: new Date().toISOString() });
    }, [userPath]);

    const deleteCommonFee = useCallback(async (feeId: string) => {
        if (!userPath) return;
        await deleteDoc(doc(db, userPath, 'common_fees', feeId));
    }, [userPath]);

    return {
        config,
        rooms,
        bills,
        readings,
        fines,
        commonFees,
        loading,
        saveConfig,
        saveRates,
        addRoom,
        addRoomsBulk,
        updateRoom,
        deleteRoom,
        saveBill,
        deleteBill,
        updateBillPayment,
        updateBillExtras,
        updateBillHeader,
        createRentBills,
        getBillForRoom,
        getBillsForMonth,
        getPreviousBill,
        closeMonth,
        unlockMonth,
        getMonthStats,
        getAllUsers,
        updateUserLicense,
        addFine,
        updateFine,
        deleteFine,
        addCommonFee,
        updateCommonFee,
        deleteCommonFee,
    };
}
