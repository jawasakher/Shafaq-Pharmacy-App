import { APP_ENVIRONMENT } from './api';
import { apiRequest,ApiError } from './api-client';
import { expireSession,getCurrentUser,getAuthToken } from '../lib/auth';
import type { VerificationRecord, VerificationPage, EffectiveVerificationStatus, VerificationDecision, syntheticVerificationPayload } from './verification-contract';

type Envelope<T>={success:boolean;data:T};
async function extract<T>(response:Promise<Envelope<T>>){const result=await response;if(!result.success||!result.data)throw new Error('Verification unavailable');return result.data;}
async function write<T>(path:string,body:object,roles:string[]) {
  if(APP_ENVIRONMENT!=='test')throw new Error('Verification unavailable outside test environment');
  const user=await getCurrentUser();if(!user||!roles.includes(user.role??''))throw new Error('Verification role unavailable');
  const token=await getAuthToken();if(!token||(await getCurrentUser())?.id!==user.id)throw new Error('Verification session changed');
  return extract(apiRequest<Envelope<T>>(path,{method:'POST',token,body:JSON.stringify(body)})).catch(async error=>{if(error instanceof ApiError&&error.status===401)await expireSession(token);throw error;});
}
const adminPath='/admin/verification/applications';
export function listOwnVerification(signal?:AbortSignal){return extract(apiRequest<Envelope<VerificationRecord[]>>('/verification/mine',{signal}));}
export function submitVerification(payload:ReturnType<typeof syntheticVerificationPayload>){return write<VerificationRecord>('/verification/applications',payload,[payload.kind==='FACILITY'?'OWNER':'PHARMACIST']);}
export function listVerificationQueue(page=1,status?:EffectiveVerificationStatus,signal?:AbortSignal){return extract(apiRequest<Envelope<VerificationPage>>(`${adminPath}?page=${page}&limit=20${status?`&status=${encodeURIComponent(status)}`:''}`,{signal}));}
export function getVerificationDetail(id:string,signal?:AbortSignal){return extract(apiRequest<Envelope<VerificationRecord>>(`${adminPath}/${encodeURIComponent(id)}`,{signal}));}
export function decideVerification(id:string,payload:{decision:VerificationDecision;expectedVersion:number}){return write<VerificationRecord>(`${adminPath}/${encodeURIComponent(id)}/decision`,payload,['ADMIN']);}
