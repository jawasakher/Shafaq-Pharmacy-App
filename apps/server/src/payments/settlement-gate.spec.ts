import { afterEach, describe, expect, it, vi } from 'vitest';
import { requireVerifiedSettlement } from './settlement-gate.js';
describe('Unresolved real settlement gate', () => {
  afterEach(() => vi.unstubAllEnvs());
  it.each(['production','development'])('cannot be enabled in %s even with a synthetic test URL', mode => {
    vi.stubEnv('NODE_ENV',mode);
    vi.stubEnv('TEST_DATABASE_URL','postgresql://test:synthetic@127.0.0.1:55484/shafaq_settlement_test');
    expect(requireVerifiedSettlement).toThrow('Payment settlement policy is unavailable');
  });
  it('refuses missing or nonlocal test database targets', () => {
    vi.stubEnv('NODE_ENV','test');
    vi.stubEnv('TEST_DATABASE_URL',undefined);
    expect(requireVerifiedSettlement).toThrow('Payment settlement policy is unavailable');
    vi.stubEnv('TEST_DATABASE_URL','postgresql://test:synthetic@example.invalid/shafaq_settlement_test');
    expect(requireVerifiedSettlement).toThrow('Payment settlement policy is unavailable');
  });
  it('allows only the syntax of a dedicated loopback test target; Prisma independently proves the marker', () => {
    vi.stubEnv('NODE_ENV','test');
    vi.stubEnv('TEST_DATABASE_URL','postgresql://test:synthetic@127.0.0.1:55484/shafaq_settlement_test');
    expect(requireVerifiedSettlement).not.toThrow();
  });
});
