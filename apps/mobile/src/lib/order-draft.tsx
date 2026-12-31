import type { PrescriptionAsset } from '@/services/prescriptions';
import { createContext, useContext, useState, type ReactNode } from 'react';

export type OrderPharmacy = {
    id: string;
    name: string;
    address: string;
    operationalStatus: string;
};

function useDraftState() {
    const [medicines, setMedicines] = useState<string[]>([]);
    const [pharmacy, setPharmacy] = useState<OrderPharmacy>();
    const [prescriptionAsset, setPrescriptionAsset] = useState<PrescriptionAsset>();
    return { medicines, setMedicines, pharmacy, setPharmacy, prescriptionAsset, setPrescriptionAsset };
}

const OrderDraftContext = createContext<ReturnType<typeof useDraftState> | null>(null);

export function OrderDraftProvider({ children }: { children: ReactNode }) {
    const draft = useDraftState();
    return <OrderDraftContext.Provider value={draft}>{children}</OrderDraftContext.Provider>;
}

export function useOrderDraft() {
    const draft = useContext(OrderDraftContext);
    if (!draft) throw new Error('OrderDraftProvider is required');
    return draft;
}
