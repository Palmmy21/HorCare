import { useState, useEffect, useCallback, useRef } from 'react';
import {
    collection, doc, updateDoc, deleteDoc,
    onSnapshot, query, orderBy, getDoc
} from 'firebase/firestore';
import { db } from '../firebase/config';
import { apiPost } from '../utils/api';
import type { Building, DormConfig } from '../types';

/** `allowMigration` is true only for the owner: staff must never create or move data in the owner's account. */
export function useBuildings(userId: string | null, allowMigration: boolean = true) {
    const [buildings, setBuildings] = useState<Building[]>([]);
    const [loading, setLoading] = useState(true);
    const [migrating] = useState(false);
    // whose buildings `buildings` holds: after switching accounts the previous list is never shown, not even for a moment
    const [loadedFor, setLoadedFor] = useState<string | null>(null);
    const migratedRef = useRef(false);

    useEffect(() => {
        if (!userId) { setLoading(false); return; } // eslint-disable-line react-hooks/set-state-in-effect

        const buildingsRef = collection(db, `users/${userId}/buildings`);
        const q = query(buildingsRef, orderBy('order'));

        const unsub = onSnapshot(q, async (snap) => {
            const list = snap.docs.map(d => ({ ...d.data(), id: d.id } as Building));
            setBuildings(list);
            setLoadedFor(userId);

            // If any building is missing a logo, check if its config has bill_customization.dorm_logo
            const missingLogo = list.some(b => !b.logo);
            if (missingLogo) {
                Promise.all(list.map(async (b) => {
                    if (b.logo) return b;
                    try {
                        const cfgSnap = await getDoc(doc(db, `users/${userId}/buildings/${b.id}/data/config`));
                        if (cfgSnap.exists()) {
                            const cfgLogo = cfgSnap.data()?.bill_customization?.dorm_logo;
                            if (cfgLogo) {
                                updateDoc(doc(db, `users/${userId}/buildings/${b.id}`), { logo: cfgLogo }).catch(() => {});
                                return { ...b, logo: cfgLogo };
                            }
                        }
                    } catch {
                        // ignore network or permission error
                    }
                    return b;
                })).then((enriched) => {
                    if (enriched.some((b, i) => b.logo !== list[i].logo)) {
                        setBuildings(enriched);
                    }
                });
            }

            // First load: if no buildings exist, check for legacy data and migrate
            if (allowMigration && !migratedRef.current && snap.empty) {
                migratedRef.current = true;
                try {
                    await migrateLegacyData(userId);
                } catch (err) {
                    console.error('Migration failed (deploy Firestore rules and reload):', err);
                }
            }

            setLoading(false);
        });

        return () => unsub();
    }, [userId, allowMigration]);

    /**
     * A new property, created through /api/inventory, which checks the plan's branch limit (api/_inventory.ts).
     * The refusal (ApiError 'building_limit', with a message to show) is thrown to the caller.
     */
    const addBuilding = useCallback(async (name: string, initialConfig?: Partial<DormConfig>): Promise<Building | undefined> => {
        if (!userId) return;
        const configData: DormConfig = {
            building_type: initialConfig?.building_type || 'dormitory',
            electricity_rate: initialConfig?.electricity_rate ?? 8,
            water_config: initialConfig?.water_config || { type: 'normal', unit_rate: 18 },
            room_rent: initialConfig?.room_rent ?? 3500,
            bill_customization: {
                dorm_name: name.trim(),
                dorm_address: '',
                dorm_phone: '',
                footer_text: 'กรุณาชำระภายในวันที่กำหนด ขอบคุณครับ',
                due_day: initialConfig?.bill_customization?.due_day ?? 5,
                default_language: initialConfig?.bill_customization?.default_language || 'th',
                bilingual_mode: false,
                secondary_language: 'en',
            },
        };
        const r = await apiPost<{ building: Building }>('inventory', {
            action: 'building_create', owner_uid: userId, name: name.trim(), config: JSON.parse(JSON.stringify(configData)),
        });
        return r.building;
    }, [userId]);

    const renameBuilding = useCallback(async (buildingId: string, name: string) => {
        if (!userId) return;
        await updateDoc(doc(db, `users/${userId}/buildings`, buildingId), { name: name.trim() });
    }, [userId]);

    const deleteBuilding = useCallback(async (buildingId: string) => {
        if (!userId) return;
        await deleteDoc(doc(db, `users/${userId}/buildings`, buildingId));
    }, [userId]);

    const current = loadedFor === userId;
    return { buildings: current ? buildings : [], loading: userId ? loading || !current : false, migrating, addBuilding, renameBuilding, deleteBuilding };
}

/**
 * The account's first property, made on the server (api/_inventory.ts first_building): the old single-property data
 * (users/{uid}/rooms, bills, data/config) is moved under it when there is any. Does nothing once a property exists.
 */
async function migrateLegacyData(userId: string) {
    await apiPost('inventory', { action: 'first_building', owner_uid: userId });
}
