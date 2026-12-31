import {
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { createHmac, randomInt, timingSafeEqual } from 'node:crypto';
import { PrismaService } from '../prisma/prisma.service.js';
import { type OtpDeliveryPort, OTP_DELIVERY } from './otp-delivery.port.js';
import { PhoneNormalizerService } from './phone-normalizer.service.js';

const OTP_TTL_MS = 5 * 60 * 1000;
const MAX_ATTEMPTS = 5;

@Injectable()
export class OtpService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly phoneNormalizer: PhoneNormalizerService,
    @Inject(OTP_DELIVERY) private readonly delivery: OtpDeliveryPort,
  ) {}

  /** Existing accounts must use their registered destination; new accounts
   * can register only the email destination verified by this challenge. */
  private async destination(phone: string, purpose: string, email?: string) {
    const user = await this.prisma.user.findUnique({
      where: { phone },
      select: { email: true, role: true },
    });
    const normalizedEmail = email?.trim().toLowerCase();
    if (purpose === 'INTERNAL' && (!user || user.role === 'CUSTOMER')) {
      throw new ForbiddenException('Internal access is unavailable');
    }
    if (user) {
      const registered = user.email?.trim().toLowerCase();
      if (normalizedEmail && normalizedEmail !== registered)
        throw new ForbiddenException('OTP destination mismatch');
      return { target: registered || phone, email: registered, existing: true };
    }
    return {
      target: normalizedEmail || phone,
      email: normalizedEmail,
      existing: false,
    };
  }

  async requestOtp(
    phone: string,
    purpose = 'CUSTOMER',
    email?: string,
    username?: string,
  ) {
    const normalizedPhone = this.phoneNormalizer.normalize(phone);
    const phoneHash = this.hash('phone', normalizedPhone);
    const code = randomInt(0, 1_000_000).toString().padStart(6, '0');
    const codeHash = this.hashCode(phoneHash, purpose, code);
    try {
      const destination = await this.destination(
        normalizedPhone,
        purpose,
        email,
      );
      await this.prisma.otpChallenge.updateMany({
        where: {
          activeKey: phoneHash,
          OR: [
            { expiresAt: { lte: new Date() } },
            { consumedAt: { not: null } },
          ],
        },
        data: { activeKey: null },
      });
      const challenge = await this.prisma.otpChallenge.create({
        data: {
          phoneHash,
          purpose,
          activeKey: phoneHash,
          codeHash,
          deliveryTargetHash: this.hash('destination', destination.target),
          expiresAt: new Date(Date.now() + OTP_TTL_MS),
        },
      });
      const id = challenge.id;
      try {
        await this.delivery.sendOtp(destination.target, code, username);
      } catch {
        await this.prisma.otpChallenge.updateMany({
          where: { id, activeKey: phoneHash },
          data: { activeKey: null, consumedAt: new Date() },
        });
        throw new ServiceUnavailableException('OTP delivery unavailable');
      }
      return { accepted: true };
    } catch (error) {
      if (error instanceof HttpException) throw error;
      if (
        typeof error === 'object' &&
        error !== null &&
        'code' in error &&
        error.code === 'P2002'
      ) {
        throw new ConflictException('A valid OTP already exists');
      }
      throw new ServiceUnavailableException('OTP service unavailable');
    }
  }

  async verifyOtp(
    phone: string,
    code: string,
    purpose = 'CUSTOMER',
    email?: string,
  ) {
    const normalizedPhone = this.phoneNormalizer.normalize(phone);
    const phoneHash = this.hash('phone', normalizedPhone);
    if (typeof code !== 'string' || !/^\d{6}$/.test(code))
      throw new UnauthorizedException('Invalid or expired OTP');
    try {
      const destination = await this.destination(
        normalizedPhone,
        purpose,
        email,
      );
      const challenge = await this.prisma.otpChallenge.findFirst({
        where: {
          activeKey: phoneHash,
          consumedAt: null,
          expiresAt: { gt: new Date() },
          purpose,
          deliveryTargetHash: this.hash('destination', destination.target),
        },
      });
      if (!challenge) throw new UnauthorizedException('Invalid or expired OTP');
      if (challenge.attempts >= MAX_ATTEMPTS)
        throw new HttpException(
          'Too many OTP attempts',
          HttpStatus.TOO_MANY_REQUESTS,
        );
      const where = {
        id: challenge.id,
        activeKey: phoneHash,
        consumedAt: null,
        expiresAt: { gt: new Date() },
        attempts: { lt: MAX_ATTEMPTS },
      };
      const matches = timingSafeEqual(
        Buffer.from(this.hashCode(phoneHash, purpose, code), 'hex'),
        Buffer.from(challenge.codeHash, 'hex'),
      );
      if (!matches) {
        await this.prisma.otpChallenge.updateMany({
          where,
          data: { attempts: { increment: 1 } },
        });
        throw new UnauthorizedException('Invalid or expired OTP');
      }
      const consumed = await this.prisma.otpChallenge.updateMany({
        where,
        data: { consumedAt: new Date(), activeKey: null },
      });
      if (consumed.count !== 1)
        throw new UnauthorizedException('Invalid or expired OTP');
      return {
        phone: normalizedPhone,
        email: destination.email,
        existing: destination.existing,
      };
    } catch (error) {
      if (error instanceof HttpException) throw error;
      throw new ServiceUnavailableException('OTP service unavailable');
    }
  }

  private hashCode(phoneHash: string, purpose: string, code: string) {
    return this.hash('code', `${phoneHash}:${purpose}:${code}`);
  }

  private hash(domain: 'phone' | 'destination' | 'code', value: string) {
    const secret = process.env.SHAFAQ_OTP_HASH_SECRET;
    if (!secret || secret.trim().length < 32)
      throw new ServiceUnavailableException('OTP service unavailable');
    return createHmac('sha256', secret)
      .update(`otp:v1:${domain}:${value}`)
      .digest('hex');
  }
}
