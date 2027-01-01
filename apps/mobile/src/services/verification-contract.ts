export const verificationKinds={FACILITY:'ترخيص المنشأة الصيدلانية',PROFESSIONAL:'ترخيص مزاولة المهنة للصيدلي'} as const;
export type VerificationKind=keyof typeof verificationKinds;
export const verificationStatuses={PENDING:'بانتظار المراجعة',APPROVED:'مقبول اختبارياً',REJECTED:'مرفوض',REVOKED:'ملغى',EXPIRED:'منتهي الصلاحية'} as const;
export type EffectiveVerificationStatus=keyof typeof verificationStatuses;
export type VerificationStatus=Exclude<EffectiveVerificationStatus,'EXPIRED'>;
export type VerificationDecision='APPROVED'|'REJECTED'|'REVOKED';
export type VerificationSummary={id:string;kind:VerificationKind;pharmacyId:string;pharmacyName?:string;subjectUserId?:string|null;status:VerificationStatus;effectiveStatus:EffectiveVerificationStatus;expiresAt:string;version:number;createdAt:string;updatedAt:string};
export type VerificationRecord=VerificationSummary & {sourceReference:string;sourceVersion:string;applicantId?:string;reviewedById?:string|null;reviewedAt?:string|null;revokedById?:string|null;revokedAt?:string|null};
export type VerificationPage={items:VerificationSummary[];page:number;limit:number;total:number};
export function kindForRole(role:unknown):VerificationKind|null {return role==='OWNER'?'FACILITY':role==='PHARMACIST'?'PROFESSIONAL':null;}
export function syntheticVerificationPayload(kind:VerificationKind,pharmacyId:string,nonce:string,days:number,now=Date.now()) {
  if(!Object.hasOwn(verificationKinds,kind)||!/^[A-Za-z0-9_-]{1,64}$/.test(pharmacyId)||!/^[a-f0-9-]{36}$/i.test(nonce)||![7,30,90].includes(days)||!Number.isFinite(now))throw new Error('Invalid synthetic verification');
  return {kind,pharmacyId,sourceReference:`SYNTHETIC:UI-${nonce}`,sourceVersion:'TEST-v1',expiresAt:new Date(now+days*86400000).toISOString()};
}
export function availableVerificationDecisions(record:Pick<VerificationSummary,'status'|'effectiveStatus'> & {expiresAt?:string},now=Date.now()):VerificationDecision[]{
  if(record.status==='PENDING')return (record.effectiveStatus==='EXPIRED'||(record.expiresAt!==undefined&&Date.parse(record.expiresAt)<=now))?['REJECTED']:['APPROVED','REJECTED'];
  if(record.status==='APPROVED')return ['REVOKED'];
  return [];
}
export function verificationDecisionPayload(record:Pick<VerificationSummary,'status'|'effectiveStatus'|'version'> & {expiresAt?:string},decision:VerificationDecision){
  if(!availableVerificationDecisions(record).includes(decision)||!Number.isSafeInteger(record.version)||record.version<1||record.version>2147483646)throw new Error('Invalid verification decision');
  return {decision,expectedVersion:record.version};
}
