export const categories = { GENERAL:'استفسار عام', ORDER:'مشكلة في طلب', DELIVERY:'مشكلة في التوصيل', PAYMENT:'استفسار عن الدفع', INCIDENT:'بلاغ عن مشكلة في الخدمة' } as const;
export type TicketCategory = keyof typeof categories;
export const statuses = { OPEN:'مفتوحة', IN_REVIEW:'قيد المراجعة', RESOLVED:'تمت المعالجة' } as const;
export type TicketStatus = keyof typeof statuses;
export type TicketSummary = {id:string;category:TicketCategory;subject?:string;orderId?:string|null;status:TicketStatus;version:number;createdAt:string;updatedAt:string};
export type TicketDetail = TicketSummary & {subject:string;description:string;messages:{id:string;authorRole:'CUSTOMER'|'ADMIN';message:string;createdAt:string}[]};
export type TicketPage = {items:TicketSummary[];page:number;limit:number;total:number};
export type TicketCreate = {category:TicketCategory;subject:string;description:string;orderId?:string};
function clean(value:string, minimum:number, maximum:number) {
  const text=value.normalize('NFC').trim();
  if(text.length<minimum||text.length>maximum||/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/.test(text))throw new Error('Invalid support text');
  return text;
}
function version(value:number) {if(!Number.isSafeInteger(value)||value<1||value>2147483646)throw new Error('Invalid ticket version');return value;}
export function createTicketPayload(category:TicketCategory,subject:string,description:string,orderId?:string):TicketCreate {
  if(!Object.hasOwn(categories,category)|| (orderId!==undefined&&!/^[A-Za-z0-9_-]{1,64}$/.test(orderId)))throw new Error('Invalid support category or order');
  if(/[\r\n]/.test(subject))throw new Error('Invalid subject');
  return {category,subject:clean(subject,1,120),description:clean(description,1,2000),...(orderId?{orderId}:{})};
}
export function createMessagePayload(message:string,expectedVersion:number) {return {message:clean(message,1,2000),expectedVersion:version(expectedVersion)};}
export function createStatusPayload(status:'IN_REVIEW'|'RESOLVED',expectedVersion:number) {if(status!=='IN_REVIEW'&&status!=='RESOLVED')throw new Error('Invalid support status');return {status,expectedVersion:version(expectedVersion)};}
export function isUncertainWrite(status:number|undefined){return status===undefined||status===0||status===408||status===429||status>=500;}
export function supportFingerprint(path:string,serializedPayload:string) {return `${path}\n${serializedPayload}`;}
