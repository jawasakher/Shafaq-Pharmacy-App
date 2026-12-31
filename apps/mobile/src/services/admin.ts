import { apiRequest } from './api-client';
export type PageData<T> = {items:T[]; pagination:{page:number;limit:number;total:number;totalPages:number}};
export type Metrics = {usersByRole:Record<string,number>;ordersByStatus:Record<string,number>;driversByAvailability:Record<string,number>;pharmaciesByApproval:Record<string,number>;consultationsByStatus:Record<string,number>};
export type AdminSection='deliveries'|'transfers'|'consultations'|'pharmacies'|'drivers'|'orders'|'users';
export type AdminRow = {id:string;name?:string|null;role?:string;status?:string;approvalStatus?:string;operationalStatus?:string;availability?:string;orderId?:string;pharmacy?:{id:string;name:string}|null;pharmacist?:{id:string;name:string|null}|null;user?:{id:string;name:string|null;role:string}|null;driver?:{id:string;availability:string;currentLocation?:{recordedAt:string}|null}|null;createdAt?:string;updatedAt?:string;address?:string;offeredAt?:string};
export type AuditRow={id:string;action:string;entityType:string;entityId:string|null;createdAt:string;requestId?:string|null;actor?:{id:string;name:string|null;role:string}|null};
type Envelope<T>={success:boolean;data:T};
export async function readAdmin<T>(path:string, signal?:AbortSignal):Promise<T>{const r=await apiRequest<Envelope<T>>(path,{signal});if(!r.success)throw Error('تعذر تحميل بيانات الإدارة');return r.data;}
export const adminMetrics=(signal?:AbortSignal)=>readAdmin<Metrics>('/admin/dashboard/metrics',signal);
export const adminAudit=(page:number,signal?:AbortSignal)=>readAdmin<PageData<AuditRow>>(`/admin/audit-logs?page=${page}&limit=20`,signal);
export const adminRows=(section:AdminSection,page:number,signal?:AbortSignal)=>readAdmin<PageData<AdminRow>>(`/admin/${section}?page=${page}&limit=20`,signal);
export const changeApproval=(section:'pharmacies'|'drivers',id:string,approvalStatus:'APPROVED'|'REJECTED'|'SUSPENDED')=>apiRequest<Envelope<AdminRow>>(`/admin/${section}/${encodeURIComponent(id)}/approval`,{method:'PATCH',body:JSON.stringify({approvalStatus})});
export const changePharmacyOperation=(id:string,action:'open'|'close')=>apiRequest<Envelope<AdminRow>>(`/pharmacies/admin/${encodeURIComponent(id)}/${action}`,{method:'POST'});
