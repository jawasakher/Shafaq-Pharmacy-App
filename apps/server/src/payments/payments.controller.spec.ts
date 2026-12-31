import 'reflect-metadata';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { PaymentsModule } from './payments.module.js';

describe('Disabled webhook HTTP boundary', () => {
  it('initializes without a database and rejects provider-like requests without echoing their contents', async () => {
    const moduleRef = await Test.createTestingModule({ imports: [PaymentsModule] }).compile();
    const app = moduleRef.createNestApplication();
    await app.init();
    try {
      const response = await request(app.getHttpServer())
        .post('/api/v1/payments/webhook')
        .send({
          orderId: 'synthetic-order',
          eventId: 'synthetic-event',
          transactionId: 'synthetic-transaction',
          amount: 125,
          currency: 'SYP',
          status: 'PAID',
        })
        .expect(503);
      expect(response.body).toEqual({
        code: 'PAYMENT_PROVIDER_UNAVAILABLE',
        message: 'Payment provider integration is not available',
      });
      expect(JSON.stringify(response.body)).not.toContain('synthetic-');
    } finally {
      await app.close();
    }
  });
});
