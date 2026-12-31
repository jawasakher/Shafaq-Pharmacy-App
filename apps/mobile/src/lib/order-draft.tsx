import type { PrescriptionAsset } from '@/services/prescriptions';
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { readAccountRecord, writeAccountRecord } from './account-storage';

export type OrderPharmacy = { id: string; name: string; address: string; operationalStatus: string };
export type DraftSubmission = { key: string; payloadHash: string };
export type DraftLocation = { latitude: string; longitude: string };
type Snapshot = { medicines: string[]; pharmacy?: OrderPharmacy; prescriptionExpected: boolean; deliveryAddress: string; location?: DraftLocation; submission?: DraftSubmission };
const empty = (): Snapshot => ({ medicines: [], deliveryAddress: '', prescriptionExpected: false });

function useDraftState(userId: string | undefined) {
    const [snapshot, setSnapshot] = useState<Snapshot>(empty);
    const current = useRef(snapshot);
    const [prescriptionAsset, setAsset] = useState<PrescriptionAsset>();
    const [isRestoring, setRestoring] = useState(Boolean(userId));
    const [persistenceError, setPersistenceError] = useState(false);
    const writes = useRef<Promise<void>>(Promise.resolve());
    useEffect(() => {
        let active = true;
        if (!userId) return;
        void readAccountRecord<Snapshot>('draft', userId).then(saved => {
            if (!active) return;
            if (saved && Array.isArray(saved.medicines) && typeof saved.deliveryAddress === 'string') {
                current.current = { ...empty(), ...saved };
                setSnapshot(current.current);
            }
        }).catch(() => { if (active) setPersistenceError(true); }).finally(() => { if (active) setRestoring(false); });
        return () => { active = false; };
    }, [userId]);
    function persist(next: Snapshot) {
        if (!userId) return Promise.reject(new Error('لا توجد جلسة مؤكدة'));
        const task = writes.current.catch(() => undefined).then(() => writeAccountRecord('draft', next, userId));
        writes.current = task;
        void task.then(() => setPersistenceError(false), () => setPersistenceError(true));
        return task;
    }
    function change(next: Partial<Snapshot>) {
        if (!userId || isRestoring) return;
        current.current = { ...current.current, ...next };
        setSnapshot(current.current);
        void persist(current.current).catch(() => undefined);
    }
    function setMedicines(value: string[] | ((prev:string[])=>string[])) { change({medicines: typeof value === 'function' ? value(current.current.medicines) : value}); }
    function setPharmacy(value: OrderPharmacy | undefined) { change({pharmacy:value}); }
    function setDeliveryAddress(value: string) { change({deliveryAddress:value}); }
    function setLocation(value: DraftLocation | undefined) { change({location:value}); }
    function setPrescriptionAsset(asset: PrescriptionAsset | undefined) {
        if (isRestoring) return;
        setAsset(asset);
        change({prescriptionExpected:Boolean(asset)});
    }
    async function setSubmission(value: DraftSubmission | undefined) {
        if (isRestoring || !userId) throw new Error('لم تكتمل استعادة المسودة');
        const next = { ...current.current, submission:value };
        // Persist the key before a network write. A storage error must block submission.
        await persist(next);
        current.current = next; setSnapshot(next);
    }
    async function clearDraft() {
        if (!userId) throw new Error('لا توجد جلسة مؤكدة');
        await persist(empty());
        current.current = empty(); setSnapshot(current.current); setAsset(undefined);
    }
    return { ...snapshot, setMedicines, setPharmacy, setDeliveryAddress, setLocation, prescriptionAsset, setPrescriptionAsset, setSubmission, clearDraft, isRestoring, persistenceError };
}
const OrderDraftContext = createContext<ReturnType<typeof useDraftState> | null>(null);

export function OrderDraftProvider({ children, userId }: { children: ReactNode; userId?: string }) {
    const draft = useDraftState(userId);
    return <OrderDraftContext.Provider value={draft}>{children}</OrderDraftContext.Provider>;
}
export function useOrderDraft() {
    const draft = useContext(OrderDraftContext);
    if (!draft) throw new Error('OrderDraftProvider is required');
    return draft;
}
