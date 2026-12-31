import {
  Injectable,
  HttpException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { createHash, randomBytes } from 'node:crypto';
import { PrismaService } from '../prisma/prisma.service.js';

type SessionType = 'CUSTOMER' | 'INTERNAL' | 'PRE_MFA';

@Injectable()
export class AuthSessionService {
  constructor(private readonly prisma: PrismaService) {}

  async createCustomerSession(userId: string) {
    return this.createSession(userId, 'CUSTOMER', 30 * 24 * 60 * 60 * 1000);
  }
  async createInternalSession(userId: string) {
    return this.createSession(userId, 'INTERNAL', 8 * 60 * 60 * 1000);
  }
  async createPreMfaSession(userId: string) {
    return this.createSession(userId, 'PRE_MFA', 10 * 60 * 1000);
  }

  private async createSession(
    userId: string,
    type: SessionType,
    lifetimeMs: number,
  ) {
    const rawToken = randomBytes(32).toString('base64url');
    try {
      const user = await this.prisma.user.findUniqueOrThrow({
        where: { id: userId },
        select: { role: true },
      });
      if (
        (type === 'INTERNAL' &&
          (user.role === 'ADMIN' || user.role === 'CUSTOMER')) ||
        (type === 'PRE_MFA' && user.role !== 'ADMIN') ||
        (type === 'CUSTOMER' && user.role !== 'CUSTOMER')
      )
        throw new UnauthorizedException('Invalid session type for role');
      const session = await this.prisma.authSession.create({
        data: {
          userId,
          type,
          tokenHash: this.hash(rawToken),
          expiresAt: new Date(Date.now() + lifetimeMs),
        },
      });
      return {
        sessionId: session.id,
        token: rawToken,
        expiresAt: session.expiresAt,
      };
    } catch (error) {
      if (error instanceof HttpException) throw error;
      throw new ServiceUnavailableException('Session service unavailable');
    }
  }

  async authenticate(token: string, expectedType?: SessionType) {
    try {
      const session = await this.prisma.authSession.findUnique({
        where: { tokenHash: this.hash(token) },
        include: { user: true },
      });
      if (
        !session ||
        (expectedType && session.type !== expectedType) ||
        (!expectedType && session.type === 'PRE_MFA') ||
        session.revokedAt ||
        session.expiresAt <= new Date() ||
        (session.type === 'CUSTOMER' && session.user.role !== 'CUSTOMER') ||
        (session.type === 'PRE_MFA' && session.user.role !== 'ADMIN') ||
        (session.type === 'INTERNAL' && session.user.role === 'CUSTOMER') ||
        (session.type === 'INTERNAL' &&
          session.user.role === 'ADMIN' &&
          (!session.mfaVerifiedAt ||
            !session.user.mfaEnabled ||
            !session.user.mfaSecret))
      ) {
        throw new UnauthorizedException('Invalid or expired session');
      }
      return session.user;
    } catch (error) {
      if (error instanceof HttpException) throw error;
      throw new ServiceUnavailableException('Session service unavailable');
    }
  }

  /** Consume the PRE_MFA token and the TOTP counter atomically before issuing
   * an internal session. A second request cannot reuse either credential. */
  async promotePreMfa(
    token: string,
    userId: string,
    encryptedSecret: string,
    counter: number,
    enable: boolean,
  ) {
    const rawToken = randomBytes(32).toString('base64url');
    try {
      return await this.prisma.$transaction(async (tx) => {
        const revoked = await tx.authSession.updateMany({
          where: {
            tokenHash: this.hash(token),
            userId,
            type: 'PRE_MFA',
            revokedAt: null,
            mfaAttempts: { lt: 5 },
            expiresAt: { gt: new Date() },
          },
          data: { revokedAt: new Date() },
        });
        if (revoked.count !== 1)
          throw new UnauthorizedException('Invalid or expired session');
        const updated = await tx.user.updateMany({
          where: {
            id: userId,
            role: 'ADMIN',
            mfaSecret: encryptedSecret,
            mfaEnabled: !enable,
            OR: [{ mfaLastCounter: null }, { mfaLastCounter: { lt: counter } }],
          },
          data: { mfaEnabled: true, mfaLastCounter: counter },
        });
        if (updated.count !== 1)
          throw new UnauthorizedException('Invalid or reused MFA code');
        const session = await tx.authSession.create({
          data: {
            userId,
            type: 'INTERNAL',
            mfaVerifiedAt: new Date(),
            tokenHash: this.hash(rawToken),
            expiresAt: new Date(Date.now() + 8 * 60 * 60 * 1000),
          },
        });
        return {
          sessionId: session.id,
          token: rawToken,
          expiresAt: session.expiresAt,
        };
      });
    } catch (error) {
      if (error instanceof HttpException) throw error;
      throw new ServiceUnavailableException('Session service unavailable');
    }
  }

  async recordMfaFailure(token: string) {
    try {
      await this.prisma.authSession.updateMany({
        where: {
          tokenHash: this.hash(token),
          type: 'PRE_MFA',
          revokedAt: null,
          expiresAt: { gt: new Date() },
          mfaAttempts: { lt: 5 },
        },
        data: { mfaAttempts: { increment: 1 } },
      });
    } catch {
      throw new ServiceUnavailableException('Session service unavailable');
    }
  }

  async revoke(token: string) {
    try {
      await this.prisma.authSession.updateMany({
        where: { tokenHash: this.hash(token), revokedAt: null },
        data: { revokedAt: new Date() },
      });
    } catch {
      throw new ServiceUnavailableException('Session service unavailable');
    }
  }

  private hash(value: string): string {
    return createHash('sha256').update(value).digest('hex');
  }
}
