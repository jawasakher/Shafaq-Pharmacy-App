import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { randomBytes } from 'node:crypto';
import { AppModule } from '../src/app.module.js';
import { AuthSessionService } from '../src/identity/auth-session.service.js';
import { OTP_DELIVERY } from '../src/identity/otp-delivery.port.js';
import { TestOtpDeliveryService } from '../src/identity/test-otp-delivery.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { verifyFixtureFacility, verifyFixtureProfessional } from './fixtures/verified-professional.js';
import { createFixtureInternalToken } from './fixtures/admin-session.js';
import type { UserRole } from '@prisma/client';

const syntheticPayload = {
  symptoms: 'Synthetic mild symptoms',
  duration: 'Synthetic duration',
  age: 24,
  currentMedications: 'Synthetic none',
  allergies: 'Synthetic none',
  additionalDetails: 'Synthetic private details',
};

describe('Consultation lifecycle and confidentiality (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let sessions: AuthSessionService;
  let otp: TestOtpDeliveryService;
  let sequence = 0;
  const phone = () =>
    `+999${Date.now().toString().slice(-8)}${String(++sequence).padStart(3, '0')}`;
  const token = (value: string) => `Bearer ${value}`;
  const api = () => request(app.getHttpServer());

  beforeAll(async () => {
    process.env.SHAFAQ_OTP_HASH_SECRET = randomBytes(32).toString('hex');
    const fixture = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(OTP_DELIVERY)
      .useClass(TestOtpDeliveryService)
      .compile();
    app = fixture.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );
    await app.init();
    prisma = app.get(PrismaService);
    sessions = app.get(AuthSessionService);
    otp = app.get(OTP_DELIVERY);
  });
  afterAll(async () => {
    await app.close();
  });

  async function createUser(role: UserRole) {
    return prisma.user.create({
      data: { phone: phone(), name: `Synthetic ${role}`, role },
    });
  }
  async function customerLogin() {
    const user = await createUser('CUSTOMER');
    const session = await sessions.createCustomerSession(user.id);
    return { user, access: session.token };
  }
  async function pharmacyFixture() {
    const owner = await createUser('OWNER');
    const pharmacist = await createUser('PHARMACIST');
    const colleague = await createUser('PHARMACIST');
    const pharmacy = await prisma.pharmacy.create({
      data: {
        name: `Synthetic consultation pharmacy ${sequence}`,
        address: 'Synthetic address',
        latitude: 0,
        longitude: 0,
        approvalStatus: 'APPROVED',
        operationalStatus: 'OPEN',
        members: {
          create: [
            { userId: owner.id, role: 'OWNER', status: 'ACTIVE' },
            { userId: pharmacist.id, role: 'PHARMACIST', status: 'ACTIVE' },
            { userId: colleague.id, role: 'PHARMACIST', status: 'ACTIVE' },
          ],
        },
      },
    });
    await verifyFixtureFacility(prisma, pharmacy.id, owner.id);
    await verifyFixtureProfessional(prisma, pharmacy.id, pharmacist.id);
    await verifyFixtureProfessional(prisma, pharmacy.id, colleague.id);
    return {
      pharmacy,
      owner,
      pharmacist,
      colleague,
      ownerAccess: (await sessions.createInternalSession(owner.id)).token,
      pharmacistAccess: (await sessions.createInternalSession(pharmacist.id))
        .token,
      colleagueAccess: (await sessions.createInternalSession(colleague.id))
        .token,
    };
  }
  async function createConsultation(access: string, pharmacyId?: string) {
    const response = await api()
      .post('/api/v1/consultations')
      .set('Authorization', token(access))
      .send({ ...syntheticPayload, ...(pharmacyId ? { pharmacyId } : {}) })
      .expect(201);
    return response.body.data.id as string;
  }
  const get = (path: string, access: string) =>
    api().get(`/api/v1${path}`).set('Authorization', token(access));
  const post = (path: string, access: string, data: object = {}) =>
    api().post(`/api/v1${path}`).set('Authorization', token(access)).send(data);

  it('creates a consultation from a mocked OTP login, with exactly one active request and valid data', async () => {
    const number = phone();
    await api()
      .post('/api/v1/auth/otp/request')
      .send({ phone: number })
      .expect(201);
    const verification = await api()
      .post('/api/v1/auth/otp/verify')
      .send({ phone: number, code: otp.getCode(number) })
      .expect(201);
    const access = verification.body.data.session.token;
    await post('/consultations', access, {
      ...syntheticPayload,
      symptoms: '  ',
    }).expect(400);
    await post('/consultations', access, {
      ...syntheticPayload,
      age: -1,
    }).expect(400);
    await post('/consultations', access, {
      ...syntheticPayload,
      status: 'COMPLETED',
    }).expect(400);
    const results = await Promise.all([
      post('/consultations', access, syntheticPayload),
      post('/consultations', access, syntheticPayload),
    ]);
    expect(results.map((r) => r.status).sort((a, b) => a - b)).toEqual([
      201, 409,
    ]);
    const { body } = await get('/consultations', access).expect(200);
    expect(body.data).toHaveLength(1);
    expect(body.data[0]).toMatchObject({ status: 'REQUESTED' });
    expect(body.data[0]).not.toHaveProperty('symptoms');
  });

  it('enforces the complete assignment/start/wait/customer response/completion state machine with private messages', async () => {
    const { access: patientAccess } = await customerLogin();
    const { access: otherPatient } = await customerLogin();
    const f = await pharmacyFixture();
    const id = await createConsultation(patientAccess, f.pharmacy.id);
    const path = `/consultations/${id}`;
    const pending = (
      await get('/pharmacy/consultations', f.pharmacistAccess).expect(200)
    ).body.data.find((entry: { id: string }) => entry.id === id);
    expect(pending).toMatchObject({ status: 'REQUESTED', canRead: false });
    for (const field of [
      'symptoms',
      'customer',
      'customerId',
      'additionalDetails',
      'messages',
    ])
      expect(pending).not.toHaveProperty(field);
    await get(path, f.pharmacistAccess).expect(403);
    await get(`${path}/messages`, f.pharmacistAccess).expect(403);
    await get(path, otherPatient).expect(403);
    await post(`${path}/assign`, f.pharmacistAccess)
      .expect(200)
      .expect(({ body }) => {
        expect(body.data.status).toBe('ASSIGNED');
        expect(body.data).not.toHaveProperty('symptoms');
      });
    await post(`${path}/messages`, f.pharmacistAccess, {
      content: 'Synthetic too early',
    }).expect(409);
    await get(path, f.pharmacistAccess)
      .expect(200)
      .expect(({ body }) => {
        expect(body.data.symptoms).toBe(syntheticPayload.symptoms);
        expect(body.data.customer).not.toHaveProperty('phone');
      });
    await get(path, f.ownerAccess).expect(403);
    await get(`${path}/messages`, f.colleagueAccess).expect(403);
    const admin = await createUser('ADMIN');
    const adminAccess = await createFixtureInternalToken(app, admin.id);
    await get(path, adminAccess).expect(403);
    await get(`${path}/messages`, adminAccess).expect(403);
    const driver = await createUser('DRIVER');
    const driverAccess = (await sessions.createInternalSession(driver.id))
      .token;
    await get(path, driverAccess).expect(403);
    await post(`${path}/start`, patientAccess).expect(401);
    await post(`${path}/start`, f.pharmacistAccess)
      .expect(200)
      .expect(({ body }) => expect(body.data.status).toBe('IN_PROGRESS'));
    await post(`${path}/messages`, f.pharmacistAccess, {
      content: '  ',
    }).expect(400);
    await post(`${path}/messages`, f.pharmacistAccess, {
      content: 'Synthetic pharmacist response',
    }).expect(200);
    await post(`${path}/wait-for-customer`, f.pharmacistAccess)
      .expect(200)
      .expect(({ body }) =>
        expect(body.data.status).toBe('WAITING_FOR_CUSTOMER'),
      );
    await post(`${path}/complete`, f.pharmacistAccess).expect(409);
    await post(`${path}/messages`, patientAccess, {
      content: 'Synthetic patient response',
    }).expect(200);
    await get(path, patientAccess)
      .expect(200)
      .expect(({ body }) => expect(body.data.status).toBe('IN_PROGRESS'));
    await get(`${path}/messages`, patientAccess)
      .expect(200)
      .expect(({ body }) =>
        expect(body.data.map((m: { content: string }) => m.content)).toEqual([
          'Synthetic pharmacist response',
          'Synthetic patient response',
        ]),
      );
    await post(`${path}/complete`, f.pharmacistAccess)
      .expect(200)
      .expect(({ body }) => expect(body.data.status).toBe('COMPLETED'));
    await post(`${path}/messages`, patientAccess, {
      content: 'Synthetic late message',
    }).expect(409);
    await post(`${path}/cancel`, patientAccess).expect(409);
    await get(`${path}/messages`, f.pharmacistAccess).expect(200);
    await createConsultation(patientAccess, f.pharmacy.id);
  });

  it('limits owner assignment targets to active pharmacists of the eligible pharmacy and never returns clinical content', async () => {
    const f = await pharmacyFixture();
    const foreign = await pharmacyFixture();
    const { access } = await customerLogin();
    const id = await createConsultation(access, f.pharmacy.id);
    const path = `/consultations/${id}`;
    await get(
      `/pharmacy/consultations/${id}/eligible-pharmacists`,
      foreign.ownerAccess,
    ).expect(403);
    const eligible = (
      await get(
        `/pharmacy/consultations/${id}/eligible-pharmacists`,
        f.ownerAccess,
      ).expect(200)
    ).body.data;
    expect(eligible.map((u: { id: string }) => u.id).sort()).toEqual(
      [f.pharmacist.id, f.colleague.id].sort(),
    );
    expect(
      eligible.every((u: object) => !('phone' in u) && !('email' in u)),
    ).toBe(true);
    await post(`${path}/assign`, foreign.ownerAccess, {
      pharmacistId: foreign.pharmacist.id,
    }).expect(403);
    await post(`${path}/assign`, f.ownerAccess, {
      pharmacistId: foreign.pharmacist.id,
    }).expect(403);
    await post(`${path}/assign`, f.ownerAccess).expect(403);
    await post(`${path}/assign`, f.pharmacistAccess, {
      pharmacistId: f.colleague.id,
    }).expect(403);
    await post(`${path}/assign`, f.ownerAccess, {
      pharmacistId: f.pharmacist.id,
    })
      .expect(200)
      .expect(({ body }) => {
        expect(body.data.status).toBe('ASSIGNED');
        expect(body.data).not.toHaveProperty('symptoms');
      });
    await get(path, f.ownerAccess).expect(403);
    await get(path, f.pharmacistAccess).expect(200);
    await get(path, f.colleagueAccess).expect(403);
  });

  it('allows only one concurrent pharmacist assignment and creates one history record', async () => {
    const f = await pharmacyFixture();
    const { access } = await customerLogin();
    const id = await createConsultation(access, f.pharmacy.id);
    const responses = await Promise.all([
      post(`/consultations/${id}/assign`, f.pharmacistAccess),
      post(`/consultations/${id}/assign`, f.colleagueAccess),
    ]);
    expect(responses.map((r) => r.status).sort((a, b) => a - b)).toEqual([
      200, 409,
    ]);
    expect(
      await prisma.consultationAssignmentHistory.count({
        where: { consultationId: id },
      }),
    ).toBe(1);
    expect(
      (await prisma.consultation.findUniqueOrThrow({ where: { id } })).status,
    ).toBe('ASSIGNED');
  });

  it('cancels a request before start, allows new requests, and denies invalid post-cancellation transitions', async () => {
    const f = await pharmacyFixture();
    const { access } = await customerLogin();
    const id = await createConsultation(access, f.pharmacy.id);
    await post(`/consultations/${id}/assign`, f.pharmacistAccess).expect(200);
    await post(`/consultations/${id}/cancel`, access)
      .expect(200)
      .expect(({ body }) => expect(body.data.status).toBe('CANCELLED'));
    await post(`/consultations/${id}/start`, f.pharmacistAccess).expect(409);
    await post(`/consultations/${id}/messages`, access, {
      content: 'Synthetic cancelled',
    }).expect(409);
    expect(
      (
        await prisma.consultationAssignmentHistory.findFirstOrThrow({
          where: { consultationId: id },
        })
      ).unassignedAt,
    ).not.toBeNull();
    await createConsultation(access);
  });

  it('rejects assigned-pharmacist detail/message access after membership deactivation or pharmacy suspension', async () => {
    const f = await pharmacyFixture();
    const { access } = await customerLogin();
    const id = await createConsultation(access, f.pharmacy.id);
    await post(`/consultations/${id}/assign`, f.pharmacistAccess).expect(200);
    await post(`/consultations/${id}/start`, f.pharmacistAccess).expect(200);
    await prisma.pharmacyMember.update({
      where: {
        pharmacyId_userId: {
          pharmacyId: f.pharmacy.id,
          userId: f.pharmacist.id,
        },
      },
      data: { status: 'INACTIVE' },
    });
    await get(`/consultations/${id}`, f.pharmacistAccess).expect(403);
    await get(`/consultations/${id}/messages`, f.pharmacistAccess).expect(403);
    await prisma.pharmacyMember.update({
      where: {
        pharmacyId_userId: {
          pharmacyId: f.pharmacy.id,
          userId: f.pharmacist.id,
        },
      },
      data: { status: 'ACTIVE' },
    });
    await prisma.pharmacy.update({
      where: { id: f.pharmacy.id },
      data: { approvalStatus: 'SUSPENDED', operationalStatus: 'CLOSED' },
    });
    await post(`/consultations/${id}/messages`, f.pharmacistAccess, {
      content: 'Synthetic revoked',
    }).expect(403);
    expect(
      await prisma.chatMessage.count({ where: { consultationId: id } }),
    ).toBe(0);
  });
  it('serializes competing completion and message mutations without post-completion messages', async () => {
    const f = await pharmacyFixture();
    const { access } = await customerLogin();
    const id = await createConsultation(access, f.pharmacy.id);
    await post(`/consultations/${id}/assign`, f.pharmacistAccess).expect(200);
    await post(`/consultations/${id}/start`, f.pharmacistAccess).expect(200);
    const responses = await Promise.all([
      post(`/consultations/${id}/complete`, f.pharmacistAccess),
      post(`/consultations/${id}/messages`, access, {
        content: 'Synthetic racing message',
      }),
    ]);
    expect(responses[0].status).toBe(200);
    expect([200, 409]).toContain(responses[1].status);
    const messages = await prisma.chatMessage.findMany({
      where: { consultationId: id },
    });
    expect(messages).toHaveLength(responses[1].status === 200 ? 1 : 0);
    await post(`/consultations/${id}/messages`, access, {
      content: 'Synthetic after complete',
    }).expect(409);
  });
  it('fails closed without disclosing clinical text on database outage', async () => {
    const { access } = await customerLogin();
    const secretSynthetic = 'Synthetic confidential database error detail';
    const spy = vi
      .spyOn(prisma, '$transaction')
      .mockRejectedValueOnce(new Error(secretSynthetic));
    try {
      await get('/consultations', access)
        .expect(503)
        .expect(({ body }) => {
          expect(JSON.stringify(body)).not.toContain(secretSynthetic);
        });
    } finally {
      spy.mockRestore();
    }
    const mutation = vi
      .spyOn(prisma, '$transaction')
      .mockRejectedValueOnce(new Error(secretSynthetic));
    try {
      await post('/consultations', access, syntheticPayload)
        .expect(503)
        .expect(({ body }) => {
          expect(JSON.stringify(body)).not.toContain(secretSynthetic);
        });
    } finally {
      mutation.mockRestore();
    }
  });
});
