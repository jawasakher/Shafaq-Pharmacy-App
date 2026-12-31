import { createHmac, randomBytes } from 'node:crypto';
import { vi } from 'vitest';
import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { App } from 'supertest/types.js';
import { AppModule } from '../src/app.module.js';
import { TestOtpDeliveryService } from '../src/identity/test-otp-delivery.service.js';
import { OTP_DELIVERY } from '../src/identity/otp-delivery.port.js';
import { AuthRateLimitService } from '../src/identity/auth-rate-limit.service.js';
import { AuthSessionService } from '../src/identity/auth-session.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { createFixtureInternalToken } from './fixtures/admin-session.js';
import { TotpService } from '../src/identity/totp.service.js';

// Independent RFC 4226/6238 fixture from a public test secret, not a bypass.
const testTotpSecret = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
function fixtureTotpCode(counter: number) {
  const buffer = Buffer.alloc(8);
  buffer.writeBigUInt64BE(BigInt(counter));
  const hash = createHmac('sha1', Buffer.from('12345678901234567890', 'ascii')).update(buffer).digest();
  return String((hash.readUInt32BE(hash[hash.length - 1] & 15) & 0x7fffffff) % 1000000).padStart(6, '0');
}

describe('Identity authentication (e2e)', () => {
  let app: INestApplication<App>;
  let phoneSequence = 0;

  const nextTestPhone = () =>
    `+963991${Date.now().toString().slice(-6)}${++phoneSequence}`;

  let otpDelivery: TestOtpDeliveryService;
  let prisma: PrismaService;
  let sessions: AuthSessionService;

  // Unique synthetic secret per test creates distinct HMAC buckets without resetting database data.
  beforeEach(() => { process.env.SHAFAQ_OTP_HASH_SECRET = randomBytes(32).toString('hex'); });

  beforeAll(async () => {
    process.env.SHAFAQ_OTP_HASH_SECRET = randomBytes(32).toString('hex');
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(OTP_DELIVERY)
      .useClass(TestOtpDeliveryService)
      .compile();

    app = moduleFixture.createNestApplication();

    await app.init();

    otpDelivery = app.get<TestOtpDeliveryService>(OTP_DELIVERY);
    prisma = app.get(PrismaService);
    sessions = app.get(AuthSessionService);
  });

  afterAll(async () => {
    await app.close();
  });

  it('completes OTP login, reads /me, and revokes the session on logout', async () => {
    const phone = nextTestPhone();

    console.log('STEP 1: OTP request');

    await request(app.getHttpServer())
      .post('/api/v1/auth/otp/request')
      .set('x-device-id', 'e2e-device-identity')
      .send({ phone })
      .expect(201)
      .expect(({ body }) => {
        expect(body.success).toBe(true);
        expect(body.data.accepted).toBe(true);
        expect(body.data).not.toHaveProperty('code');
      });

    console.log('STEP 1 DONE');

    const code = otpDelivery.getCode(phone);

    expect(code).toMatch(/^\d{6}$/);

    console.log('STEP 2: OTP verify');

    const verifyResponse = await request(app.getHttpServer())
      .post('/api/v1/auth/otp/verify')
      .send({ phone, code })
      .expect(201);

    console.log('STEP 2 DONE');

    expect(verifyResponse.body.success).toBe(true);
    expect(verifyResponse.body.data.user.phone).toBe(phone);
    expect(verifyResponse.body.data.user.role).toBe('CUSTOMER');

    const token = verifyResponse.body.data.session.token;

    expect(token).toEqual(expect.any(String));

    console.log('STEP 3: GET /me');

    await request(app.getHttpServer())
      .get('/api/v1/me')
      .set('Authorization', `Bearer ${token}`)
      .expect(200)
      .expect(({ body }) => {
        expect(body.success).toBe(true);
        expect(body.data.phone).toBe(phone);
        expect(body.data.role).toBe('CUSTOMER');
      });

    console.log('STEP 3 DONE');

    console.log('STEP 4: logout');

    await request(app.getHttpServer())
      .post('/api/v1/auth/logout')
      .set('Authorization', `Bearer ${token}`)
      .expect(201)
      .expect(({ body }) => {
        expect(body.success).toBe(true);
        expect(body.data).toBeNull();
      });

    console.log('STEP 4 DONE');

    console.log('STEP 5: GET /me after logout');

    await request(app.getHttpServer())
      .get('/api/v1/me')
      .set('Authorization', `Bearer ${token}`)
      .expect(401);

    console.log('STEP 5 DONE');
  });

  it('rejects a second OTP request while the first OTP is still valid', async () => {
    const phone = nextTestPhone();

    await request(app.getHttpServer())
      .post('/api/v1/auth/otp/request')
      .set('x-device-id', 'e2e-device-valid-otp')
      .send({ phone })
      .expect(201);

    await request(app.getHttpServer())
      .post('/api/v1/auth/otp/request')
      .set('x-device-id', 'e2e-device-valid-otp-2')
      .send({ phone })
      .expect(409);
  });

  it('rejects an incorrect OTP and blocks verification after five failed attempts', async () => {
    const phone = nextTestPhone();

    await request(app.getHttpServer())
      .post('/api/v1/auth/otp/request')
      .set('x-device-id', 'e2e-device-attempts')
      .send({ phone })
      .expect(201);

    for (let attempt = 1; attempt <= 5; attempt += 1) {
      await request(app.getHttpServer())
        .post('/api/v1/auth/otp/verify')
        .send({ phone, code: '000000' })
        .expect(401);
    }

    await request(app.getHttpServer())
      .post('/api/v1/auth/otp/verify')
      .send({ phone, code: '000000' })
      .expect(429);
  });

  it('does not allow the same OTP to be consumed twice', async () => {
    const phone = nextTestPhone();

    await request(app.getHttpServer())
      .post('/api/v1/auth/otp/request')
      .set('x-device-id', 'e2e-device-replay')
      .send({ phone })
      .expect(201);

    const code = otpDelivery.getCode(phone);

    expect(code).toMatch(/^\d{6}$/);

    await request(app.getHttpServer())
      .post('/api/v1/auth/otp/verify')
      .send({ phone, code })
      .expect(201);

    await request(app.getHttpServer())
      .post('/api/v1/auth/otp/verify')
      .send({ phone, code })
      .expect(401);
  });

  it('allows only one concurrent OTP request for the same phone', async () => {
    const phone = nextTestPhone();

    const results = await Promise.all(
      [1, 2].map((index) =>
        request(app.getHttpServer())
          .post('/api/v1/auth/otp/request')
          .set('x-device-id', `e2e-device-race-${index}`)
          .send({ phone }),
      ),
    );

    const statuses = results
      .map((result) => result.status)
      .sort((a, b) => a - b);

    expect(statuses).toEqual([201, 409]);
  });

  it('creates an internal session and enforces its session type', async () => {
    const phone = nextTestPhone();

    const user = await prisma.user.create({
      data: {
        phone,
        role: 'ADMIN',
      },
    });

    const token = await createFixtureInternalToken(app, user.id);

    const authenticated = await sessions.authenticate(
      token,
      'INTERNAL',
    );

    expect(authenticated.id).toBe(user.id);
    expect(authenticated.role).toBe('ADMIN');

    await expect(
      sessions.authenticate(token, 'CUSTOMER'),
    ).rejects.toThrow('Invalid or expired session');

    await prisma.user.delete({
      where: {
        id: user.id,
      },
    });
  });

  it('prevents simultaneous verification of the same OTP code', async () => {
    const phone = nextTestPhone();

    await request(app.getHttpServer())
      .post('/api/v1/auth/otp/request')
      .set('x-device-id', 'e2e-device-race-verify')
      .send({ phone })
      .expect(201);

    const code = otpDelivery.getCode(phone);

    const results = await Promise.all([
      request(app.getHttpServer())
        .post('/api/v1/auth/otp/verify')
        .send({ phone, code }),
      request(app.getHttpServer())
        .post('/api/v1/auth/otp/verify')
        .send({ phone, code }),
    ]);

    const statuses = results.map((r) => r.status).sort((a, b) => a - b);
    expect(statuses).toEqual([201, 401]);
  });

  it('issues a PRE_MFA session for admin when MFA is enabled and restricts access to internal endpoints', async () => {
    vi.stubEnv('SHAFAQ_STORAGE_SIGNING_SECRET', randomBytes(32).toString('hex'));
    const phone = nextTestPhone();
    let userId: string | undefined;
    try {
      const totp = app.get(TotpService);
      const user = await prisma.user.create({ data: {
        phone, role: 'ADMIN', mfaEnabled: true,
        mfaSecret: totp.encryptSecret(testTotpSecret),
      } });
      userId = user.id;
      await request(app.getHttpServer())
        .post('/api/v1/auth/otp/request')
        .send({ phone, purpose: 'INTERNAL' }).expect(201);
      const code = otpDelivery.getCode(phone);
      expect(code).toMatch(/^\d{6}$/);
      const res = await request(app.getHttpServer())
        .post('/api/v1/auth/otp/verify')
        .send({ phone, code, purpose: 'INTERNAL' }).expect(201);
      expect(res.body.data.requiresMfa).toBe(true);
      const preMfaToken = res.body.data.session.token;
      const preMfaSessionId = res.body.data.session.sessionId;
      expect((await prisma.authSession.findUniqueOrThrow({ where: { id: preMfaSessionId } })).type).toBe('PRE_MFA');
      await request(app.getHttpServer()).get('/api/v1/pharmacies/admin/applications')
        .set('Authorization', `Bearer ${preMfaToken}`).expect(401);

      const counter = Math.floor(Date.now() / 30000);
      const nearbyCodes = new Set([-2,-1,0,1,2].map(delta => fixtureTotpCode(counter + delta)));
      const invalidCode = ['000000','000001','000002','000003','000004','000005'].find(c => !nearbyCodes.has(c))!;
      await request(app.getHttpServer()).post('/api/v1/auth/mfa/verify')
        .set('Authorization', `Bearer ${preMfaToken}`).send({ code: invalidCode }).expect(401);
      await request(app.getHttpServer()).get('/api/v1/pharmacies/admin/applications')
        .set('Authorization', `Bearer ${preMfaToken}`).expect(401);
      const mfaRes = await request(app.getHttpServer()).post('/api/v1/auth/mfa/verify')
        .set('Authorization', `Bearer ${preMfaToken}`)
        .send({ code: fixtureTotpCode(Math.floor(Date.now() / 30000)) }).expect(201);
      const internalToken = mfaRes.body.data.session.token;
      expect(internalToken).toEqual(expect.any(String));
      expect(internalToken).not.toBe(preMfaToken);
      const internal = await prisma.authSession.findUniqueOrThrow({ where: { id: mfaRes.body.data.session.sessionId } });
      expect(internal.type).toBe('INTERNAL');
      expect(internal.userId).toBe(user.id);
      expect((await prisma.authSession.findUniqueOrThrow({ where: { id: preMfaSessionId } })).revokedAt).not.toBeNull();
      await request(app.getHttpServer()).get('/api/v1/pharmacies/admin/applications')
        .set('Authorization', `Bearer ${internalToken}`).expect(200);
      await request(app.getHttpServer()).post('/api/v1/auth/mfa/verify')
        .set('Authorization', `Bearer ${preMfaToken}`)
        .send({ code: fixtureTotpCode(Math.floor(Date.now() / 30000)) }).expect(401);
    } finally {
      try { if (userId) await prisma.user.delete({ where: { id: userId } }); }
      finally { vi.unstubAllEnvs(); }
    }
  });
  it('refuses caller-supplied alternate destination for existing accounts', async () => {
    const phone = nextTestPhone();
    const email = `registered-${Date.now()}@example.invalid`;
    await prisma.user.create({ data: { phone, email, role: 'CUSTOMER' } });
    const attackerEmail = `attacker-${Date.now()}@example.invalid`;
    await request(app.getHttpServer()).post('/api/v1/auth/otp/request').send({ phone, email: attackerEmail }).expect(403);
    expect(otpDelivery.getCode(attackerEmail)).toBeUndefined();
    await request(app.getHttpServer()).post('/api/v1/auth/otp/request').send({ phone, email }).expect(201);
    const code = otpDelivery.getCode(email);
    await request(app.getHttpServer()).post('/api/v1/auth/otp/verify').send({ phone, code, email: attackerEmail }).expect(403);
    await request(app.getHttpServer()).post('/api/v1/auth/otp/verify').send({ phone, code, email }).expect(201);
    expect((await prisma.user.findUniqueOrThrow({ where: { phone } })).email).toBe(email);
  });

  it('binds new registration email to the OTP destination', async () => {
    const phone = nextTestPhone();
    const email = `new-${Date.now()}@example.invalid`;
    await request(app.getHttpServer()).post('/api/v1/auth/otp/request').send({ phone, email }).expect(201);
    const code = otpDelivery.getCode(email);
    await request(app.getHttpServer()).post('/api/v1/auth/otp/verify').send({ phone, code, email: 'different@example.invalid' }).expect(401);
    expect(await prisma.user.findUnique({ where: { phone } })).toBeNull();
    await request(app.getHttpServer()).post('/api/v1/auth/otp/verify').send({ phone, code, email }).expect(201);
    expect((await prisma.user.findUniqueOrThrow({ where: { phone } })).email).toBe(email);
  });

  it('does not allow admin internal sessions without successful MFA or counter reuse across sessions', async () => {
    vi.stubEnv('SHAFAQ_STORAGE_SIGNING_SECRET', randomBytes(32).toString('hex'));
    const phone = nextTestPhone();
    try {
      const totp = app.get(TotpService);
      const user = await prisma.user.create({ data: { phone, role: 'ADMIN', mfaEnabled: true, mfaSecret: totp.encryptSecret(testTotpSecret) } });
      await expect(sessions.createInternalSession(user.id)).rejects.toThrow('Invalid session type for role');
      await expect(sessions.createCustomerSession(user.id)).rejects.toThrow('Invalid session type for role');
      const preA = await sessions.createPreMfaSession(user.id);
      const preB = await sessions.createPreMfaSession(user.id);
      const code = fixtureTotpCode(Math.floor(Date.now() / 30000));
      const results = await Promise.all([preA, preB].map(pre => request(app.getHttpServer()).post('/api/v1/auth/mfa/verify').set('Authorization', `Bearer ${pre.token}`).send({ code })));
      expect(results.map(r => r.status).sort((a, b) => a - b)).toEqual([201, 401]);
      expect(await prisma.authSession.count({ where: { userId: user.id, type: 'INTERNAL', mfaVerifiedAt: { not: null } } })).toBe(1);
    } finally { vi.unstubAllEnvs(); }
  });

  it('fails closed without sending OTP when database lookup fails', async () => {
    const phone = nextTestPhone();
    const spy = vi.spyOn(prisma.user, 'findUnique').mockRejectedValueOnce(new Error('synthetic outage'));
    try {
      await request(app.getHttpServer()).post('/api/v1/auth/otp/request').send({ phone }).expect(503);
      expect(otpDelivery.getCode(phone)).toBeUndefined();
    } finally { spy.mockRestore(); }
  });

  it('fails closed on session authentication and revocation when database is unavailable', async () => {
    const phone = nextTestPhone();
    const user = await prisma.user.create({ data: { phone } });
    const session = await sessions.createCustomerSession(user.id);
    const find = vi.spyOn(prisma.authSession, 'findUnique').mockRejectedValueOnce(new Error('synthetic outage'));
    try { await request(app.getHttpServer()).get('/api/v1/me').set('Authorization', `Bearer ${session.token}`).expect(503); }
    finally { find.mockRestore(); }
    const update = vi.spyOn(prisma.authSession, 'updateMany').mockRejectedValueOnce(new Error('synthetic outage'));
    try { await request(app.getHttpServer()).post('/api/v1/auth/logout').set('Authorization', `Bearer ${session.token}`).expect(503); }
    finally { update.mockRestore(); }
    await request(app.getHttpServer()).post('/api/v1/auth/logout').set('Authorization', `Bearer ${session.token}`).expect(201);
    await request(app.getHttpServer()).get('/api/v1/me').set('Authorization', `Bearer ${session.token}`).expect(401);
  });

  it('does not leave a usable challenge after OTP delivery fails', async () => {
    const phone = nextTestPhone();
    const spy = vi.spyOn(otpDelivery, 'sendOtp').mockRejectedValueOnce(new Error('synthetic provider failure'));
    try { await request(app.getHttpServer()).post('/api/v1/auth/otp/request').send({ phone }).expect(503); }
    finally { spy.mockRestore(); }
    await request(app.getHttpServer()).post('/api/v1/auth/otp/request').send({ phone }).expect(201);
    const code = otpDelivery.getCode(phone);
    await request(app.getHttpServer()).post('/api/v1/auth/otp/verify').send({ phone, code }).expect(201);
  });
  it('refuses OTP creation without the required hashing secret', async () => {
    const previous = process.env.SHAFAQ_OTP_HASH_SECRET;
    delete process.env.SHAFAQ_OTP_HASH_SECRET;
    try {
      const phone = nextTestPhone();
      await request(app.getHttpServer()).post('/api/v1/auth/otp/request').send({ phone }).expect(503);
      expect(otpDelivery.getCode(phone)).toBeUndefined();
    } finally { process.env.SHAFAQ_OTP_HASH_SECRET = previous; }
  });

  it('blocks MFA promotion after five incorrect codes', async () => {
    vi.stubEnv('SHAFAQ_STORAGE_SIGNING_SECRET', randomBytes(32).toString('hex'));
    try {
      const user = await prisma.user.create({ data: { phone: nextTestPhone(), role: 'ADMIN', mfaEnabled: true, mfaSecret: app.get(TotpService).encryptSecret(testTotpSecret) } });
      const pre = await sessions.createPreMfaSession(user.id);
      const nearbyCodes = new Set([-2,-1,0,1,2].map(delta => fixtureTotpCode(Math.floor(Date.now() / 30000) + delta)));
      const invalid = ['000000','000001','000002','000003','000004','000005'].find(c => !nearbyCodes.has(c));
      for (let i=0;i<5;i++) await request(app.getHttpServer()).post('/api/v1/auth/mfa/verify').set('Authorization', `Bearer ${pre.token}`).send({ code: invalid }).expect(401);
      await request(app.getHttpServer()).post('/api/v1/auth/mfa/verify').set('Authorization', `Bearer ${pre.token}`).send({ code: fixtureTotpCode(Math.floor(Date.now() / 30000)) }).expect(401);
      expect(await prisma.authSession.count({ where: { userId: user.id, type: 'INTERNAL' } })).toBe(0);
    } finally { vi.unstubAllEnvs(); }
  });
  it('enforces phone limit across concurrent service instances and process restart', async () => {
    const a = new AuthRateLimitService(prisma);
    const b = new AuthRateLimitService(prisma);
    const phone = nextTestPhone();
    const results = await Promise.allSettled(Array.from({ length: 8 }, (_, i) => (i % 2 ? a : b).consumeOtpRequest(phone, `192.0.2.${i+1}`, `device-${i}`)));
    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(3);
    for (const rejection of results.filter(result => result.status === 'rejected')) expect(rejection.reason).toMatchObject({ status: 429 });
    const restarted = new AuthRateLimitService(prisma);
    await expect(restarted.consumeOtpRequest(phone, '198.51.100.1', 'new-device')).rejects.toMatchObject({ status: 429 });
  });

  it('enforces IP and device limits independently across service instances', async () => {
    const a = new AuthRateLimitService(prisma);
    const b = new AuthRateLimitService(prisma);
    const ip = '192.0.2.111';
    const ipResults = await Promise.allSettled(Array.from({ length: 12 }, (_, i) => (i % 2 ? a : b).consumeOtpRequest(nextTestPhone(), i % 2 ? `::ffff:${ip}` : ip, `unique-${i}`)));
    expect(ipResults.filter(result => result.status === 'fulfilled')).toHaveLength(10);
    for (const rejection of ipResults.filter(result => result.status === 'rejected')) expect(rejection.reason).toMatchObject({ status: 429 });
    const device = 'shared-test-device';
    const deviceResults = await Promise.allSettled(Array.from({ length: 8 }, (_, i) => (i % 2 ? a : b).consumeOtpRequest(nextTestPhone(), `198.51.100.${i+1}`, device)));
    expect(deviceResults.filter(result => result.status === 'fulfilled')).toHaveLength(5);
    for (const rejection of deviceResults.filter(result => result.status === 'rejected')) expect(rejection.reason).toMatchObject({ status: 429 });
  });

  it('opens a new window for the exact expired test bucket without any reset', async () => {
    const service = new AuthRateLimitService(prisma);
    const phone = nextTestPhone();
    const secret = process.env.SHAFAQ_OTP_HASH_SECRET!;
    const key = createHmac('sha256', secret).update(`otp-rate-limit:v1:phone:${phone}`).digest('hex');
    for (let i=0;i<3;i++) await service.consumeOtpRequest(phone, `192.0.2.${i+1}`);
    await expect(service.consumeOtpRequest(phone, '192.0.2.4')).rejects.toMatchObject({ status: 429 });
    // Expire only this test's known synthetic HMAC bucket (not a general DB reset).
    await prisma.otpRateLimitBucket.update({ where: { key }, data: { resetAt: new Date(0) } });
    await service.consumeOtpRequest(phone, '192.0.2.5');
    expect(await prisma.otpRateLimitBucket.findUniqueOrThrow({ where: { key } })).toMatchObject({ count: 1 });
  });

  it('does not deliver an OTP on rate-limit database failure', async () => {
    const phone = nextTestPhone();
    const spy = vi.spyOn(prisma,'$transaction').mockRejectedValueOnce(new Error('synthetic outage'));
    try {
      await request(app.getHttpServer()).post('/api/v1/auth/otp/request').send({ phone }).expect(503);
      expect(otpDelivery.getCode(phone)).toBeUndefined();
    } finally { spy.mockRestore(); }
  });
  it('does not bypass the phone ceiling by omitting the leading plus or changing device', async () => {
    const phone = nextTestPhone();
    const call = (number: string, device: string) => request(app.getHttpServer()).post('/api/v1/auth/otp/request').set('x-device-id', device).send({ phone: number });
    await call(phone, 'device-1').expect(201);
    await call(phone.slice(1), 'device-2').expect(409);
    await call(phone, 'device-3').expect(409);
    await call(phone.slice(1), 'device-4').expect(429);
  });

  it('rolls back other scope counters when any scope denies a request', async () => {
    const mainPhone = nextTestPhone();
    const deniedIp = '192.0.2.222';
    const secret = process.env.SHAFAQ_OTP_HASH_SECRET!;
    const mainIpKey = createHmac('sha256', secret).update(`otp-rate-limit:v1:ip:${deniedIp}`).digest('hex');
    const service = new AuthRateLimitService(prisma);
    for (let i=0;i<3;i++) await service.consumeOtpRequest(mainPhone, `192.0.2.${i+1}`);
    await expect(service.consumeOtpRequest(mainPhone, deniedIp)).rejects.toMatchObject({ status: 429 });
    expect(await prisma.otpRateLimitBucket.findUnique({ where: { key: mainIpKey } })).toBeNull();
  });
});
