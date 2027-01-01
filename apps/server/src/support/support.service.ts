import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { createHash } from 'node:crypto';
import { PrismaService } from '../prisma/prisma.service.js';
import { CreateSupportDto, SupportMessageDto, SupportStatusDto } from './support.dto.js';

type Role='CUSTOMER'|'ADMIN';
const adminQueueSelect={id:true,category:true,status:true,version:true,createdAt:true,updatedAt:true} as const;
const queueSelect={...adminQueueSelect,subject:true,orderId:true} as const;
const detailSelect={...queueSelect,description:true,messages:{orderBy:[{createdAt:'asc' as const},{id:'asc' as const}],select:{id:true,authorRole:true,message:true,createdAt:true}}} satisfies Prisma.SupportTicketSelect;
const fingerprint=(x:unknown)=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const key=(value:unknown)=>{
  if(typeof value!=='string'||! /^[A-Za-z0-9._:-]{1,128}$/.test(value))throw new BadRequestException('Valid Idempotency-Key required');
  return value;
};
const clean=(value:unknown,max:number)=>{
  if(typeof value!=='string'|| !value.trim()||value.length>max||/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/u.test(value))throw new BadRequestException('Invalid support text');
  return value.normalize('NFC').trim();
};
const paging=(rawPage?:string,rawLimit?:string)=>{
  const page=rawPage??'1',limit=rawLimit??'20';
  if(typeof page!=='string'||typeof limit!=='string'||! /^[1-9]\d*$/.test(page)||! /^[1-9]\d*$/.test(limit)||Number(page)>10000||Number(limit)>50)throw new BadRequestException('Invalid pagination');
  return {page:Number(page),limit:Number(limit)};
};
@Injectable()
export class SupportService {
  constructor(private readonly prisma:PrismaService){}
  private async ensureActor(tx:Prisma.TransactionClient,actorId:string,role:Role){
    const actor=await tx.$queryRaw<{id:string}[]>`SELECT id FROM "User" WHERE id=${actorId} AND role::text=${role} FOR SHARE`;
    if(actor.length!==1)throw new ForbiddenException('Support access denied');
  }
  private async audit(tx:Prisma.TransactionClient,actorId:string,action:string,ticketId:string,metadata:Prisma.InputJsonValue){
    await tx.auditLog.create({data:{actorId,action,entityType:'SupportTicket',entityId:ticketId,metadata}});
  }
  private async response(tx:Prisma.TransactionClient,ticketId:string) {
    return tx.supportTicket.findUniqueOrThrow({where:{id:ticketId},select:detailSelect});
  }
  async create(customerId:string,dto:CreateSupportDto,rawKey:unknown){
    const idempotencyKey=key(rawKey);
    const payload={category:dto.category,subject:clean(dto.subject,120),description:clean(dto.description,2000),orderId:dto.orderId??null};
    if(payload.subject.includes('\n')|| payload.subject.includes('\r'))throw new BadRequestException('Invalid support subject');
    const requestFingerprint=fingerprint(payload);
    return this.prisma.$transaction(async tx=>{
      // Serialize creates per customer, preserving durable replay identity.
      await tx.$queryRaw`SELECT id FROM "User" WHERE id=${customerId} FOR UPDATE`;
      await this.ensureActor(tx,customerId,'CUSTOMER');
      const prior=await tx.supportTicket.findUnique({where:{customerId_idempotencyKey:{customerId,idempotencyKey}},select:{id:true,requestFingerprint:true}});
      if(prior){
        if(prior.requestFingerprint!==requestFingerprint)throw new ConflictException('Idempotency-Key already used for another support request');
        return this.response(tx,prior.id);
      }
      if(payload.orderId!==null&&!await tx.order.findFirst({where:{id:payload.orderId,customerId},select:{id:true}}))throw new NotFoundException('Order not found');
      const ticket=await tx.supportTicket.create({data:{...payload,customerId,idempotencyKey,requestFingerprint},select:{id:true}});
      await this.audit(tx,customerId,'SUPPORT_TICKET_CREATED',ticket.id,{category:payload.category,version:1,hasOrder:payload.orderId!==null});
      return this.response(tx,ticket.id);
    });
  }
  async list(actorId:string,role:Role,page?:string,limit?:string,status?:string){
    const p=paging(page,limit);
    if(status!==undefined&&(role!=='ADMIN'||!['OPEN','IN_REVIEW','RESOLVED'].includes(status)))throw new BadRequestException('Invalid support status');
    const where:Prisma.SupportTicketWhereInput={...(role==='CUSTOMER'?{customerId:actorId}:{}),...(status?{status:status as 'OPEN'|'IN_REVIEW'|'RESOLVED'}:{})};
    return this.prisma.$transaction(async tx=>{
      await this.ensureActor(tx,actorId,role);
      const items=await tx.supportTicket.findMany({where,orderBy:[{updatedAt:'desc'},{id:'desc'}],skip:(p.page-1)*p.limit,take:p.limit,select:role==='ADMIN'?adminQueueSelect:queueSelect});
      const total=await tx.supportTicket.count({where});
      return {items,total,...p};
    },{isolationLevel:Prisma.TransactionIsolationLevel.RepeatableRead});
  }
  async detail(actorId:string,role:Role,ticketId:string){
    return this.prisma.$transaction(async tx=>{
      await this.ensureActor(tx,actorId,role);
      const ticket=await tx.supportTicket.findFirst({where:{id:ticketId,...(role==='CUSTOMER'?{customerId:actorId}:{})},select:detailSelect});
      if(!ticket)throw new NotFoundException('Support ticket not found');
      if(role==='ADMIN')await this.audit(tx,actorId,'SUPPORT_TICKET_VIEWED',ticketId,{version:ticket.version});
      return ticket;
    });
  }
  async mutate(actorId:string,role:Role,ticketId:string,dto:SupportMessageDto|SupportStatusDto,rawKey:unknown,operation:'MESSAGE'|'STATUS'){
    const idempotencyKey=key(rawKey);
    if(operation==='STATUS'&&role!=='ADMIN')throw new ForbiddenException('Support access denied');
    const payload=operation==='MESSAGE'?{message:clean((dto as SupportMessageDto).message,2000)}:{status:(dto as SupportStatusDto).status};
    const hash=fingerprint({operation,expectedVersion:dto.expectedVersion,...payload});
    return this.prisma.$transaction(async tx=>{
      await this.ensureActor(tx,actorId,role);
      // Ownership is part of the lock predicate, avoiding cross-tenant lock abuse.
      const rows=role==='CUSTOMER'?
        await tx.$queryRaw<{id:string}[]>`SELECT id FROM "SupportTicket" WHERE id=${ticketId} AND "customerId"=${actorId} FOR UPDATE`:
        await tx.$queryRaw<{id:string}[]>`SELECT id FROM "SupportTicket" WHERE id=${ticketId} FOR UPDATE`;
      if(rows.length!==1)throw new NotFoundException('Support ticket not found');
      const prior=await tx.supportMutation.findUnique({where:{ticketId_actorId_idempotencyKey:{ticketId,actorId,idempotencyKey}}});
      if(prior){
        if(prior.fingerprint!==hash)throw new ConflictException('Idempotency-Key already used for another support action');
        return this.response(tx,ticketId);
      }
      const ticket=await tx.supportTicket.findUniqueOrThrow({where:{id:ticketId},select:{version:true,status:true}});
      if(ticket.version!==dto.expectedVersion)throw new ConflictException('Support ticket changed; reload before editing');
      if(ticket.status==='RESOLVED')throw new ConflictException('Support ticket is resolved');
      if(operation==='MESSAGE'){
        if(await tx.supportMessage.count({where:{ticketId}})>=100)throw new ConflictException('Support conversation message limit reached');
        await tx.supportMessage.create({data:{ticketId,authorId:actorId,authorRole:role,message:(payload as {message:string}).message}});
      }else{
        const status=(payload as {status:'IN_REVIEW'|'RESOLVED'}).status;
        if((ticket.status==='OPEN'&&status!=='IN_REVIEW')||(ticket.status==='IN_REVIEW'&&status!=='RESOLVED'))throw new ConflictException('Invalid support ticket transition');
        await tx.supportTicket.update({where:{id:ticketId},data:{status}});
      }
      await tx.supportTicket.update({where:{id:ticketId},data:{version:{increment:1}}});
      await tx.supportMutation.create({data:{ticketId,actorId,idempotencyKey,fingerprint:hash}});
      await this.audit(tx,actorId,operation==='MESSAGE'?'SUPPORT_MESSAGE_ADDED':'SUPPORT_STATUS_CHANGED',ticketId,{version:ticket.version+1,...(operation==='STATUS'?{previousStatus:ticket.status,status:(payload as {status:string}).status}:{authorRole:role})});
      return this.response(tx,ticketId);
    });
  }
}
