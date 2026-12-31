import { randomUUID } from 'node:crypto';
import { PrismaService } from '../src/prisma/prisma.service.js';

describe('P0 migrated domain constraints (isolated PostgreSQL)', () => {
    let prisma: PrismaService;
    beforeAll(async () => { prisma = new PrismaService(); await prisma.onModuleInit(); });
    afterAll(async () => { await prisma.onModuleDestroy(); });

    it('does not allow two active deliveries for the same order or driver', async () => {
        const ids = { customer: randomUUID(), driverUser: randomUUID(), driver: randomUUID(), pharmacy: randomUUID(), orderA: randomUUID(), orderB: randomUUID(), deliveryA: randomUUID(), deliveryB: randomUUID(), deliveryC: randomUUID() };
        const phone = () => `+963${randomUUID().replace(/\D/g,'').padEnd(9,'0').slice(0,9)}`;
        try {
            await prisma.user.createMany({ data: [{ id: ids.customer, phone: phone(), role: 'CUSTOMER' }, { id: ids.driverUser, phone: phone(), role: 'DRIVER' }] });
            await prisma.driver.create({ data: { id: ids.driver, userId: ids.driverUser, approvalStatus: 'APPROVED' } });
            await prisma.pharmacy.create({ data: { id: ids.pharmacy, name: 'Synthetic P0 pharmacy', latitude: 35.5, longitude: 35.7, approvalStatus: 'APPROVED', operationalStatus: 'OPEN' } });
            const order = { customerId: ids.customer, pharmacyId: ids.pharmacy, deliveryAddress: 'Synthetic address', deliveryLatitude: 35.5, deliveryLongitude: 35.7 };
            await prisma.order.createMany({ data: [{ ...order, id: ids.orderA }, { ...order, id: ids.orderB }] });
            const delivery = { pickupAddress: 'Synthetic pickup', pickupLatitude: 35.5, pickupLongitude: 35.7, dropoffAddress: 'Synthetic dropoff', dropoffLatitude: 35.5, dropoffLongitude: 35.7 };
            await prisma.delivery.create({ data: { ...delivery, id: ids.deliveryA, orderId: ids.orderA, driverId: ids.driver, status: 'DRIVER_ASSIGNED' } });
            await expect(prisma.delivery.create({ data: { ...delivery, id: ids.deliveryB, orderId: ids.orderA, status: 'SEARCHING_FOR_DRIVER' } })).rejects.toMatchObject({ code: 'P2002' });
            await expect(prisma.delivery.create({ data: { ...delivery, id: ids.deliveryC, orderId: ids.orderB, driverId: ids.driver, status: 'DRIVER_ASSIGNED' } })).rejects.toMatchObject({ code: 'P2002' });
            expect(await prisma.delivery.count({ where: { id: { in: [ids.deliveryA, ids.deliveryB, ids.deliveryC] } } })).toBe(1);
            await prisma.delivery.update({ where: { id: ids.deliveryA }, data: { status: 'COMPLETED' } });
            await expect(prisma.delivery.create({ data: { ...delivery, id: ids.deliveryC, orderId: ids.orderB, driverId: ids.driver, status: 'DRIVER_ASSIGNED' } })).resolves.toMatchObject({ id: ids.deliveryC });
        } finally {
            await prisma.delivery.deleteMany({ where: { id: { in: [ids.deliveryA, ids.deliveryB, ids.deliveryC] } } });
            await prisma.order.deleteMany({ where: { id: { in: [ids.orderA, ids.orderB] } } });
            await prisma.driver.deleteMany({ where: { id: ids.driver } });
            await prisma.pharmacy.deleteMany({ where: { id: ids.pharmacy } });
            await prisma.user.deleteMany({ where: { id: { in: [ids.customer, ids.driverUser] } } });
        }
    });

    it('allows only one active consultation per customer, then permits a new one', async () => {
        const customer = randomUUID(), first = randomUUID(), second = randomUUID();
        try {
            await prisma.user.create({ data: { id: customer, phone: `+963${randomUUID().replace(/\D/g,'').padEnd(9,'0').slice(0,9)}`, role: 'CUSTOMER' } });
            const data = { customerId: customer, symptoms: 'Synthetic test only', duration: 'test', age: 30 };
            await prisma.consultation.create({ data: { ...data, id: first, status: 'REQUESTED' } });
            await expect(prisma.consultation.create({ data: { ...data, id: second, status: 'REQUESTED' } })).rejects.toMatchObject({ code: 'P2002' });
            await prisma.consultation.update({ where: { id: first }, data: { status: 'COMPLETED' } });
            await expect(prisma.consultation.create({ data: { ...data, id: second, status: 'REQUESTED' } })).resolves.toMatchObject({ id: second });
        } finally {
            await prisma.consultation.deleteMany({ where: { id: { in: [first, second] } } });
            await prisma.user.deleteMany({ where: { id: customer } });
        }
    });
});
