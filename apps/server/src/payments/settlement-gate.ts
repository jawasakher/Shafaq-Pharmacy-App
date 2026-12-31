import { ServiceUnavailableException } from '@nestjs/common';
import { requireTestDatabaseUrl } from '../prisma/test-database-guard.js';

// The provider signature contract and settlement split are unresolved.
// Do not let a historical PAID row (possibly created by the former
// unauthenticated webhook) authorize a real movement of medicine or money.
// The guarded Prisma test environment must identify a marked loopback DB.
// No flag enables settlement in a deployed or development environment.
export function requireVerifiedSettlement(): void {
  if (process.env.NODE_ENV === 'test') {
    try {
      requireTestDatabaseUrl();
      return;
    } catch { /* Fail closed. The Prisma startup guard also verifies the actual database marker. */ }
  }
  throw new ServiceUnavailableException({
    code: 'PAYMENT_SETTLEMENT_UNVERIFIED',
    message: 'Payment settlement policy is unavailable',
  });
}
