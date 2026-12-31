import { describe, expect, it, vi } from 'vitest';
import { OrderStateService } from './order-state.service.js';
import type { Prisma } from '@prisma/client';

describe('OrderStateService state transition matrix', () => {
  it('refuses arbitrary terminal or payment state jumps before any DB write', async () => {
    const updateMany=vi.fn();
    const create=vi.fn();
    const tx={order:{updateMany},orderStateHistory:{create}} as unknown as Prisma.TransactionClient;
    const service=new OrderStateService();
    await expect(service.transition(tx,{orderId:'fixture',from:'PENDING',to:'PAID'})).rejects.toMatchObject({status:409});
    await expect(service.transition(tx,{orderId:'fixture',from:'COMPLETED',to:'PENDING'})).rejects.toMatchObject({status:409});
    await expect(service.transition(tx,{orderId:'fixture',from:'PAID',to:'CLOSED'})).rejects.toMatchObject({status:409});
    expect(updateMany).not.toHaveBeenCalled();expect(create).not.toHaveBeenCalled();
  });
});
