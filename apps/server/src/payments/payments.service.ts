import { Injectable, ServiceUnavailableException } from '@nestjs/common';

@Injectable()
export class PaymentsService {
  // The provider contract (authentication, event identifiers and financial
  // reference matching) has not been officially verified. No webhook can be
  // trusted until a verified provider adapter and reconciliation are in place.
  // Intentionally do not depend on Prisma or OrderStateService here: no
  // request, including a retry or apparently successful event, may mutate
  // financial or order state while integration is disabled.
  async handleWebhook(_payload: unknown): Promise<never> {
    throw new ServiceUnavailableException({
      code: 'PAYMENT_PROVIDER_UNAVAILABLE',
      message: 'Payment provider integration is not available',
    });
  }
}
