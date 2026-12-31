import { createHmac, randomBytes } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { AuthSessionService } from '../../src/identity/auth-session.service.js';
import { TotpService } from '../../src/identity/totp.service.js';
import { PrismaService } from '../../src/prisma/prisma.service.js';

// Synthetic independent RFC fixture. Exercise the same MFA endpoint as admins.
const fixtureSecret = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
export function fixtureCode(counter = Math.floor(Date.now() / 30000)) {
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64BE(BigInt(counter));
  const hmac = createHmac('sha1', Buffer.from('12345678901234567890', 'ascii'))
    .update(buf)
    .digest();
  return String(
    (hmac.readUInt32BE(hmac[hmac.length - 1] & 15) & 0x7fffffff) % 1000000,
  ).padStart(6, '0');
}
export async function createFixtureInternalToken(
  app: INestApplication,
  userId: string,
): Promise<string> {
  const prisma = app.get(PrismaService);
  const sessions = app.get(AuthSessionService);
  const user = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
  if (user.role !== 'ADMIN')
    return (await sessions.createInternalSession(userId)).token;
  const previous = process.env.SHAFAQ_STORAGE_SIGNING_SECRET;
  process.env.SHAFAQ_STORAGE_SIGNING_SECRET = randomBytes(32).toString('hex');
  try {
    await prisma.user.update({
      where: { id: userId },
      data: {
        mfaEnabled: true,
        mfaSecret: app.get(TotpService).encryptSecret(fixtureSecret),
        mfaLastCounter: null,
      },
    });
    const pre = await sessions.createPreMfaSession(userId);
    const response = await request(app.getHttpServer())
      .post('/api/v1/auth/mfa/verify')
      .set('Authorization', `Bearer ${pre.token}`)
      .send({ code: fixtureCode() })
      .expect(201);
    return response.body.data.session.token as string;
  } finally {
    if (previous === undefined)
      delete process.env.SHAFAQ_STORAGE_SIGNING_SECRET;
    else process.env.SHAFAQ_STORAGE_SIGNING_SECRET = previous;
  }
}
