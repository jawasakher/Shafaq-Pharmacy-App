import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { AuthSessionService } from '../src/identity/auth-session.service.js';
import { OTP_DELIVERY } from '../src/identity/otp-delivery.port.js';
import { TestOtpDeliveryService } from '../src/identity/test-otp-delivery.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { verifyFixtureFacility, verifyFixtureProfessional } from './fixtures/verified-professional.js';
import { createFixtureInternalToken } from './fixtures/admin-session.js';

describe('P0 authorization boundaries across roles', () => {
    let app: INestApplication;
    let prisma: PrismaService;
    let sessions: AuthSessionService;
    const userIds = new Set<string>(), pharmacyIds = new Set<string>(), consultationIds = new Set<string>();
    beforeAll(async () => {
      process.env.SHAFAQ_OTP_HASH_SECRET = randomBytes(32).toString('hex');
      const module = await Test.createTestingModule({ imports: [AppModule] }).overrideProvider(OTP_DELIVERY).useClass(TestOtpDeliveryService).compile();
      app = module.createNestApplication();
      app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
      await app.init();
      prisma = app.get(PrismaService);
      sessions = app.get(AuthSessionService);
    });
    afterEach(async () => {
      await prisma.consultation.deleteMany({ where: { id: { in: [...consultationIds] } } });
      await prisma.pharmacy.deleteMany({ where: { id: { in: [...pharmacyIds] } } });
      await prisma.user.deleteMany({ where: { id: { in: [...userIds] } } });
      userIds.clear(); pharmacyIds.clear(); consultationIds.clear();
    });
    afterAll(async () => { await app.close(); });
    async function user(role: 'CUSTOMER' | 'OWNER' | 'PHARMACIST' | 'DRIVER' | 'ADMIN') {
      const id = randomUUID(); userIds.add(id);
      const created = await prisma.user.create({ data: { id, phone: `+963${randomInt(900000000,1000000000)}`, role, name: 'Synthetic account' } });
      const token = role === 'CUSTOMER' ? (await sessions.createCustomerSession(id)).token : await createFixtureInternalToken(app, id);
      return { ...created, token };
    }
    async function pharmacy() {
      const id = randomUUID(); pharmacyIds.add(id);
      const fixture = await prisma.pharmacy.create({ data: { id, name: 'Synthetic authorized pharmacy', latitude: 35.5, longitude: 35.7, approvalStatus: 'APPROVED', operationalStatus: 'OPEN' } });
      await verifyFixtureFacility(prisma, id);
      return fixture;
    }
    async function membership(pharmacyId: string,userId: string,role: 'OWNER' | 'PHARMACIST') {
      const fixture = await prisma.pharmacyMember.create({ data: { pharmacyId, userId, role, status: 'ACTIVE' } });
      if (role === 'PHARMACIST') await verifyFixtureProfessional(prisma, pharmacyId, userId);
      return fixture;
    }
    function get(url: string, token: string) { return request(app.getHttpServer()).get(url).set('Authorization',`Bearer ${token}`); }
    function post(url: string, token: string, body: Record<string,unknown>) { return request(app.getHttpServer()).post(url).set('Authorization',`Bearer ${token}`).send(body); }
    async function createConsultation(token: string, pharmacyId: string) {
      const response = await post('/api/v1/consultations',token,{ pharmacyId, symptoms:'private synthetic clinical content', duration:'synthetic duration', age:35 }).expect(201);
      const id = response.body.data.id as string; consultationIds.add(id); return id;
    }
    it('does not disclose consultation content to owners, admins, drivers, other customers or unassigned staff; allows the assigned pharmacist and customer', async () => {
      const [customer,other,owner,pharmacist,otherStaff,outside,admin,driver] = await Promise.all([
        user('CUSTOMER'),user('CUSTOMER'),user('OWNER'),user('PHARMACIST'),user('PHARMACIST'),user('PHARMACIST'),user('ADMIN'),user('DRIVER'),
      ]);
      const a=await pharmacy(), b=await pharmacy();
      await membership(a.id,owner.id,'OWNER');await membership(a.id,pharmacist.id,'PHARMACIST');
      await membership(a.id,otherStaff.id,'PHARMACIST');await membership(b.id,outside.id,'PHARMACIST');
      const id=await createConsultation(customer.token,a.id), messages=`/api/v1/consultations/${id}/messages`, assign=`/api/v1/consultations/${id}/assign`;
      for(const token of [owner.token,pharmacist.token,otherStaff.token]) {
        const list=await get('/api/v1/pharmacy/consultations',token).expect(200);
        const row=list.body.data.find((r: {id:string})=>r.id===id);
        expect(row).toMatchObject({id,status:'REQUESTED'});
        for (const key of ['symptoms','customer','messages','customerId','age','allergies','additionalDetails']) expect(row).not.toHaveProperty(key);
      }
      const outsideList=await get('/api/v1/pharmacy/consultations',outside.token).expect(200);
      expect(outsideList.body.data.some((r: {id:string})=>r.id===id)).toBe(false);
      await post(assign,owner.token,{}).expect(403);
      await post(assign,owner.token,{pharmacistId:outside.id}).expect(403);
      await post(assign,outside.token,{}).expect(403);
      for (const token of [owner.token,pharmacist.token,otherStaff.token,outside.token,admin.token,driver.token,other.token]) await get(messages,token).expect(403);
      const assignment=await post(assign,owner.token,{pharmacistId:pharmacist.id}).expect(200);
      expect(assignment.body.data.status).toBe('ASSIGNED');expect(assignment.body.data).not.toHaveProperty('symptoms');
      const clinicalList=await get('/api/v1/pharmacy/consultations',pharmacist.token).expect(200);
      const assignedRow=clinicalList.body.data.find((r: {id:string})=>r.id===id);
      expect(assignedRow).toMatchObject({status:'ASSIGNED',canRead:true});expect(assignedRow).not.toHaveProperty('symptoms');
      const detail=await get(`/api/v1/consultations/${id}`,pharmacist.token).expect(200);
      expect(detail.body.data).toMatchObject({symptoms:'private synthetic clinical content'});
      await post(messages,customer.token,{content:'Synthetic pre-start message'}).expect(409);
      await post(`/api/v1/consultations/${id}/start`,pharmacist.token,{}).expect(200);
      await post(messages,customer.token,{content:'Synthetic patient message'}).expect(200);
      await post(messages,pharmacist.token,{content:'Synthetic pharmacist message'}).expect(200);
      const clinical=await get(messages,pharmacist.token).expect(200);expect(clinical.body.data).toHaveLength(2);
      await get(messages,customer.token).expect(200);
      for (const token of [owner.token,otherStaff.token,outside.token,admin.token,driver.token,other.token]) {
        await get(messages,token).expect(403);await post(messages,token,{content:'Forbidden synthetic message'}).expect(403);
      }
      const adminMetadata=await get('/api/v1/admin/consultations',admin.token).expect(200);
      const meta=adminMetadata.body.data.items.find((r: {id:string})=>r.id===id);
      expect(meta).toBeDefined();expect(meta).not.toHaveProperty('symptoms');expect(meta).not.toHaveProperty('messages');
      await get('/api/v1/admin/dashboard/metrics',customer.token).expect(401);
      await get('/api/v1/driver/offers',driver.token).expect(403);
      await prisma.pharmacyMember.updateMany({where:{pharmacyId:a.id,userId:pharmacist.id},data:{status:'INACTIVE'}});
      await get(messages,pharmacist.token).expect(403);
      await post(messages,pharmacist.token,{content:'Revoked membership'}).expect(403);
    });
    it('only one eligible pharmacist may win concurrent consultation claims', async () => {
      const [customer,a,b]=await Promise.all([user('CUSTOMER'),user('PHARMACIST'),user('PHARMACIST')]);
      const p=await pharmacy();await membership(p.id,a.id,'PHARMACIST');await membership(p.id,b.id,'PHARMACIST');
      const id=await createConsultation(customer.token,p.id);const path=`/api/v1/consultations/${id}/assign`;
      const replies=await Promise.all([post(path,a.token,{}),post(path,b.token,{})]);
      expect(replies.map(r=>r.status).sort()).toEqual([200,409]);
      expect(await prisma.consultationAssignmentHistory.count({where:{consultationId:id}})).toBe(1);
      const final=await prisma.consultation.findUniqueOrThrow({where:{id}});
      expect([a.id,b.id]).toContain(final.pharmacistId);
      const other=final.pharmacistId===a.id?b:a;
      await get(`/api/v1/consultations/${id}/messages`,other.token).expect(403);
    });
});
