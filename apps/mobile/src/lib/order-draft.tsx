import { releasePrescriptionPickerCache, type PrescriptionAsset } from '@/services/prescriptions';
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { validateCatalogSelections, type DraftCatalogSelection } from '@/services/catalog-contract';
import { readAccountRecord, writeAccountRecord } from './account-storage';

export type OrderPharmacy = { id: string; name: string; address: string; operationalStatus: string };
export type DraftSubmission = { key: string; payloadHash: string };
export type DraftLocation = { latitude: string; longitude: string };
type Snapshot = { medicines: string[]; catalogSelections?: (DraftCatalogSelection | null)[]; pharmacy?: OrderPharmacy; prescriptionExpected: boolean; deliveryAddress: string; location?: DraftLocation; submission?: DraftSubmission };
const empty = (): Snapshot => ({ medicines: [], deliveryAddress: '', prescriptionExpected: false });

function useDraftState(userId: string | undefined) {
    const [snapshot, setSnapshot] = useState<Snapshot>(empty);
    const current = useRef(snapshot);
    const [prescriptionAsset, setAsset] = useState<PrescriptionAsset>();
    const assetRef=useRef<PrescriptionAsset | undefined>(undefined);
    useEffect(()=>()=>{void releasePrescriptionPickerCache(assetRef.current);},[]);
    const [isRestoring, setRestoring] = useState(Boolean(userId));
    const [persistenceError, setPersistenceError] = useState(false);
    const [restoreFailed,setRestoreFailed]=useState(false);
    const writes = useRef<Promise<void>>(Promise.resolve());
    const finalizing = useRef(false);
    useEffect(() => {
        let active = true;
        if (!userId) return;
        void readAccountRecord<Snapshot>('draft', userId).then(saved => {
            if (!active) return;
            if (saved) {
                if (!Array.isArray(saved.medicines) || !saved.medicines.every(item=>typeof item==='string') || !validateCatalogSelections(saved.medicines, saved.catalogSelections) || typeof saved.deliveryAddress !== 'string' || typeof saved.prescriptionExpected !== 'boolean' || (saved.submission && (!/^[A-Za-z0-9._:-]{1,128}$/.test(saved.submission.key) || !/^[a-f0-9]{64}$/i.test(saved.submission.payloadHash)))) {
                    setRestoreFailed(true);setPersistenceError(true);return;
                }
                current.current = { ...empty(), ...saved };
                setSnapshot(current.current);
            }
        }).catch(() => { if (active) {setPersistenceError(true);setRestoreFailed(true);} }).finally(() => { if (active) setRestoring(false); });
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
        if (!userId || isRestoring || restoreFailed || finalizing.current) return;
        current.current = { ...current.current, ...next };
        setSnapshot(current.current);
        void persist(current.current).catch(() => undefined);
    }
    function addMedicine(name: string, selected: DraftCatalogSelection | null = null) {
        if (current.current.submission || (selected && selected.name !== name)) return;
        const medicines = current.current.medicines;
        change({ medicines: [...medicines, name], catalogSelections: [...(current.current.catalogSelections ?? medicines.map(() => null)), selected] });
    }
    function removeMedicine(index: number) {
        if (current.current.submission) return;
        const medicines = current.current.medicines;
        change({ medicines: medicines.filter((_, i) => i !== index), catalogSelections: (current.current.catalogSelections ?? medicines.map(() => null)).filter((_, i) => i !== index) });
    }
    function setPharmacy(value: OrderPharmacy | undefined) { change({pharmacy:value}); }
    function setDeliveryAddress(value: string) { change({deliveryAddress:value}); }
    function setLocation(value: DraftLocation | undefined) { change({location:value}); }
    function setPrescriptionAsset(asset: PrescriptionAsset | undefined) {
        if (isRestoring || restoreFailed || finalizing.current) {void releasePrescriptionPickerCache(asset);return;}
        const previous=assetRef.current;assetRef.current=asset;setAsset(asset);
        if(previous && previous.uri!==asset?.uri)void releasePrescriptionPickerCache(previous);
        // A pending prescription submission may need the image reselected but
        // its required flag cannot silently become false before reconciliation.
        if (current.current.submission && current.current.prescriptionExpected && !asset) return;
        change({prescriptionExpected:Boolean(asset)});
    }
    async function reserveSubmission(value: DraftSubmission): Promise<DraftSubmission> {
        if (isRestoring || restoreFailed || !userId || finalizing.current) throw new Error('لم تكتمل استعادة المسودة');
        const prior = current.current.submission;
        if (prior && prior.payloadHash !== value.payloadHash) throw new Error('الطلب السابق غير مؤكد');
        const reservation = prior ?? value;
        const next = { ...current.current, submission: reservation };
        // Claim synchronously before awaiting storage so another mounted screen
        // or a queued edit cannot overwrite the reserved key with an empty key.
        current.current = next;
        setSnapshot(next);
        await persist(next);
        return reservation;
    }
    async function resolveSubmission(expectedKey: string, clearContents: boolean) {
        if (!userId || restoreFailed || finalizing.current || current.current.submission?.key !== expectedKey) {
            throw new Error('الطلب السابق تغير لا يمكن مسح المسودة');
        }
        finalizing.current = true;
        try {
            const next = clearContents ? empty() : { ...current.current, submission: undefined };
            // Only remove the reservation once its durable update succeeds.
            await persist(next);
            current.current = next;
            setSnapshot(next);
            if (clearContents) {const previous=assetRef.current;assetRef.current=undefined;setAsset(undefined);void releasePrescriptionPickerCache(previous);}
        } finally { finalizing.current = false; }
    }
    return { ...snapshot, addMedicine, removeMedicine, setPharmacy, setDeliveryAddress, setLocation, prescriptionAsset, setPrescriptionAsset, reserveSubmission, resolveSubmission, isRestoring, restoreFailed, persistenceError };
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
