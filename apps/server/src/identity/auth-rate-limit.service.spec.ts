import { beforeEach, afterEach, describe, it, expect, vi } from 'vitest';
import { randomBytes } from 'node:crypto';
import { AuthRateLimitService } from './auth-rate-limit.service.js';
import type { PrismaService } from '../prisma/prisma.service.js';

// Unit tests inspect parameterization and fail-closed behavior; concurrency,
// expiry and actual limits are covered against PostgreSQL in E2E tests.
describe('AuthRateLimitService', () => {
  const query = vi.fn();
  const transaction = vi.fn();
  let service: AuthRateLimitService;
  beforeEach(() => {
    vi.stubEnv('SHAFAQ_OTP_HASH_SECRET', randomBytes(32).toString('hex'));
    query.mockReset().mockResolvedValue([{ count: 1 }]);
    transaction
      .mockReset()
      .mockImplementation((fn) => fn({ $queryRaw: query }));
    service = new AuthRateLimitService({
      $transaction: transaction,
    } as unknown as PrismaService);
  });
  afterEach(() => vi.unstubAllEnvs());

  it('uses HMAC-only keys and preserves distinct per-scope limits', async () => {
    await service.consumeOtpRequest('+963991111111', '127.0.0.1', 'device-1');
    expect(transaction).toHaveBeenCalledTimes(1);
    expect(query).toHaveBeenCalledTimes(3);
    expect(
      query.mock.calls.map((call) => call[2]).sort((a, b) => a - b),
    ).toEqual([3, 5, 10]);
    const keys = query.mock.calls.map((call) => call[1]);
    expect(new Set(keys).size).toBe(3);
    expect(keys.every((key) => /^[0-9a-f]{64}$/.test(key))).toBe(true);
    expect(JSON.stringify(query.mock.calls)).not.toContain('device-1');
    expect(JSON.stringify(query.mock.calls)).not.toContain('127.0.0.1');
    expect(JSON.stringify(query.mock.calls)).not.toContain('+963991111111');
  });
  it('rejects if an atomic DB update reaches its ceiling', async () => {
    query.mockResolvedValueOnce([]);
    await expect(
      service.consumeOtpRequest('+963991111111', '127.0.0.1'),
    ).rejects.toMatchObject({ status: 429 });
  });
  it('fails closed on database failure', async () => {
    transaction.mockRejectedValueOnce(new Error('synthetic outage'));
    await expect(
      service.consumeOtpRequest('+963991111111', '127.0.0.1'),
    ).rejects.toMatchObject({ status: 503 });
  });
  it('fails closed without a strong hashing secret', async () => {
    vi.stubEnv('SHAFAQ_OTP_HASH_SECRET', 'weak-synthetic');
    await expect(
      service.consumeOtpRequest('+963991111111', '127.0.0.1'),
    ).rejects.toMatchObject({ status: 503 });
    expect(transaction).not.toHaveBeenCalled();
  });
});
