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

  /** The pending encrypted secret belongs to a single PRE_MFA token, not to the user globally.
   * Retries of setup on the same live token return the same enrollment key. */
  async prepareEnrollment(
    token: string,
    userId: string,
    encryptedCandidate: string,
  ): Promise<string> {
    try {
      return await this.prisma.$transaction(async (tx) => {
        const user = await tx.user.findFirst({
          where: { id: userId, role: 'ADMIN', mfaEnabled: false },
          select: { id: true },
        });
        if (!user)
          throw new UnauthorizedException('MFA enrollment is unavailable');
        const where = {
          tokenHash: this.hash(token),
          userId,
          type: 'PRE_MFA' as const,
          revokedAt: null,
          expiresAt: { gt: new Date() },
          mfaAttempts: { lt: 5 },
        };
        await tx.authSession.updateMany({
          where: { ...where, mfaSetupSecret: null },
          data: { mfaSetupSecret: encryptedCandidate },
        });
        const session = await tx.authSession.findFirst({
          where,
          select: { mfaSetupSecret: true },
        });
        if (!session?.mfaSetupSecret)
          throw new UnauthorizedException('Invalid or expired session');
        return session.mfaSetupSecret;
      });
    } catch (error) {
      if (error instanceof HttpException) throw error;
      throw new ServiceUnavailableException('MFA enrollment unavailable');
    }
  }

  async enrollmentSecret(token: string, userId: string): Promise<string> {
    try {
      const session = await this.prisma.authSession.findFirst({
        where: {
          tokenHash: this.hash(token),
          userId,
          type: 'PRE_MFA',
          revokedAt: null,
          expiresAt: { gt: new Date() },
          mfaAttempts: { lt: 5 },
        },
        select: { mfaSetupSecret: true },
      });
      if (!session?.mfaSetupSecret)
        throw new UnauthorizedException('MFA enrollment is unavailable');
      return session.mfaSetupSecret;
    } catch (error) {
      if (error instanceof HttpException) throw error;
      throw new ServiceUnavailableException('MFA enrollment unavailable');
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
        // Serialize promotion for one user before touching tokens, avoiding cross-session lock cycles.
        await tx.$queryRaw`SELECT "id" FROM "User" WHERE "id" = ${userId} FOR UPDATE`;
        const revoked = await tx.authSession.updateMany({
          where: {
            tokenHash: this.hash(token),
            userId,
            type: 'PRE_MFA',
            revokedAt: null,
            mfaAttempts: { lt: 5 },
            expiresAt: { gt: new Date() },
            ...(enable ? { mfaSetupSecret: encryptedSecret } : {}),
          },
          data: { revokedAt: new Date(), mfaSetupSecret: null },
        });
        if (revoked.count !== 1)
          throw new UnauthorizedException('Invalid or expired session');
        const updated = await tx.user.updateMany({
          where: {
            id: userId,
            role: 'ADMIN',
            ...(!enable ? { mfaSecret: encryptedSecret } : {}),
            mfaEnabled: !enable,
            ...(!enable
              ? {
                  OR: [
                    { mfaLastCounter: null },
                    { mfaLastCounter: { lt: counter } },
                  ],
                }
              : {}),
          },
          data: {
            mfaEnabled: true,
            mfaLastCounter: counter,
            ...(enable ? { mfaSecret: encryptedSecret } : {}),
          },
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
        await tx.auditLog.create({
          data: {
            actorId: userId,
            action: enable ? 'ADMIN_MFA_ENROLLED' : 'ADMIN_MFA_VERIFIED',
            entityType: 'AuthSession',
            entityId: session.id,
          },
        });
        if (enable)
          await tx.authSession.updateMany({
            where: { userId, type: 'PRE_MFA', revokedAt: null },
            data: { revokedAt: new Date(), mfaSetupSecret: null },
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

  async revokeAuthenticatedSession(token: string, userId: string) {
    try {
      await this.prisma.$transaction(async (tx) => {
        // Same user-row lock as authenticated device registration/withdrawal.
        await tx.$queryRaw`SELECT "id" FROM "User" WHERE "id" = ${userId} FOR UPDATE`;
        const revoked = await tx.authSession.updateMany({
          where: {
            tokenHash: this.hash(token),
            userId,
            revokedAt: null,
            type: { in: ['CUSTOMER', 'INTERNAL'] },
          },
          data: { revokedAt: new Date(), mfaSetupSecret: null },
        });
        if (revoked.count === 0) {
          const existing = await tx.authSession.findFirst({
            where: {
              tokenHash: this.hash(token),
              userId,
              revokedAt: { not: null },
            },
            select: { id: true },
          });
          if (!existing) throw new UnauthorizedException('Invalid session');
        }
        await tx.deviceToken.deleteMany({ where: { userId } });
        if (revoked.count === 1)
          await tx.auditLog.create({
            data: {
              actorId: userId,
              action: 'SESSION_REVOKED',
              entityType: 'User',
              entityId: userId,
            },
          });
      });
    } catch (error) {
      if (error instanceof HttpException) throw error;
      throw new ServiceUnavailableException('Session revocation unavailable');
    }
  }

  async revoke(token: string) {
    try {
      await this.prisma.authSession.updateMany({
        where: { tokenHash: this.hash(token), revokedAt: null },
        data: { revokedAt: new Date(), mfaSetupSecret: null },
      });
    } catch {
      throw new ServiceUnavailableException('Session service unavailable');
    }
  }

  private hash(value: string): string {
    return createHash('sha256').update(value).digest('hex');
  }
}
