import { ConflictException, ServiceUnavailableException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { assertTestDatabaseIdentity, requireTestDatabaseUrl, TEST_DATABASE_IDENTITY_SQL, type DatabaseIdentity } from '../prisma/test-database-guard.js';

type Tx=Prisma.TransactionClient;
export async function assertSyntheticVerificationMode(tx:Tx){
  if(process.env.NODE_ENV!=='test')throw new ServiceUnavailableException('Professional verification unavailable pending authoritative registry and policy');
  assertTestDatabaseIdentity(requireTestDatabaseUrl(),await tx.$queryRawUnsafe<DatabaseIdentity[]>(TEST_DATABASE_IDENTITY_SQL));
}
export function facilityVerificationFilter(now=new Date()):Prisma.ProfessionalVerificationWhereInput {
  return {kind:'FACILITY',subjectUserId:null,status:'APPROVED',expiresAt:{gt:now},sourceReference:{startsWith:'SYNTHETIC:'},reviewedById:{not:null},reviewedAt:{not:null}};
}
export async function requireFacilityVerification(tx:Tx,pharmacyId:string){
  await assertSyntheticVerificationMode(tx);
  // Stable pharmacy row lock is shared by admission, review, activation and
  // revocation. No current credential is inferred from generic approval.
  await tx.$queryRaw`SELECT id FROM "Pharmacy" WHERE id=${pharmacyId} FOR SHARE`;
  const rows=await tx.$queryRaw<{id:string}[]>`SELECT v.id FROM "ProfessionalVerification" v JOIN "Pharmacy" p ON p.id=v."pharmacyId"
    WHERE v."pharmacyId"=${pharmacyId} AND v.kind='FACILITY' AND v."subjectUserId" IS NULL AND v.status='APPROVED'
      AND v."expiresAt">clock_timestamp() AND v."reviewedAt" IS NOT NULL AND v."reviewedById" IS NOT NULL
      AND v."reviewedById"<>v."applicantId" AND v."sourceReference" LIKE 'SYNTHETIC:%' AND p."approvalStatus"='APPROVED'
      FOR SHARE OF v,p`;
  if(!rows.length)throw new ConflictException({code:'FACILITY_VERIFICATION_REQUIRED',message:'Current facility verification required'});
}
export async function requireProfessionalVerification(tx:Tx,pharmacyId:string,userId:string){
  await requireFacilityVerification(tx,pharmacyId);
  const rows=await tx.$queryRaw<{id:string}[]>`SELECT v.id FROM "ProfessionalVerification" v JOIN "PharmacyMember" m ON m."pharmacyId"=v."pharmacyId" AND m."userId"=v."subjectUserId"
    JOIN "User" u ON u.id=m."userId"
    WHERE v."pharmacyId"=${pharmacyId} AND v.kind='PROFESSIONAL' AND v."subjectUserId"=${userId} AND v.status='APPROVED'
      AND v."expiresAt">clock_timestamp() AND v."reviewedAt" IS NOT NULL AND v."reviewedById" IS NOT NULL
      AND v."reviewedById"<>v."applicantId" AND v."reviewedById"<>v."subjectUserId" AND v."sourceReference" LIKE 'SYNTHETIC:%'
      AND m.status='ACTIVE' AND m.role='PHARMACIST' AND u.role='PHARMACIST' FOR SHARE OF v,m,u`;
  if(!rows.length)throw new ConflictException({code:'PROFESSIONAL_VERIFICATION_REQUIRED',message:'Current independent pharmacist verification required'});
}
