import { randomUUID, randomBytes } from 'node:crypto';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import type { UserRole } from '@prisma/client';
import { AppModule } from '../src/app.module.js';
import { AuthSessionService } from '../src/identity/auth-session.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { OTP_DELIVERY } from '../src/identity/otp-delivery.port.js';
import { TestOtpDeliveryService } from '../src/identity/test-otp-delivery.service.js';
import { createFixtureInternalToken } from './fixtures/admin-session.js';
import { verifyFixtureFacility, verifyFixtureProfessional } from './fixtures/verified-professional.js';

describe('Independent synthetic facility and professional verification (HTTP e2e)', () => {
  let app: INestApplication<App>, prisma: PrismaService;
  const users = new Set<string>(), pharmacies = new Set<string>();
  let sequence = 0;
  const base = '/api/v1/verification';
  const adminBase = '/api/v1/admin/verification/applications';
  const bearer = (token: string) => `Bearer ${token}`;
  const http = () => request(app.getHttpServer());
  const get = (path: string, token: string, query = {}) => http().get(path).set('Authorization', bearer(token)).query(query);
  const post = (path: string, token: string, data = {}) => http().post(path).set('Authorization', bearer(token)).send(data);
  const verificationPayload = (kind: 'FACILITY'|'PROFESSIONAL', pharmacyId: string) => ({ kind, pharmacyId,
    sourceReference: `SYNTHETIC: E2E evidence ${randomUUID()}`, sourceVersion: 'TEST-v1', expiresAt: new Date(Date.now()+86400000).toISOString() });
  const apply = (token: string, data: object) => post(`${base}/applications`, token, data);
  const decide = (token: string, id: string, decision: string, expectedVersion: number) => post(`${adminBase}/${id}/decision`, token, { decision, expectedVersion });
  const safety = { decision: 'NON_PRESCRIPTION', expectedRevision: 0, productName: 'SYNTHETIC fixture product',
    strength: 'TEST-strength', dosageForm: 'TEST-form', packageDescription: 'TEST-package', evidenceReference: 'SYNTHETIC: fixture only' };

  beforeEach(async () => {
    vi.stubEnv('SHAFAQ_OTP_HASH_SECRET', randomBytes(32).toString('hex'));
    vi.stubEnv('SHAFAQ_PRICING_CURRENCY_UNIT','NEW_LIRA');
    vi.stubEnv('SHAFAQ_PRICING_BASE_FEE','100');
    vi.stubEnv('SHAFAQ_PRICING_PER_KM','10');
    vi.stubEnv('SHAFAQ_PRICING_MAX_DISTANCE_KM','100');
    const fixture = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(OTP_DELIVERY).useClass(TestOtpDeliveryService).compile();
    app = fixture.createNestApplication();
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
    await app.init();
    prisma = app.get(PrismaService);
  });
  afterEach(async () => {
    try {
      // Isolated, fixture-only cleanup after both test identity guards.
      if(users.size) await prisma.consultation.deleteMany({where:{customerId:{in:[...users]}}});
      if(users.size) await prisma.order.deleteMany({where:{customerId:{in:[...users]}}});
      if(pharmacies.size) await prisma.pharmacy.deleteMany({where:{id:{in:[...pharmacies]}}});
      if(users.size){
        await prisma.auditLog.deleteMany({where:{actorId:{in:[...users]}}});
        await prisma.user.deleteMany({where:{id:{in:[...users]}}});
      }
    } finally { users.clear(); pharmacies.clear(); vi.unstubAllEnvs(); await app?.close(); }
  });
  async function identity(role: UserRole) {
    const user = await prisma.user.create({data:{phone:`+997${Date.now().toString().slice(-8)}${String(++sequence).padStart(3,'0')}`, role}});
    users.add(user.id);
    const token = role==='CUSTOMER' ? (await app.get(AuthSessionService).createCustomerSession(user.id)).token : await createFixtureInternalToken(app,user.id);
    return { id:user.id, token };
  }
  async function pharmacy(ownerId:string, pharmacistIds:string[], operationalStatus:'OPEN'|'CLOSED'='CLOSED') {
    const row=await prisma.pharmacy.create({data:{name:`SYNTHETIC verification pharmacy ${randomUUID()}`,latitude:35.5141,longitude:35.7767,
      approvalStatus:'APPROVED',operationalStatus,members:{create:[{userId:ownerId,role:'OWNER',status:'ACTIVE'},
        ...pharmacistIds.map(userId=>({userId,role:'PHARMACIST' as const,status:'ACTIVE' as const}))]}}});
    pharmacies.add(row.id); return row.id;
  }
  function order(token:string, pharmacyId:string, key=randomUUID()) {
    return http().post('/api/v1/orders').set('Authorization',bearer(token)).set('Idempotency-Key',key).send({pharmacyId,
      deliveryAddress:'SYNTHETIC address',deliveryLatitude:'35.5200000',deliveryLongitude:'35.7800000',
      items:[{medicineName:'SYNTHETIC product request',quantity:1}],requiresPrescription:false});
  }
  async function acceptedOrder(customer:string, owner:string, pharmacyId:string) {
    const made=(await order(customer,pharmacyId).expect(201)).body;
    await post(`/api/v1/pharmacy/assignments/${made.assignments[0].id}/accept`,owner).expect(200);
    return made;
  }

  it('requires independent role-scoped applications and admin MFA, blocks generic facility admission and unverified clinical review', async () => {
    const [owner, pharmacist, colleague, unrelated, customer, admin] = await Promise.all([
      identity('OWNER'),identity('PHARMACIST'),identity('PHARMACIST'),identity('OWNER'),identity('CUSTOMER'),identity('ADMIN')]);
    const pharmacyId=await pharmacy(owner.id,[pharmacist.id,colleague.id]);
    const otherId=await pharmacy(unrelated.id,[]);
    const facilityData=verificationPayload('FACILITY',pharmacyId);
    const professionalData=verificationPayload('PROFESSIONAL',pharmacyId);
    await post(`/api/v1/pharmacies/${pharmacyId}/open`,owner.token).expect(409);
    // Even a previously OPEN generic row is insufficient for a new admission.
    await prisma.pharmacy.update({where:{id:pharmacyId},data:{operationalStatus:'OPEN'}});
    const blocked=await order(customer.token,pharmacyId).expect(409);
    expect(blocked.body.code).toBe('FACILITY_VERIFICATION_REQUIRED');
    await prisma.pharmacy.update({where:{id:pharmacyId},data:{operationalStatus:'CLOSED'}});
    await apply(customer.token,facilityData).expect(401);
    await apply(admin.token,facilityData).expect(403);
    await apply(unrelated.token,facilityData).expect(403);
    await apply(pharmacist.token,facilityData).expect(403);
    await apply(owner.token,professionalData).expect(403);
    await apply(owner.token,{...facilityData,pharmacyId:otherId}).expect(403);
    for (const invalid of [{...facilityData,sourceReference:'UNVERIFIED official claim'}, {...facilityData,expiresAt:new Date(0).toISOString()},
      {...facilityData,expiresAt:'not-a-date'},{...facilityData,sourceVersion:''},{...facilityData,subjectUserId:pharmacist.id},
      {...facilityData,status:'APPROVED'}]) await apply(owner.token,invalid).expect(400);
    const facility=(await apply(owner.token,facilityData).expect(201)).body.data;
    expect(facility).toMatchObject({kind:'FACILITY',pharmacyId,subjectUserId:null,applicantId:owner.id,status:'PENDING',version:1,effectiveStatus:'PENDING'});
    await apply(owner.token,verificationPayload('FACILITY',pharmacyId)).expect(409);
    const professional=(await apply(pharmacist.token,professionalData).expect(201)).body.data;
    expect(professional).toMatchObject({kind:'PROFESSIONAL',subjectUserId:pharmacist.id,applicantId:pharmacist.id,status:'PENDING',version:1});
    await decide(admin.token,professional.id,'APPROVED',1).expect(409);
    await decide(owner.token,facility.id,'APPROVED',1).expect(403);
    const pendingMfa=await app.get(AuthSessionService).createPreMfaSession(admin.id);
    await decide(pendingMfa.token,facility.id,'APPROVED',1).expect(401);
    await get(`${adminBase}/${professional.id}`,pendingMfa.token).expect(401);
    const list=(await get(adminBase,admin.token,{status:'PENDING',limit:50}).expect(200)).body.data;
    const entry=list.items.find((x:{id:string})=>x.id===professional.id);
    expect(entry).toMatchObject({id:professional.id,kind:'PROFESSIONAL',pharmacyId,status:'PENDING'});
    for(const field of ['sourceReference','sourceVersion','subjectUserId','applicantId']) expect(entry).not.toHaveProperty(field);
    expect((await get(`${adminBase}/${professional.id}`,admin.token).expect(200)).body.data.sourceReference).toBe(professionalData.sourceReference);
    expect(await prisma.auditLog.count({where:{entityId:professional.id,action:'VERIFICATION_VIEWED',actorId:admin.id}})).toBe(1);
    const approvedFacility=(await decide(admin.token,facility.id,'APPROVED',1).expect(201)).body.data;
    expect(approvedFacility).toMatchObject({status:'APPROVED',effectiveStatus:'APPROVED',reviewedById:admin.id,version:2});
    await decide(admin.token,facility.id,'REVOKED',1).expect(409);
    await post(`/api/v1/pharmacies/${pharmacyId}/open`,owner.token).expect(201);
    const made=await acceptedOrder(customer.token,owner.token,pharmacyId);
    const reviewPath=`/api/v1/orders/${made.id}/items/${made.items[0].id}/safety-review`;
    const denied=await post(reviewPath,pharmacist.token,safety).expect(409);
    expect(denied.body.code).toBe('PROFESSIONAL_VERIFICATION_REQUIRED');
    await post(reviewPath,owner.token,safety).expect(403);
    const approvedProfessional=(await decide(admin.token,professional.id,'APPROVED',1).expect(201)).body.data;
    expect(approvedProfessional).toMatchObject({reviewedById:admin.id,reviewedAt:expect.any(String),status:'APPROVED',version:2});
    await post(reviewPath,colleague.token,safety).expect(409);
    await post(reviewPath,pharmacist.token,safety).expect(200);
    const mine=(await get(`${base}/mine`,pharmacist.token).expect(200)).body.data;
    expect(mine.map((x:{id:string})=>x.id).sort()).toEqual([facility.id,professional.id].sort());
    expect((await get(`${base}/mine`,owner.token).expect(200)).body.data.map((x:{id:string})=>x.id)).toEqual([facility.id]);
    expect((await get(`${base}/mine`,unrelated.token).expect(200)).body.data).toEqual([]);
    const audit=await prisma.auditLog.findMany({where:{entityId:professional.id,entityType:'ProfessionalVerification'}});
    expect(audit.map(a=>a.action).sort()).toEqual(['VERIFICATION_DECIDED','VERIFICATION_SUBMITTED','VERIFICATION_VIEWED']);
    expect(JSON.stringify(audit)).not.toContain(professionalData.sourceReference);
  });

  it('serializes revocation against clinical review, blocks fresh fulfillment, and preserves historical order data', async () => {
    const [owner, pharmacist, customer, admin]=await Promise.all([identity('OWNER'),identity('PHARMACIST'),identity('CUSTOMER'),identity('ADMIN')]);
    const pharmacyId=await pharmacy(owner.id,[pharmacist.id],'OPEN');
    const facility=await verifyFixtureFacility(prisma,pharmacyId,owner.id);
    const professional=await verifyFixtureProfessional(prisma,pharmacyId,pharmacist.id);
    const made=await acceptedOrder(customer.token,owner.token,pharmacyId);
    const reviewPath=`/api/v1/orders/${made.id}/items/${made.items[0].id}/safety-review`;
    const consultation=(await post('/api/v1/consultations',customer.token,{pharmacyId,symptoms:'SYNTHETIC fixture text',duration:'SYNTHETIC duration',age:30}).expect(201)).body.data;
    const consultationPath=`/api/v1/consultations/${consultation.id}`;
    await post(`${consultationPath}/assign`,pharmacist.token).expect(200);
    await get(consultationPath,pharmacist.token).expect(200);
    const race=await Promise.all([post(reviewPath,pharmacist.token,safety),decide(admin.token,professional.id,'REVOKED',2)]);
    await get(consultationPath,pharmacist.token).expect(409);
    await get(consultationPath,customer.token).expect(200);
    expect(race[1].status).toBe(201);
    expect([200,409]).toContain(race[0].status);
    const revoked=race[1].body.data;
    expect(revoked).toMatchObject({status:'REVOKED',version:3,revokedById:admin.id,revokedAt:expect.any(String)});
    await post(reviewPath,pharmacist.token,{...safety,expectedRevision:race[0].status===200?1:0}).expect(409);
    const quoteBody={currencyUnit:'NEW_LIRA',items:[{orderItemId:made.items[0].id,available:true,unitPrice:50}]};
    await post(`/api/v1/orders/${made.id}/quote`,owner.token,quoteBody).expect(409);
    expect(await prisma.orderItemSafetyReview.count({where:{orderItemId:made.items[0].id}})).toBe(race[0].status===200?1:0);
    expect((await prisma.order.findUniqueOrThrow({where:{id:made.id}})).status).toBe('PHARMACY_REVIEWING');
    const key=randomUUID();
    const history=(await order(customer.token,pharmacyId,key).expect(201)).body;
    await decide(admin.token,facility.id,'REVOKED',2).expect(201);
    expect((await prisma.pharmacy.findUniqueOrThrow({where:{id:pharmacyId}})).operationalStatus).toBe('CLOSED');
    await post(`/api/v1/pharmacies/${pharmacyId}/open`,owner.token).expect(409);
    expect((await order(customer.token,pharmacyId,key).expect(201)).body.id).toBe(history.id);
    expect((await get(`/api/v1/orders/${made.id}`,customer.token).expect(200)).body.id).toBe(made.id);
    await decide(admin.token,facility.id,'APPROVED',3).expect(409);
  });

  it('fails closed for expired credentials or non-test mode, and supports rejected/renewed synthetic applications without self approval', async () => {
    const [owner, pharmacist, customer, admin]=await Promise.all([identity('OWNER'),identity('PHARMACIST'),identity('CUSTOMER'),identity('ADMIN')]);
    const pharmacyId=await pharmacy(owner.id,[pharmacist.id],'OPEN');
    const first=verificationPayload('FACILITY',pharmacyId);
    const pending=(await apply(owner.token,first).expect(201)).body.data;
    await decide(admin.token,pending.id,'REJECTED',1).expect(201);
    await apply(owner.token,first).expect(409);
    const renewed=(await apply(owner.token,verificationPayload('FACILITY',pharmacyId)).expect(201)).body.data;
    await decide(admin.token,renewed.id,'APPROVED',1).expect(201);
    const professional=await verifyFixtureProfessional(prisma,pharmacyId,pharmacist.id);
    // Expire the specific fixture row without waiting or touching another facility.
    await prisma.professionalVerification.update({where:{id:professional.id},data:{expiresAt:new Date(0)}});
    const made=await acceptedOrder(customer.token,owner.token,pharmacyId);
    const reviewPath=`/api/v1/orders/${made.id}/items/${made.items[0].id}/safety-review`;
    await post(reviewPath,pharmacist.token,safety).expect(409);
    const mine=(await get(`${base}/mine`,pharmacist.token).expect(200)).body.data;
    expect(mine.find((r:{id:string})=>r.id===professional.id)).toMatchObject({status:'APPROVED',effectiveStatus:'EXPIRED'});
    const expired=(await get(adminBase,admin.token,{status:'EXPIRED',limit:50}).expect(200)).body.data.items;
    expect(expired).toEqual(expect.arrayContaining([expect.objectContaining({id:professional.id,effectiveStatus:'EXPIRED'})]));
    for(const query of [{page:0},{limit:51},{page:'-1'},{status:'INVALID'}]) await get(adminBase,admin.token,query).expect(400);
    // Simulate production mode on the already-proven isolated adapter. Credentials
    // copied into another environment cannot authorize a new clinical operation.
    vi.stubEnv('NODE_ENV','production');
    try {
      await order(customer.token,pharmacyId).expect(503);
      expect((await get(`${base}/mine`,owner.token).expect(200)).body.data).toEqual([]);
      await apply(pharmacist.token,verificationPayload('PROFESSIONAL',pharmacyId)).expect(503);
    } finally { vi.stubEnv('NODE_ENV','test'); }
    await prisma.professionalVerification.update({where:{id:renewed.id},data:{expiresAt:new Date(0)}});
    await order(customer.token,pharmacyId).expect(409);
    // A distinct source version can be submitted after expiry; an admin cannot
    // approve a request that records the same admin as applicant.
    const self=await prisma.professionalVerification.create({data:{...verificationPayload('FACILITY',pharmacyId),expiresAt:new Date(Date.now()+86400000),subjectUserId:null,applicantId:admin.id}});
    await decide(admin.token,self.id,'APPROVED',1).expect(403);
    await decide(admin.token,self.id,'REVOKED',1).expect(403);
    expect((await prisma.professionalVerification.findUniqueOrThrow({where:{id:self.id}})).status).toBe('PENDING');
    expect((await get(`/api/v1/orders/${made.id}`,customer.token).expect(200)).body.status).toBe('PHARMACY_REVIEWING');
  });
});
