import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import { VerificationApplicationDto,VerificationDecisionDto } from './verification.dto.js';
import { assertSyntheticVerificationMode,requireFacilityVerification } from './verification-policy.js';

type Tx=Prisma.TransactionClient;
const select={id:true,kind:true,pharmacyId:true,subjectUserId:true,applicantId:true,status:true,sourceReference:true,sourceVersion:true,expiresAt:true,reviewedById:true,reviewedAt:true,revokedById:true,revokedAt:true,version:true,createdAt:true,updatedAt:true,pharmacy:{select:{name:true}}} as const;
const metadata={id:true,kind:true,pharmacyId:true,status:true,expiresAt:true,version:true,createdAt:true,updatedAt:true,pharmacy:{select:{name:true}}} as const;
function shape<T extends {status:string;expiresAt:Date;pharmacy:{name:string}}>(row:T){
  const {pharmacy,...rest}=row;
  return {...rest,pharmacyName:pharmacy.name,effectiveStatus:row.status==='APPROVED'&&row.expiresAt<=new Date()?'EXPIRED':row.status};
}
const clean=(value:string,max:number)=>{if(typeof value!=='string'||!value.trim()||value.length>max||/[\p{Cc}\p{Cf}]/u.test(value))throw new BadRequestException('Invalid synthetic verification reference');return value.trim();};
@Injectable()
export class VerificationService {
  constructor(private readonly prisma:PrismaService){}
  private async member(tx:Tx,pharmacyId:string,userId:string,role:'OWNER'|'PHARMACIST'){
    const members=await tx.$queryRaw<{id:string;approvalStatus:string}[]>`SELECT m.id,p."approvalStatus"::text FROM "PharmacyMember" m JOIN "User" u ON u.id=m."userId"
      JOIN "Pharmacy" p ON p.id=m."pharmacyId" WHERE m."pharmacyId"=${pharmacyId} AND m."userId"=${userId}
      AND m.status='ACTIVE' AND m.role::text=${role} AND u.role::text=${role} FOR SHARE OF m,u,p`;
    if(members.length!==1||!['PENDING_APPROVAL','APPROVED'].includes(members[0].approvalStatus)||(role==='PHARMACIST'&&members[0].approvalStatus!=='APPROVED'))throw new ForbiddenException('Eligible verification membership required');
  }
  private async admin(tx:Tx,id:string){
    const rows=await tx.$queryRaw<{id:string}[]>`SELECT id FROM "User" WHERE id=${id} AND role='ADMIN' AND "mfaEnabled"=true FOR SHARE`;
    if(rows.length!==1)throw new ForbiddenException('MFA administrator required');
  }
  private async audit(tx:Tx,actorId:string,id:string,action:string,metadata:Prisma.InputJsonValue){
    await tx.auditLog.create({data:{actorId,action,entityType:'ProfessionalVerification',entityId:id,metadata}});
  }
  async mine(userId:string,role:string){
    if(!['OWNER','PHARMACIST'].includes(role))throw new ForbiddenException();
    if(process.env.NODE_ENV!=='test')return [];
    return this.prisma.$transaction(async tx=>{
      await assertSyntheticVerificationMode(tx);
      const ids=(await tx.pharmacyMember.findMany({where:{userId,role:role as 'OWNER'|'PHARMACIST',status:'ACTIVE',user:{role:role as 'OWNER'|'PHARMACIST'}},select:{pharmacyId:true}})).map(x=>x.pharmacyId);
      const items=await tx.professionalVerification.findMany({where:{pharmacyId:{in:ids},sourceReference:{startsWith:'SYNTHETIC:'},OR:[{kind:'FACILITY'},...(role==='PHARMACIST'?[{kind:'PROFESSIONAL' as const,subjectUserId:userId}]:[])]},orderBy:[{createdAt:'desc'},{id:'desc'}],take:100,select});
      return items.map(shape);
    });
  }
  async submit(userId:string,role:string,dto:VerificationApplicationDto){
    if((dto.kind==='FACILITY'&&role!=='OWNER')||(dto.kind==='PROFESSIONAL'&&role!=='PHARMACIST'))throw new ForbiddenException('Verification type does not match membership role');
    const sourceReference=clean(dto.sourceReference,200),sourceVersion=clean(dto.sourceVersion,100),expiresAt=new Date(dto.expiresAt);
    if(!sourceReference.startsWith('SYNTHETIC:')||expiresAt<=new Date()||!Number.isFinite(expiresAt.getTime()))throw new BadRequestException('Explicit synthetic reference and future expiry required');
    return this.prisma.$transaction(async tx=>{
      await assertSyntheticVerificationMode(tx);
      await tx.$queryRaw`SELECT id FROM "Pharmacy" WHERE id=${dto.pharmacyId} FOR UPDATE`;
      await this.member(tx,dto.pharmacyId,userId,role as 'OWNER'|'PHARMACIST');
      const subjectUserId=dto.kind==='PROFESSIONAL'?userId:null;
      const prior=await tx.professionalVerification.findFirst({where:{pharmacyId:dto.pharmacyId,kind:dto.kind,subjectUserId,OR:[{status:'PENDING'},{status:'APPROVED',expiresAt:{gt:new Date()}}]},select:{id:true}});
      if(prior)throw new ConflictException('Current or pending verification already exists');
      if(await tx.professionalVerification.findFirst({where:{pharmacyId:dto.pharmacyId,kind:dto.kind,sourceReference,sourceVersion}}))throw new ConflictException('Reference/version already submitted');
      const row=await tx.professionalVerification.create({data:{kind:dto.kind,pharmacyId:dto.pharmacyId,subjectUserId,applicantId:userId,sourceReference,sourceVersion,expiresAt},select});
      await this.audit(tx,userId,row.id,'VERIFICATION_SUBMITTED',{kind:dto.kind,version:1});return shape(row);
    });
  }
  async list(adminId:string,page?:string,limit?:string,status?:string){
    const p=page??'1',l=limit??'20';
    if(!/^[1-9]\d*$/.test(p)||! /^[1-9]\d*$/.test(l)||Number(p)>10000||Number(l)>50||(status!==undefined&&!['PENDING','APPROVED','REJECTED','REVOKED','EXPIRED'].includes(status)))throw new BadRequestException('Invalid verification page');
    if(process.env.NODE_ENV!=='test')return {items:[],page:Number(p),limit:Number(l),total:0};
    return this.prisma.$transaction(async tx=>{
      await assertSyntheticVerificationMode(tx);await this.admin(tx,adminId);
      const where:Prisma.ProfessionalVerificationWhereInput={sourceReference:{startsWith:'SYNTHETIC:'},...(status==='EXPIRED'?{status:'APPROVED',expiresAt:{lte:new Date()}}:status?{status:status as 'PENDING'|'APPROVED'|'REJECTED'|'REVOKED',...(status==='APPROVED'?{expiresAt:{gt:new Date()}}:{})}:{})};
      const items=await tx.professionalVerification.findMany({where,skip:(Number(p)-1)*Number(l),take:Number(l),orderBy:[{createdAt:'desc'},{id:'desc'}],select:metadata});
      return {items:items.map(shape),page:Number(p),limit:Number(l),total:await tx.professionalVerification.count({where})};
    },{isolationLevel:Prisma.TransactionIsolationLevel.RepeatableRead});
  }
  async detail(adminId:string,id:string){
    return this.prisma.$transaction(async tx=>{
      await assertSyntheticVerificationMode(tx);await this.admin(tx,adminId);
      const row=await tx.professionalVerification.findFirst({where:{id,sourceReference:{startsWith:'SYNTHETIC:'}},select});
      if(!row)throw new NotFoundException('Verification not found');
      await this.audit(tx,adminId,id,'VERIFICATION_VIEWED',{version:row.version});return shape(row);
    });
  }
  async decide(adminId:string,id:string,dto:VerificationDecisionDto){
    return this.prisma.$transaction(async tx=>{
      await assertSyntheticVerificationMode(tx);await this.admin(tx,adminId);
      const initial=await tx.professionalVerification.findUnique({where:{id},select:{pharmacyId:true}});
      if(!initial)throw new NotFoundException('Verification not found');
      await tx.$queryRaw`SELECT id FROM "Pharmacy" WHERE id=${initial.pharmacyId} FOR UPDATE`;
      await tx.$queryRaw`SELECT id FROM "ProfessionalVerification" WHERE id=${id} FOR UPDATE`;
      const row=await tx.professionalVerification.findUniqueOrThrow({where:{id}});
      if(!row.sourceReference.startsWith('SYNTHETIC:'))throw new ForbiddenException('Only synthetic verification allowed');
      if(row.applicantId===adminId||row.subjectUserId===adminId)throw new ForbiddenException('Independent reviewer required');
      if(row.version!==dto.expectedVersion)throw new ConflictException('Verification changed; reload');
      const revoke=dto.decision==='REVOKED';
      if((revoke&&row.status!=='APPROVED')||(!revoke&&row.status!=='PENDING'))throw new ConflictException('Invalid verification lifecycle');
      if(dto.decision==='APPROVED'){
        if(row.expiresAt<=new Date())throw new ConflictException('Verification has expired');
        await this.member(tx,row.pharmacyId,row.applicantId,row.kind==='FACILITY'?'OWNER':'PHARMACIST');
        if(row.kind==='PROFESSIONAL'){if(row.subjectUserId!==row.applicantId)throw new ConflictException('Invalid professional subject');await requireFacilityVerification(tx,row.pharmacyId);}
      }
      const updated=await tx.professionalVerification.update({where:{id},data:{status:dto.decision,version:{increment:1},...(revoke?{revokedById:adminId,revokedAt:new Date()}:{reviewedById:adminId,reviewedAt:new Date()})},select});
      // Revoked facility may not remain publicly OPEN; history and assignments stay unchanged.
      if(revoke&&row.kind==='FACILITY')await tx.pharmacy.updateMany({where:{id:row.pharmacyId,operationalStatus:'OPEN'},data:{operationalStatus:'CLOSED'}});
      await this.audit(tx,adminId,id,'VERIFICATION_DECIDED',{from:row.status,to:dto.decision,version:updated.version});
      return shape(updated);
    });
  }
}
