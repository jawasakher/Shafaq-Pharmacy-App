import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { createHmac, randomBytes } from 'node:crypto';
import { AppModule } from '../src/app.module.js';
import { AuthSessionService } from '../src/identity/auth-session.service.js';
import { OTP_DELIVERY } from '../src/identity/otp-delivery.port.js';
import { TestOtpDeliveryService } from '../src/identity/test-otp-delivery.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { verifyFixtureFacility } from './fixtures/verified-professional.js';
import { createFixtureInternalToken } from './fixtures/admin-session.js';
import type { UserRole } from '@prisma/client';

// Independent RFC 6238 calculation for generated synthetic enrollment seeds.
function totp(secret: string, counter: number) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = 0,
    value = 0;
  const bytes: number[] = [];
  for (const c of secret) {
    value = (value << 5) | alphabet.indexOf(c);
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  const b = Buffer.alloc(8);
  b.writeBigUInt64BE(BigInt(counter));
  const h = createHmac('sha1', Buffer.from(bytes)).update(b).digest();
  return String(
    (h.readUInt32BE(h[h.length - 1] & 15) & 0x7fffffff) % 1000000,
  ).padStart(6, '0');
}
const counter = () => Math.floor(Date.now() / 30000);

describe('Final administration and MFA acceptance', () => {
  let app: INestApplication<App>,
    prisma: PrismaService,
    sessions: AuthSessionService,
    otp: TestOtpDeliveryService;
  let seq = 0;
  const phone = () =>
    `+998${Date.now().toString().slice(-8)}${String(++seq).padStart(3, '0')}`;
  const api = () => request(app.getHttpServer());
  const bearer = (value: string) => `Bearer ${value}`;
  const get = (path: string, access: string) =>
    api().get(`/api/v1${path}`).set('Authorization', bearer(access));
  const post = (path: string, access: string, data: object = {}) =>
    api()
      .post(`/api/v1${path}`)
      .set('Authorization', bearer(access))
      .send(data);
  const patch = (path: string, access: string, data: object) =>
    api()
      .patch(`/api/v1${path}`)
      .set('Authorization', bearer(access))
      .send(data);
  beforeAll(async () => {
    process.env.SHAFAQ_OTP_HASH_SECRET = randomBytes(32).toString('hex');
    process.env.SHAFAQ_STORAGE_SIGNING_SECRET = randomBytes(32).toString('hex');
    const module = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(OTP_DELIVERY)
      .useClass(TestOtpDeliveryService)
      .compile();
    app = module.createNestApplication();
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
  const user = (role: UserRole) =>
    prisma.user.create({
      data: { phone: phone(), name: `Synthetic ${role}`, role },
    });
  const admin = async () => {
    const u = await user('ADMIN');
    return { user: u, access: await createFixtureInternalToken(app, u.id) };
  };
  it('binds MFA enrollment to one PRE_MFA session, makes setup idempotent and revokes other pending sessions', async () => {
    const number = phone(),
      email = `admin-${randomBytes(8).toString('hex')}@example.invalid`;
    const u = await prisma.user.create({
      data: {
        phone: number,
        email,
        role: 'ADMIN',
        name: 'Synthetic MFA admin',
      },
    });
    await api()
      .post('/api/v1/auth/otp/request')
      .send({ phone: number, email, purpose: 'INTERNAL' })
      .expect(201);
    const verify = await api()
      .post('/api/v1/auth/otp/verify')
      .send({
        phone: number,
        email,
        code: otp.getCode(email),
        purpose: 'INTERNAL',
      })
      .expect(201)
      .expect('Cache-Control', 'no-store');
    expect(verify.body.data.requiresMfa).toBe(true);
    expect(verify.body.data.setupRequired).toBe(true);
    const a = verify.body.data.session.token,
      b = (await sessions.createPreMfaSession(u.id)).token;
    await get('/admin/dashboard/metrics', a).expect(401);
    const sa = (
      await post('/auth/mfa/setup', a)
        .expect(201)
        .expect('Cache-Control', 'no-store')
    ).body.data.secret as string;
    const saAgain = (await post('/auth/mfa/setup', a).expect(201)).body.data
      .secret as string;
    const sb = (await post('/auth/mfa/setup', b).expect(201)).body.data
      .secret as string;
    expect(saAgain).toBe(sa);
    expect(sb).not.toBe(sa);
    expect(
      (await prisma.user.findUniqueOrThrow({ where: { id: u.id } })).mfaSecret,
    ).toBeNull();
    const deniedCodes = new Set(
      [-2, -1, 0, 1, 2].map((n) => totp(sb, counter() + n)),
    );
    const cross = [0, 1, -1]
      .map((n) => totp(sa, counter() + n))
      .find((c) => !deniedCodes.has(c));
    expect(cross).toBeDefined();
    await post('/auth/mfa/enable', b, { code: cross }).expect(401);
    const codeCounter = counter(),
      code = totp(sa, codeCounter);
    const enabled = await post('/auth/mfa/enable', a, { code })
      .expect(201)
      .expect('Cache-Control', 'no-store');
    const access = enabled.body.data.session.token;
    await get('/admin/dashboard/metrics', access).expect(200);
    await get('/admin/dashboard/metrics', a).expect(401);
    await post('/auth/mfa/enable', b, { code }).expect(401);
    const stored = await prisma.user.findUniqueOrThrow({ where: { id: u.id } });
    expect(stored.mfaEnabled).toBe(true);
    expect(stored.mfaSecret).not.toBe(sa);
    expect(stored.mfaLastCounter).toBe(codeCounter);
    expect(
      await prisma.authSession.count({
        where: { userId: u.id, type: 'PRE_MFA', revokedAt: null },
      }),
    ).toBe(0);
    expect(
      await prisma.auditLog.count({
        where: { actorId: u.id, action: 'ADMIN_MFA_ENROLLED' },
      }),
    ).toBe(1);
    await api()
      .post('/api/v1/auth/otp/request')
      .send({ phone: number, email, purpose: 'INTERNAL' })
      .expect(201);
    const relog = await api()
      .post('/api/v1/auth/otp/verify')
      .send({
        phone: number,
        email,
        code: otp.getCode(email),
        purpose: 'INTERNAL',
      })
      .expect(201);
    expect(relog.body.data.setupRequired).toBe(false);
    const pre = relog.body.data.session.token;
    await post('/auth/mfa/verify', pre, { code }).expect(401);
    const fresh = await post('/auth/mfa/verify', pre, {
      code: totp(sa, Math.max(counter(), codeCounter + 1)),
    }).expect(201);
    await get('/admin/dashboard/metrics', fresh.body.data.session.token).expect(
      200,
    );
  });
  it('cancels a PRE_MFA enrollment token and atomically revokes authenticated sessions and local device registrations', async () => {
    const u = await user('ADMIN');
    const pre = await sessions.createPreMfaSession(u.id);
    await post('/auth/mfa/setup', pre.token).expect(201);
    await post('/auth/mfa/cancel', pre.token).expect(201);
    await post('/auth/mfa/setup', pre.token).expect(401);
    const cancelled = await prisma.authSession.findUniqueOrThrow({
      where: { id: pre.sessionId },
    });
    expect(cancelled.revokedAt).not.toBeNull();
    expect(cancelled.mfaSetupSecret).toBeNull();
    const a = await admin();
    await prisma.deviceToken.create({
      data: {
        userId: a.user.id,
        token: `synthetic-test-${a.user.id}`,
        platform: 'test',
      },
    });
    const spy = vi
      .spyOn(prisma, '$transaction')
      .mockRejectedValueOnce(new Error('synthetic outage'));
    try {
      await post('/auth/logout', a.access).expect(503);
    } finally {
      spy.mockRestore();
    }
    await get('/admin/dashboard/metrics', a.access).expect(200);
    expect(
      await prisma.deviceToken.count({ where: { userId: a.user.id } }),
    ).toBe(1);
    await post('/auth/logout', a.access).expect(201);
    await get('/admin/dashboard/metrics', a.access).expect(401);
    expect(
      await prisma.deviceToken.count({ where: { userId: a.user.id } }),
    ).toBe(0);
    expect(
      await prisma.auditLog.count({
        where: { actorId: a.user.id, action: 'SESSION_REVOKED' },
      }),
    ).toBe(1);
  });
  it('returns metadata-only admin inventories, validates pagination, and denies unauthorized roles', async () => {
    const a = await admin(),
      customer = await user('CUSTOMER'),
      owner = await user('OWNER'),
      driver = await user('DRIVER');
    const c = (await sessions.createCustomerSession(customer.id)).token,
      o = (await sessions.createInternalSession(owner.id)).token,
      d = (await sessions.createInternalSession(driver.id)).token;
    for (const path of [
      '/admin/dashboard/metrics',
      '/admin/users',
      '/admin/orders',
      '/admin/pharmacies',
      '/admin/drivers',
      '/admin/audit-logs',
      '/admin/transfers',
      '/admin/deliveries',
      '/admin/consultations',
    ]) {
      await get(path, c).expect(401);
      await get(path, o).expect(403);
      await get(path, d).expect(403);
      await get(path, a.access).expect(200);
    }
    await get('/admin/users?page=NaN', a.access).expect(400);
    await get('/admin/users?limit=51', a.access).expect(400);
    await get('/admin/users?page=1foo', a.access).expect(400);
    const paginated = await get('/admin/users?page=1&limit=1', a.access).expect(
      200,
    );
    expect(paginated.body.data.items).toHaveLength(1);
    expect(paginated.body.data.pagination.limit).toBe(1);
    for (const key of ['phone', 'email', 'mfaSecret', 'mfaEnabled'])
      expect(paginated.body.data.items[0]).not.toHaveProperty(key);
    const entry = await prisma.auditLog.create({
      data: {
        actorId: a.user.id,
        action: 'SYNTHETIC_AUDIT_PRIVACY',
        entityType: 'Consultation',
        entityId: 'synthetic-id',
        metadata: { clinical: 'synthetic private text' },
      },
    });
    const logs = await get('/admin/audit-logs?limit=50', a.access).expect(200);
    const row = logs.body.data.items.find(
      (r: { id: string }) => r.id === entry.id,
    );
    expect(row).toBeDefined();
    expect(row).not.toHaveProperty('metadata');
    expect(JSON.stringify(row)).not.toContain('synthetic private text');
  });
  it('enforces audited admin-only pharmacy and driver approval lifecycle with no inferred availability or custody action', async () => {
    const a = await admin(),
      owner = await user('OWNER'),
      driver = await user('DRIVER');
    const ownerAccess = (await sessions.createInternalSession(owner.id)).token;
    const p = await prisma.pharmacy.create({
      data: {
        name: 'Synthetic admin pharmacy',
        latitude: 0,
        longitude: 0,
        approvalStatus: 'PENDING_APPROVAL',
        operationalStatus: 'CLOSED',
        members: {
          create: { userId: owner.id, role: 'OWNER', status: 'ACTIVE' },
        },
      },
    });
    const pp = `/admin/pharmacies/${p.id}/approval`;
    await patch(pp, ownerAccess, { approvalStatus: 'APPROVED' }).expect(403);
    await patch(pp, a.access, { approvalStatus: 'SUSPENDED' }).expect(409);
    await patch(pp, a.access, { approvalStatus: 'APPROVED' }).expect(200);
    await verifyFixtureFacility(prisma, p.id, owner.id);
    await post(`/pharmacies/admin/${p.id}/open`, a.access).expect(201);
    await patch(pp, a.access, { approvalStatus: 'SUSPENDED' })
      .expect(200)
      .expect(({ body }) => expect(body.data.operationalStatus).toBe('CLOSED'));
    await patch(pp, a.access, { approvalStatus: 'APPROVED' })
      .expect(200)
      .expect(({ body }) => expect(body.data.operationalStatus).toBe('CLOSED'));
    expect(
      await prisma.auditLog.count({
        where: {
          actorId: a.user.id,
          entityId: p.id,
          action: 'PHARMACY_APPROVAL_CHANGED',
        },
      }),
    ).toBe(3);
    expect(
      await prisma.auditLog.count({
        where: {
          actorId: a.user.id,
          entityId: p.id,
          action: 'PHARMACY_OPERATION_CHANGED',
        },
      }),
    ).toBe(1);
    const d = await prisma.driver.create({ data: { userId: driver.id } }),
      dp = `/admin/drivers/${d.id}/approval`;
    await patch(dp, a.access, { approvalStatus: 'APPROVED' })
      .expect(200)
      .expect(({ body }) => expect(body.data.availability).toBe('OFFLINE'));
    const driverAccess = (await sessions.createInternalSession(driver.id))
      .token;
    await prisma.driver.update({
      where: { id: d.id },
      data: { availability: 'BUSY' },
    });
    await patch(dp, a.access, { approvalStatus: 'SUSPENDED' }).expect(409);
    await prisma.driver.update({
      where: { id: d.id },
      data: { availability: 'AVAILABLE' },
    });
    await patch(dp, a.access, { approvalStatus: 'SUSPENDED' })
      .expect(200)
      .expect(({ body }) => expect(body.data.availability).toBe('OFFLINE'));
    await get('/me', driverAccess).expect(401);
    await patch(dp, a.access, { approvalStatus: 'APPROVED' })
      .expect(200)
      .expect(({ body }) => expect(body.data.availability).toBe('OFFLINE'));
    expect(
      await prisma.auditLog.count({
        where: {
          actorId: a.user.id,
          entityId: d.id,
          action: 'DRIVER_APPROVAL_CHANGED',
        },
      }),
    ).toBe(3);
  });
  it('returns only approved public pharmacy details with current operational status and no hidden fields', async () => {
    const fixtures = await Promise.all(
      (['APPROVED', 'PENDING_APPROVAL', 'REJECTED', 'SUSPENDED'] as const).map(
        (approvalStatus) =>
          prisma.pharmacy.create({
            data: {
              name: `Synthetic ${approvalStatus}`,
              address: 'Synthetic address',
              latitude: 0,
              longitude: 0,
              approvalStatus,
              operationalStatus: 'CLOSED',
            },
          }),
      ),
    );
    const approved = fixtures[0],
      detail = await api().get(`/api/v1/pharmacies/${approved.id}`).expect(200);
    expect(detail.body.data).toMatchObject({
      id: approved.id,
      approvalStatus: 'APPROVED',
      operationalStatus: 'CLOSED',
    });
    expect(Object.keys(detail.body.data).sort()).toEqual(
      [
        'id',
        'name',
        'phone',
        'address',
        'latitude',
        'longitude',
        'approvalStatus',
        'operationalStatus',
      ].sort(),
    );
    for (const fixture of fixtures.slice(1))
      await api().get(`/api/v1/pharmacies/${fixture.id}`).expect(404);
    await api().get('/api/v1/pharmacies/nonexistent-synthetic-id').expect(404);
    await prisma.pharmacy.update({
      where: { id: approved.id },
      data: { operationalStatus: 'OPEN' },
    });
    await api()
      .get(`/api/v1/pharmacies/${approved.id}`)
      .expect(200)
      .expect(({ body }) => expect(body.data.operationalStatus).toBe('OPEN'));
    const spy = vi
      .spyOn(prisma.pharmacy, 'findFirst')
      .mockRejectedValueOnce(new Error('synthetic outage'));
    try {
      await api().get(`/api/v1/pharmacies/${approved.id}`).expect(503);
    } finally {
      spy.mockRestore();
    }
  });
});
