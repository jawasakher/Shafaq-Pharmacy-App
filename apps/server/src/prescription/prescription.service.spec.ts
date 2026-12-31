import { describe, expect, it, vi } from 'vitest';
import type { PrismaService } from '../prisma/prisma.service.js';
import { PrescriptionService } from './prescription.service.js';
import type { PrivateStoragePort } from './storage/private-storage.port.js';

describe('Prescription upload rollback safety', () => {
    const bytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4//8/AAX+Av4N70a4AAAAAElFTkSuQmCC', 'base64');
    const file = { buffer: bytes, originalname: 'synthetic.png', mimetype: 'image/png', size: bytes.length };
    function simulate(reference: 'committed' | 'absent' | 'unknown') {
        const order = { id: 'synthetic-order', customerId: 'synthetic-customer', status: 'PENDING', prescription: null };
        const failure = new Error('simulated transaction result lost');
        const storage = {
            put: vi.fn().mockResolvedValue({ storageKey: 'synthetic-new-file', sizeBytes: bytes.length }),
            delete: vi.fn().mockResolvedValue(undefined),
        };
        const check = vi.fn();
        if (reference === 'unknown') check.mockRejectedValue(new Error('simulated database outage'));
        else check.mockResolvedValue(reference === 'committed' ? { id: 'synthetic-version' } : null);
        const prisma = {
            order: { findUnique: vi.fn().mockResolvedValue(order) },
            prescriptionVersion: { findFirst: check },
            $transaction: vi.fn().mockImplementation(async (callback: (tx: unknown) => Promise<unknown>) => {
                await callback({
                    $queryRaw: vi.fn().mockResolvedValue([{ id: order.id }]),
                    order: { findUnique: vi.fn().mockResolvedValue(order) },
                    prescription: { create: vi.fn().mockResolvedValue({ id: 'synthetic-prescription', orderId: order.id, status: 'UPLOADED', versions: [] }) },
                });
                throw failure;
            }),
        };
        const service = new PrescriptionService(prisma as unknown as PrismaService, storage as unknown as PrivateStoragePort);
        return { service, failure, storage, check };
    }

    it.each(['committed', 'unknown', 'absent'] as const)('preserves the original error and deletes only confirmed unreferenced uploads (%s)', async (reference) => {
        const fixture = simulate(reference);
        await expect(fixture.service.upload('synthetic-order', 'synthetic-customer', file)).rejects.toBe(fixture.failure);
        expect(fixture.check).toHaveBeenCalledWith({ where: { storageKey: 'synthetic-new-file' }, select: { id: true } });
        if (reference === 'absent') expect(fixture.storage.delete).toHaveBeenCalledExactlyOnceWith('synthetic-new-file');
        else expect(fixture.storage.delete).not.toHaveBeenCalled();
    });
});
