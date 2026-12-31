import {
  HttpException,
  HttpStatus,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';
import { createHmac } from 'node:crypto';
import { PrismaService } from '../prisma/prisma.service.js';

const PHONE_REQUEST_LIMIT = 3;
const IP_REQUEST_LIMIT = 10;
const DEVICE_REQUEST_LIMIT = 5;
type Scope = 'phone' | 'ip' | 'device';

@Injectable()
export class AuthRateLimitService {
  constructor(private readonly prisma: PrismaService) {}

  /** Shared fixed-duration windows starting at the first accepted request.
   * All applicable buckets are checked and consumed atomically using DB time.
   * A denied request has no partial counter updates. */
  async consumeOtpRequest(
    phone: string,
    ip: string,
    deviceId?: string,
  ): Promise<void> {
    const buckets = [
      { key: this.key('phone', phone), limit: PHONE_REQUEST_LIMIT },
      { key: this.key('ip', this.normalizeIp(ip)), limit: IP_REQUEST_LIMIT },
    ];
    if (deviceId)
      buckets.push({
        key: this.key('device', deviceId.trim()),
        limit: DEVICE_REQUEST_LIMIT,
      });
    // Lock buckets in the same order across all instances to avoid deadlocks.
    buckets.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
    try {
      await this.prisma.$transaction(async (tx) => {
        for (const { key, limit } of buckets) {
          const rows = await tx.$queryRaw<{ count: number }[]>`
            INSERT INTO "OtpRateLimitBucket" AS bucket ("key", "count", "resetAt")
            VALUES (${key}, 1, CURRENT_TIMESTAMP + INTERVAL '15 minutes')
            ON CONFLICT ("key") DO UPDATE SET
                "count" = CASE WHEN bucket."resetAt" <= CURRENT_TIMESTAMP THEN 1 ELSE bucket."count" + 1 END,
                "resetAt" = CASE WHEN bucket."resetAt" <= CURRENT_TIMESTAMP THEN CURRENT_TIMESTAMP + INTERVAL '15 minutes' ELSE bucket."resetAt" END
            WHERE bucket."resetAt" <= CURRENT_TIMESTAMP OR bucket."count" < ${limit}
            RETURNING "count"
          `;
          if (rows.length !== 1)
            throw new HttpException(
              'Too many OTP requests. Please try again later.',
              HttpStatus.TOO_MANY_REQUESTS,
            );
        }
      });
    } catch (error) {
      if (error instanceof HttpException) throw error;
      throw new ServiceUnavailableException('OTP rate limiter unavailable');
    }
  }

  private key(scope: Scope, value: string): string {
    const secret = process.env.SHAFAQ_OTP_HASH_SECRET;
    if (!secret || secret.trim().length < 32)
      throw new ServiceUnavailableException('OTP rate limiter unavailable');
    return createHmac('sha256', secret)
      .update(`otp-rate-limit:v1:${scope}:${value}`)
      .digest('hex');
  }

  private normalizeIp(ip: string) {
    const normalized = ip.trim().toLowerCase();
    // Express may represent the same IPv4 address as an IPv4-mapped IPv6 address.
    return normalized.startsWith('::ffff:')
      ? normalized.slice(7)
      : normalized || 'unknown';
  }
}
