import * as Crypto from 'expo-crypto';
import { apiRequest, ApiError } from './api-client';
import { expireSession, getAuthToken, getCurrentUser, subscribeSession } from '../lib/auth';
import { isUncertainWrite, supportFingerprint, type TicketDetail, type TicketPage, type TicketStatus, type TicketCreate } from './support-contract';

type Envelope<T> = {success:boolean;data:T};
type Pending = {fingerprint:string;key:string;path:string;body:string;admin:boolean;timer:ReturnType<typeof setTimeout>};
// Pending text is retained only in account-scoped volatile process memory for
// an explicit retry; never written to local storage, notifications or logs.
const pending = new Map<string,Pending>();
const busy = new Set<string>();
function forget(userId:string){const previous=pending.get(userId);if(previous)clearTimeout(previous.timer);pending.delete(userId);}
subscribeSession(({user,reason})=>{
  if(reason==='signout'||reason==='expired'||reason==='signin') for(const id of pending.keys()) if(!user||id!==user.id)forget(id);
});
const base=(admin:boolean)=>admin?'/admin/support/tickets':'/support/tickets';
const ticketPath=(admin:boolean,id:string)=>`${base(admin)}/${encodeURIComponent(id)}`;
export class PendingSupportWrite extends Error {}
async function unwrap<T>(result:Promise<Envelope<T>>):Promise<T>{const response=await result;if(!response?.success||!response.data)throw new Error('Support response unavailable');return response.data;}
async function write(admin:boolean,path:string,payload:object){
  const user=await getCurrentUser();if(!user||user.role!==(admin?'ADMIN':'CUSTOMER'))throw new Error('Support session unavailable');
  if(busy.has(user.id))throw new PendingSupportWrite();
  busy.add(user.id);
  try {
    const body=JSON.stringify(payload), fingerprint=await Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256,supportFingerprint(path,body));
    const token=await getAuthToken();
    if(!token||(await getCurrentUser())?.id!==user.id)throw new Error('Support session changed');
    const old=pending.get(user.id);
    if(old&&old.fingerprint!==fingerprint)throw new PendingSupportWrite('Pending support action must be retried unchanged');
    const key=old?.key??Crypto.randomUUID();
    if(!old){const timer=setTimeout(()=>{if(pending.get(user.id)?.key===key)forget(user.id);},30*60*1000);pending.set(user.id,{key,fingerprint,path,body,admin,timer});}
    try {
      const result=await unwrap(apiRequest<Envelope<TicketDetail>>(path,{method:'POST',body,token,headers:{'Idempotency-Key':key}})).catch(async error=>{if(error instanceof ApiError&&error.status===401)await expireSession(token);throw error;});
      forget(user.id);return result;
    }catch(error){if(error instanceof ApiError&&!isUncertainWrite(error.status))forget(user.id);throw error;}
  } finally {busy.delete(user.id);}
}
export function listTickets(admin:boolean,page=1,status?:TicketStatus,signal?:AbortSignal){return unwrap(apiRequest<Envelope<TicketPage>>(`${base(admin)}?page=${page}&limit=20${admin&&status?`&status=${encodeURIComponent(status)}`:''}`,{signal}));}
export function getTicket(admin:boolean,id:string,signal?:AbortSignal){return unwrap(apiRequest<Envelope<TicketDetail>>(ticketPath(admin,id),{signal}));}
export function createTicket(payload:TicketCreate){return write(false,base(false),payload);}
export function sendTicketMessage(admin:boolean,id:string,payload:{message:string;expectedVersion:number}){return write(admin,`${ticketPath(admin,id)}/messages`,payload);}
export function updateTicketStatus(id:string,payload:{status:'IN_REVIEW'|'RESOLVED';expectedVersion:number}){return write(true,`${ticketPath(true,id)}/status`,payload);}

export async function hasPendingSupportWrite(admin:boolean){const user=await getCurrentUser();return !!(user&&user.role===(admin?'ADMIN':'CUSTOMER')&&pending.get(user.id)?.admin===admin);}
export async function retryPendingSupportWrite(admin:boolean){const user=await getCurrentUser();if(!user||user.role!==(admin?'ADMIN':'CUSTOMER'))throw new Error('Support session unavailable');const previous=pending.get(user.id);if(!previous||previous.admin!==admin)throw new Error('No pending support action');return write(admin,previous.path,JSON.parse(previous.body));}
