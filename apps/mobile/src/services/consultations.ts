import { apiRequest } from './api-client';

export type ConsultationStatus = 'REQUESTED' | 'ASSIGNED' | 'IN_PROGRESS' | 'WAITING_FOR_CUSTOMER' | 'COMPLETED' | 'CANCELLED' | 'EXPIRED';
export const consultationStatusLabels: Record<ConsultationStatus, string> = {
  REQUESTED: 'بانتظار تعيين صيدلي', ASSIGNED: 'تم تعيين صيدلي', IN_PROGRESS: 'استشارة جارية',
  WAITING_FOR_CUSTOMER: 'بانتظار رد العميل', COMPLETED: 'مكتملة', CANCELLED: 'ملغاة', EXPIRED: 'منتهية الصلاحية',
};
export type ConsultationSummary = {
  id: string; status: ConsultationStatus; createdAt: string; updatedAt: string;
  pharmacyId: string | null; pharmacy: { id: string; name: string } | null;
  pharmacist: { id: string; name: string | null } | null;
  canRead?: boolean; assignmentMode?: 'SELF' | 'OWNER';
};
export type ConsultationInput = {
  symptoms: string; duration: string; age: number;
  currentMedications?: string; allergies?: string; additionalDetails?: string; pharmacyId?: string;
};
export type ConsultationDetails = ConsultationSummary & ConsultationInput & {
  customer: { id: string; name: string | null }; viewerRole: 'CUSTOMER' | 'PHARMACIST';
};
export type ConsultationMessage = { id: string; content: string; createdAt: string; sender: { id: string; name: string | null; role: string } };
type Envelope<T> = { success: boolean; data: T };
async function read<T>(path: string, signal?: AbortSignal): Promise<T> {
  const response = await apiRequest<Envelope<T>>(path, { signal });
  if (!response.success) throw new Error('Consultation request unsuccessful');
  return response.data;
}
async function write<T>(path: string, data: object): Promise<T> {
  const response = await apiRequest<Envelope<T>>(path, { method: 'POST', body: JSON.stringify(data) });
  if (!response.success) throw new Error('Consultation request unsuccessful');
  return response.data;
}
const path = (id: string) => `/consultations/${encodeURIComponent(id)}`;
export const listCustomerConsultations = (signal?: AbortSignal) => read<ConsultationSummary[]>('/consultations', signal);
export const createConsultation = (input: ConsultationInput) => write<ConsultationSummary>('/consultations', input);
export const getConsultation = (id: string, signal?: AbortSignal) => read<ConsultationDetails>(path(id), signal);
export const listConsultationMessages = (id: string, signal?: AbortSignal) => read<ConsultationMessage[]>(`${path(id)}/messages`, signal);
export const sendConsultationMessage = (id: string, content: string) => write<ConsultationMessage>(`${path(id)}/messages`, { content });
export const changeConsultationState = (id: string, action: 'start' | 'wait-for-customer' | 'complete' | 'cancel') => write<ConsultationSummary>(`${path(id)}/${action}`, {});
export const listPharmacyConsultations = (signal?: AbortSignal) => read<ConsultationSummary[]>('/pharmacy/consultations', signal);
export const listEligiblePharmacists = (id: string, signal?: AbortSignal) => read<{ id: string; name: string | null }[]>(`/pharmacy/consultations/${encodeURIComponent(id)}/eligible-pharmacists`, signal);
export const assignConsultation = (id: string, pharmacistId?: string) => write<ConsultationSummary>(`${path(id)}/assign`, pharmacistId ? { pharmacistId } : {});
