import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { createHash } from 'node:crypto';
import { PrismaService } from '../prisma/prisma.service.js';
import { CatalogDraftDto, StockUpdateDto } from './catalog.dto.js';
import { requireFacilityVerification,requireProfessionalVerification,facilityVerificationFilter } from '../verification/verification-policy.js';
import { catalogIdentitySelect, lockCatalogProduct, requireApprovedCatalogProduct, requireSyntheticCatalog } from './catalog-policy.js';

const FRESH_MS = 24*60*60*1000;
const PHARMACY_VISIBLE = { approvalStatus:'APPROVED',operationalStatus:'OPEN' } as const;
const APPROVED = {state:'APPROVED',sourceReference:{startsWith:'SYNTHETIC:'}} as const;
const identity = {id:true,genericName:true,tradeName:true,strength:true,dosageForm:true,packageDescription:true,barcode:true} as const;
const stockFields = {availability:true,quantity:true,version:true,updatedAt:true} as const;
const clean = (text:string) => {
  if (typeof text !== 'string' || /[\p{Cc}\p{Cf}]/u.test(text) || !text.trim()) throw new BadRequestException('Invalid catalog text');
  return text.normalize('NFC').trim().replace(/\s+/gu,' ');
};
const normalized = (text:string) => text.normalize('NFKC').toLowerCase().replace(/[\u064B-\u065F\u0670\u0640]/gu,'').replace(/[أإآٱ]/gu,'ا').replace(/ى/gu,'ي').replace(/\s+/gu,' ').trim();
function paging(q?:string,page?:string,limit?:string) {
  const p=page??'1',l=limit??'20';
  if (typeof p!=='string'||typeof l!=='string'||! /^[1-9]\d*$/.test(p)||! /^[1-9]\d*$/.test(l)||Number(p)>10000||Number(l)>50) throw new BadRequestException('Invalid pagination');
  if (q!==undefined && (typeof q!=='string'||q.length>200||/[\p{Cc}\p{Cf}]/u.test(q))) throw new BadRequestException('Invalid search');
  return {page:Number(p),limit:Number(l),q:normalized(q??'').split(' ').filter(Boolean)};
}
function search(tokens:string[]) { return tokens.map(t=>({searchText:{contains:t.replace(/[\\%_]/g,'\\$&')}})); }
function availability(rows:{availability:string;updatedAt:Date}[]) {
  const fresh=rows.filter(r=>r.updatedAt.getTime()>=Date.now()-FRESH_MS);
  if (fresh.some(r=>r.availability==='AVAILABLE')) return 'AVAILABLE';
  if (fresh.length && fresh.every(r=>r.availability==='OUT_OF_STOCK')) return 'OUT_OF_STOCK';
  return 'UNKNOWN';
}

