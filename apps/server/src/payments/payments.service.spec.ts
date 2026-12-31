import { HttpStatus, ServiceUnavailableException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { PaymentsService } from './payments.service.js';

function setup() {
  const order = { id: 'synthetic-order', status: 'PAYMENT_PENDING' };
  const payment = { id: 'synthetic-payment', status: 'PENDING', amount: 125, currency: 'SYP' };
  const tx = {
    order: { findUnique: vi.fn(async () => order) },
    payment: {
      findFirst: vi.fn(async () => payment),
      create: vi.fn(async () => payment),
      update: vi.fn(async ({ data }: { data: Record<string, unknown> }) => Object.assign(payment, data)),
    },
    paymentEvent: {
      findUnique: vi.fn(async () => null),
      create: vi.fn(),
    },
  };
  const prisma = { $transaction: vi.fn(async (run: (fixture: typeof tx) => Promise<unknown>) => run(tx)) };
  const orderState = { transition: vi.fn(async (_fixture: typeof tx, { to }: { to: string }) => { order.status = to; }) };
  // Supply inert legacy dependencies to detect regressions that reintroduce
  // transaction processing. No Prisma client or provider is instantiated.
  const service: PaymentsService = Reflect.construct(PaymentsService, [prisma, orderState]);
  return { service, prisma, tx, orderState, payment, order };
}

describe('Unverified payment-provider webhook (fail closed)', () => {
  const base = {
    orderId: 'synthetic-order', transactionId: 'synthetic-transaction',
    eventId: 'synthetic-event', status: 'PAID', amount: 125, currency: 'SYP',
  };

  it.each([
    ['apparently valid success', base],
    ['missing event, transaction and status fields', { orderId: base.orderId }],
    ['wrong amount and currency', { ...base, amount: 1, currency: 'USD' }],
    ['wrong transaction reference', { ...base, transactionId: 'different-transaction' }],
    ['unverified failure', { ...base, status: 'FAILED' }],
    ['empty payload', {}],
  ])('rejects %s without reading or mutating financial state', async (_label, payload) => {
    const { service, prisma, tx, orderState, payment, order } = setup();
    await expect(service.handleWebhook(payload)).rejects.toMatchObject({
      status: HttpStatus.SERVICE_UNAVAILABLE,
    });
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(tx.payment.update).not.toHaveBeenCalled();
    expect(tx.paymentEvent.create).not.toHaveBeenCalled();
    expect(orderState.transition).not.toHaveBeenCalled();
    expect(payment).toMatchObject({ status: 'PENDING', amount: 125, currency: 'SYP' });
    expect(order.status).toBe('PAYMENT_PENDING');
  });

  it('rejects concurrent duplicate and out-of-order events without mutations', async () => {
    const { service, prisma, tx, orderState, payment, order } = setup();
    const results = await Promise.allSettled([
      service.handleWebhook(base),
      service.handleWebhook(base),
      service.handleWebhook({ ...base, eventId: 'out-of-order', status: 'FAILED' }),
    ]);
    for (const result of results) {
      expect(result.status).toBe('rejected');
      if (result.status === 'rejected') expect(result.reason).toBeInstanceOf(ServiceUnavailableException);
    }
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(tx.payment.update).not.toHaveBeenCalled();
    expect(tx.paymentEvent.create).not.toHaveBeenCalled();
    expect(orderState.transition).not.toHaveBeenCalled();
    expect(payment.status).toBe('PENDING');
    expect(order.status).toBe('PAYMENT_PENDING');
  });
});