@Injectable()
export class CatalogService {
  constructor(private readonly prisma:PrismaService) {}
  async listPublic(q?:string,page?:string,limit?:string,pharmacyId?:string) {
    const p=paging(q,page,limit);
    if(pharmacyId!==undefined && (typeof pharmacyId!=='string'||pharmacyId.length>64||!pharmacyId.trim())) throw new BadRequestException('Invalid pharmacy');
    if(process.env.NODE_ENV!=='test') return {items:[],page:p.page,limit:p.limit,total:0};
    return this.prisma.$transaction(async tx=>{
      await requireSyntheticCatalog(tx);
      const where={...APPROVED,AND:search(p.q)};
      const [rows,total]=await Promise.all([
        tx.catalogProduct.findMany({where,skip:(p.page-1)*p.limit,take:p.limit,orderBy:[{tradeName:'asc'},{id:'asc'}],
          select:{...identity,stock:{where:{pharmacy:{...PHARMACY_VISIBLE,professionalVerifications:{some:facilityVerificationFilter()},...(pharmacyId?{id:pharmacyId}:{})}},select:{availability:true,updatedAt:true}}}}),
        tx.catalogProduct.count({where})]);
      return {items:rows.map(({stock,...product})=>({...product,availability:availability(stock),availabilityUpdatedAt:stock.length?new Date(Math.max(...stock.map(r=>r.updatedAt.getTime()))):null})),page:p.page,limit:p.limit,total};
    },{isolationLevel:Prisma.TransactionIsolationLevel.RepeatableRead});
  }
  private async actor(tx:Prisma.TransactionClient,userId:string,role:string) {
    const users=await tx.$queryRaw<{id:string}[]>`SELECT id FROM "User" WHERE id=${userId} AND role::text=${role} FOR SHARE`;
    if(users.length!==1) throw new ForbiddenException('Catalog role is not eligible');
  }
  private async member(tx:Prisma.TransactionClient,pharmacyId:string,userId:string,role:string) {
    if(!['OWNER','PHARMACIST'].includes(role)) throw new ForbiddenException('Catalog membership required');
    const rows=await tx.$queryRaw<{id:string}[]>`SELECT m.id FROM "PharmacyMember" m
      JOIN "Pharmacy" p ON p.id=m."pharmacyId" JOIN "User" u ON u.id=m."userId"
      WHERE m."pharmacyId"=${pharmacyId} AND m."userId"=${userId} AND m.role::text=${role}
      AND m.status='ACTIVE' AND u.role::text=${role} AND p."approvalStatus"='APPROVED' FOR SHARE OF m,p,u`;
    if(rows.length!==1) throw new ForbiddenException('Catalog pharmacy membership required');
  }
  private async audit(tx:Prisma.TransactionClient,actorId:string,action:string,entityId:string,metadata:Prisma.InputJsonValue) {
    await tx.auditLog.create({data:{actorId,action,entityType:'CatalogProduct',entityId,metadata}});
  }
  async draft(actorId:string,dto:CatalogDraftDto) {
    const details={genericName:clean(dto.genericName),tradeName:clean(dto.tradeName),strength:clean(dto.strength),
      dosageForm:clean(dto.dosageForm),packageDescription:clean(dto.packageDescription)};
    const sourceReference=clean(dto.sourceReference),sourceVersion=clean(dto.sourceVersion);
    if(!sourceReference.startsWith('SYNTHETIC:')||sourceReference.length<=10) throw new BadRequestException('Only explicitly synthetic reference is permitted');
    const identityKey=createHash('sha256').update(JSON.stringify(Object.values(details).map(normalized))).digest('hex');
    const searchText=normalized([...Object.values(details),dto.barcode??''].join(' '));
    try {return await this.prisma.$transaction(async tx=>{
      await requireSyntheticCatalog(tx); await this.actor(tx,actorId,'ADMIN');
      const product=await tx.catalogProduct.create({data:{...details,barcode:dto.barcode,sourceReference,sourceVersion,identityKey,searchText,createdById:actorId}});
      await this.audit(tx,actorId,'CATALOG_DRAFT_CREATED',product.id,{sourceVersion});
      return product;
    });} catch(e){if(e instanceof Prisma.PrismaClientKnownRequestError&&e.code==='P2002') throw new ConflictException('Duplicate catalog identity or barcode');throw e;}
  }
  async review(actorId:string,productId:string,pharmacyId:string) {
    return this.prisma.$transaction(async tx=>{
      await requireSyntheticCatalog(tx);
      // Pharmacy first, then product: same lock order as stock and order admission.
      await this.member(tx,pharmacyId,actorId,'PHARMACIST');
      await requireProfessionalVerification(tx,pharmacyId,actorId);
      const product=await lockCatalogProduct(tx,productId);
      if(!product)throw new NotFoundException('Catalog product not found');
      if(product.state!=='DRAFT'||!product.sourceReference.startsWith('SYNTHETIC:'))throw new ConflictException('Catalog product is not reviewable');
      const row=await tx.catalogProduct.update({where:{id:productId},data:{state:'REVIEWED',reviewedById:actorId,reviewedPharmacyId:pharmacyId,reviewedAt:new Date()}});
      await this.audit(tx,actorId,'CATALOG_PROFESSIONAL_REVIEWED',productId,{pharmacyId});return row;
    });
  }
  async approve(actorId:string,productId:string) {
    return this.prisma.$transaction(async tx=>{
      await requireSyntheticCatalog(tx); await this.actor(tx,actorId,'ADMIN');
      const candidate=await tx.catalogProduct.findUnique({where:{id:productId},select:{reviewedById:true,reviewedPharmacyId:true}});
      if(!candidate)throw new NotFoundException('Catalog product not found');
      if(!candidate.reviewedById||!candidate.reviewedPharmacyId||candidate.reviewedById===actorId)throw new ConflictException('Independent professional review required');
      await this.member(tx,candidate.reviewedPharmacyId,candidate.reviewedById,'PHARMACIST');
      await requireProfessionalVerification(tx,candidate.reviewedPharmacyId,candidate.reviewedById);
      const product=await lockCatalogProduct(tx,productId);
      if(product?.state!=='REVIEWED'||!product.sourceReference.startsWith('SYNTHETIC:'))throw new ConflictException('Catalog product is not approvable');
      const row=await tx.catalogProduct.update({where:{id:productId},data:{state:'APPROVED',approvedById:actorId,approvedAt:new Date()}});
      await this.audit(tx,actorId,'CATALOG_SYNTHETIC_APPROVED',productId,{reviewedById:candidate.reviewedById});return row;
    });
  }
  async retire(actorId:string,productId:string) {
    return this.prisma.$transaction(async tx=>{
      await requireSyntheticCatalog(tx); await this.actor(tx,actorId,'ADMIN');
      const product=await lockCatalogProduct(tx,productId);
      if(!product)throw new NotFoundException('Catalog product not found');
      if(product.state==='RETIRED')throw new ConflictException('Catalog product already retired');
      const row=await tx.catalogProduct.update({where:{id:productId},data:{state:'RETIRED',retiredById:actorId,retiredAt:new Date()}});
      await this.audit(tx,actorId,'CATALOG_RETIRED',productId,{});return row;
    });
  }
  async listStock(actorId:string,role:string,pharmacyId:string,q?:string,page?:string,limit?:string) {
    const p=paging(q,page,limit);
    return this.prisma.$transaction(async tx=>{
      await requireSyntheticCatalog(tx);await this.member(tx,pharmacyId,actorId,role);
      const where={...APPROVED,AND:search(p.q)};
      const [rows,total]=await Promise.all([tx.catalogProduct.findMany({where,skip:(p.page-1)*p.limit,take:p.limit,orderBy:[{tradeName:'asc'},{id:'asc'}],
        select:{...identity,stock:{where:{pharmacyId},select:stockFields}}}),tx.catalogProduct.count({where})]);
      return {items:rows.map(({stock,...product})=>({...product,...(stock[0]??{availability:'UNKNOWN',quantity:null,version:0,updatedAt:null}),
        stale:stock[0]?Date.now()-stock[0].updatedAt.getTime()>FRESH_MS:true})),page:p.page,limit:p.limit,total};
    },{isolationLevel:Prisma.TransactionIsolationLevel.RepeatableRead});
  }
  async updateStock(actorId:string,role:string,pharmacyId:string,productId:string,dto:StockUpdateDto) {
    if ((dto.quantity===null&&dto.availability==='OUT_OF_STOCK')||(dto.quantity!==null&&
      (dto.availability==='UNKNOWN'||(dto.availability==='AVAILABLE'&&dto.quantity<1)||(dto.availability==='OUT_OF_STOCK'&&dto.quantity!==0)))) throw new BadRequestException('Stock quantity conflicts with reported availability');
    return this.prisma.$transaction(async tx=>{
      await requireSyntheticCatalog(tx);
      await this.member(tx,pharmacyId,actorId,role);
      await requireFacilityVerification(tx,pharmacyId);
      if(role==='PHARMACIST')await requireProfessionalVerification(tx,pharmacyId,actorId);
      await requireApprovedCatalogProduct(tx,productId); // row lock serializes stock version including first insert
      const key={pharmacyId,productId};
      const prior=await tx.pharmacyCatalogStock.findUnique({where:{pharmacyId_productId:key}});
      if((prior?.version??0)!==dto.expectedVersion)throw new ConflictException('Stock changed; reload before updating');
      const data={availability:dto.availability,quantity:dto.quantity,version:dto.expectedVersion+1,updatedById:actorId};
      const stock=await tx.pharmacyCatalogStock.upsert({where:{pharmacyId_productId:key},create:{...key,...data},update:data,select:stockFields});
      await this.audit(tx,actorId,'CATALOG_STOCK_UPDATED',productId,{pharmacyId,previousVersion:prior?.version??0,version:stock.version,availability:stock.availability});
      return stock;
    });
  }
}
