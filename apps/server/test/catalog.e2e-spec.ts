import { randomBytes, randomUUID } from 'node:crypto';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { AuthSessionService } from '../src/identity/auth-session.service.js';
import { OTP_DELIVERY } from '../src/identity/otp-delivery.port.js';
import { TestOtpDeliveryService } from '../src/identity/test-otp-delivery.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { verifyFixtureFacility, verifyFixtureProfessional } from './fixtures/verified-professional.js';
import { createFixtureInternalToken } from './fixtures/admin-session.js';

describe('Catalog and pharmacy inventory API (e2e)', () => {
    let app: INestApplication<App>;
    let prisma: PrismaService;
    const users = new Set<string>();
    const pharmacies = new Set<string>();
    let sequence = 0;
    type Role = 'CUSTOMER' | 'OWNER' | 'PHARMACIST' | 'ADMIN';
    const root = '/api/v1/catalog';
    const bearer = (token: string) => `Bearer ${token}`;
    const http = () => request(app.getHttpServer());

    beforeEach(async () => {
        vi.stubEnv('SHAFAQ_OTP_HASH_SECRET', randomBytes(32).toString('hex'));
        const fixture = await Test.createTestingModule({ imports: [AppModule] })
            .overrideProvider(OTP_DELIVERY).useClass(TestOtpDeliveryService).compile();
        app = fixture.createNestApplication();
        // Exercise the production DTO validation contract at the HTTP boundary.
        app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
        await app.init();
        prisma = app.get(PrismaService);
    });

    afterEach(async () => {
        try {
            const ids = (set: Set<string>) => ({ in: [...set] });
            // Scoped fixture-only cleanup. The suite's global preflight and Prisma
            // startup both verify the loopback database and isolation marker.
            if (users.size) await prisma.order.deleteMany({ where: { customerId: ids(users) } });
            if (pharmacies.size) await prisma.pharmacyCatalogStock.deleteMany({ where: { pharmacyId: ids(pharmacies) } });
            if (pharmacies.size) await prisma.pharmacy.deleteMany({ where: { id: ids(pharmacies) } });
            if (users.size) await prisma.catalogProduct.deleteMany({ where: { createdById: ids(users) } });
            if (users.size) {
                await prisma.auditLog.deleteMany({ where: { actorId: ids(users) } });
                await prisma.user.deleteMany({ where: { id: ids(users) } });
            }
        } finally {
            users.clear(); pharmacies.clear();
            vi.unstubAllEnvs();
            await app?.close();
        }
    });

    async function identity(role: Role) {
        const user = await prisma.user.create({ data: {
            phone: `+963991${Date.now().toString().slice(-6)}${++sequence}`, role,
        } });
        users.add(user.id);
        const token = role === 'CUSTOMER'
            ? (await app.get(AuthSessionService).createCustomerSession(user.id)).token
            : await createFixtureInternalToken(app, user.id);
        return { id: user.id, token };
    }
    async function pharmacy(ownerId: string, pharmacistId?: string) {
        const row = await prisma.pharmacy.create({ data: {
            name: `SYNTHETIC catalog pharmacy ${randomUUID()}`, address: 'Synthetic address',
            latitude: 35.5141, longitude: 35.7767, approvalStatus: 'APPROVED', operationalStatus: 'OPEN',
        } });
        pharmacies.add(row.id);
        await prisma.pharmacyMember.create({ data: { pharmacyId: row.id, userId: ownerId, role: 'OWNER', status: 'ACTIVE' } });
        await verifyFixtureFacility(prisma, row.id, ownerId);
        if (pharmacistId) {
            await prisma.pharmacyMember.create({ data: { pharmacyId: row.id, userId: pharmacistId, role: 'PHARMACIST', status: 'ACTIVE' } });
            await verifyFixtureProfessional(prisma, row.id, pharmacistId);
        }
        return row.id;
    }
    function draftData(suffix = randomUUID().slice(0, 8)) {
        return {
            genericName: `SYNTHETIC generic ${suffix}`, tradeName: `SYNTHETIC trade ${suffix}`,
            strength: 'TEST-strength', dosageForm: 'TEST-form', packageDescription: 'TEST-package',
            sourceReference: `SYNTHETIC: catalog fixture ${suffix}`, sourceVersion: 'TEST-v1',
        };
    }
    function submitDraft(token: string, data: object) {
        return http().post(`${root}/products`).set('Authorization', bearer(token)).send(data);
    }
    async function createDraft(token: string, data = draftData()) {
        const response = await submitDraft(token, data).expect(201);
        const product = response.body.data;
        expect(product.id).toEqual(expect.any(String));
        return { ...data, id: product.id as string };
    }
    function action(productId: string, verb: string, token: string, body = {}) {
        return http().post(`${root}/products/${productId}/${verb}`).set('Authorization', bearer(token)).send(body);
    }
    async function publish(adminToken: string, pharmacistToken: string, pharmacyId: string, data = draftData()) {
        const item = await createDraft(adminToken, data);
        await action(item.id, 'review', pharmacistToken, { pharmacyId }).expect(201);
        await action(item.id, 'approve', adminToken).expect(201);
        return item;
    }
    function stockList(pharmacyId: string, token: string, query = {}) {
        return http().get(`${root}/pharmacies/${pharmacyId}/stock`).set('Authorization', bearer(token)).query(query);
    }
    function stockUpdate(pharmacyId: string, productId: string, token: string, body: object) {
        return http().put(`${root}/pharmacies/${pharmacyId}/stock/${productId}`).set('Authorization', bearer(token)).send(body);
    }
    function publicSearch(query = {}) { return http().get(`${root}/products`).query(query); }
    const available = { availability: 'AVAILABLE', quantity: 3, expectedVersion: 0 };

    it('requires independent pharmacist review and MFA admin publication, and never publishes draft or retired records', async () => {
        const admin = await identity('ADMIN');
        const owner = await identity('OWNER');
        const pharmacist = await identity('PHARMACIST');
        const outsider = await identity('PHARMACIST');
        const customer = await identity('CUSTOMER');
        const pharmacyId = await pharmacy(owner.id, pharmacist.id);
        const details = draftData();
        await submitDraft(owner.token, details).expect(403);
        await submitDraft(customer.token, details).expect(401);
        const item = await createDraft(admin.token, details);
        expect((await publicSearch({ q: item.tradeName }).expect(200)).body.data.items).toEqual([]);
        await action(item.id, 'approve', admin.token).expect(409);
        await action(item.id, 'review', owner.token, { pharmacyId }).expect(403);
        await action(item.id, 'review', outsider.token, { pharmacyId }).expect(403);
        await action(item.id, 'approve', pharmacist.token).expect(403);
        await action(item.id, 'review', pharmacist.token, { pharmacyId }).expect(201);
        await prisma.pharmacyMember.update({ where: { pharmacyId_userId: { pharmacyId, userId: pharmacist.id } }, data: { status: 'INACTIVE' } });
        await action(item.id, 'approve', admin.token).expect(403);
        await prisma.pharmacyMember.update({ where: { pharmacyId_userId: { pharmacyId, userId: pharmacist.id } }, data: { status: 'ACTIVE' } });
        expect((await publicSearch({ q: item.tradeName }).expect(200)).body.data.items).toEqual([]);
        await action(item.id, 'approve', admin.token).expect(201);
        const provenance = await prisma.catalogProduct.findUniqueOrThrow({ where: { id: item.id } });
        expect(provenance).toMatchObject({ state: 'APPROVED', createdById: admin.id, reviewedById: pharmacist.id, reviewedPharmacyId: pharmacyId, approvedById: admin.id, reviewedAt: expect.any(Date), approvedAt: expect.any(Date) });
        const published = (await publicSearch({ q: item.tradeName }).expect(200)).body.data.items;
        expect(published).toHaveLength(1);
        expect(published[0]).toMatchObject({ id: item.id, tradeName: item.tradeName, genericName: item.genericName, availability: 'UNKNOWN' });
        expect(published[0]).not.toHaveProperty('sourceReference');
        expect(published[0]).not.toHaveProperty('reviewerId');
        expect(published[0]).not.toHaveProperty('approvedById');
        expect(published[0]).not.toHaveProperty('searchText');
        // The same synthetic approved row cannot become publicly visible or
        // writable just by switching the running API out of test mode.
        vi.stubEnv('NODE_ENV', 'production');
        try {
            expect((await publicSearch({ q: item.tradeName }).expect(200)).body.data.items).toEqual([]);
            await stockUpdate(pharmacyId, item.id, owner.token, available).expect(503);
        } finally { vi.stubEnv('NODE_ENV', 'test'); }
        await action(item.id, 'retire', owner.token).expect(403);
        await action(item.id, 'retire', admin.token).expect(201);
        const lifecycle = await prisma.auditLog.findMany({ where: { entityId: item.id, entityType: 'CatalogProduct' }, orderBy: { createdAt: 'asc' } });
        expect(lifecycle.map(row => [row.action,row.actorId])).toEqual([
            ['CATALOG_DRAFT_CREATED', admin.id], ['CATALOG_PROFESSIONAL_REVIEWED', pharmacist.id],
            ['CATALOG_SYNTHETIC_APPROVED', admin.id], ['CATALOG_RETIRED', admin.id],
        ]);
        expect((await publicSearch({ q: item.tradeName }).expect(200)).body.data.items).toEqual([]);
        await stockUpdate(pharmacyId, item.id, owner.token, available).expect(409);
    });

    it('rejects invalid product data and unsafe pagination, and searches normalized text deterministically', async () => {
        const admin = await identity('ADMIN');
        const owner = await identity('OWNER');
        const pharmacist = await identity('PHARMACIST');
        const pharmacyId = await pharmacy(owner.id, pharmacist.id);
        const data = draftData();
        for (const invalid of [
            { ...data, genericName: '' }, { ...data, sourceVersion: '' },
            { ...data, dosageForm: null }, { ...data, barcode: 'invalid barcode' },
            { ...data, status: 'APPROVED' }, { ...data, sourceReference: 'UNVERIFIED source' },
        ]) await submitDraft(admin.token, invalid).expect(400);
        for (const query of [{ page: -1 }, { page: 0 }, { limit: -1 }, { limit: 51 }, { page: '1.5' }, { q: 'x'.repeat(300) }]) {
            await publicSearch(query).expect(400);
            await stockList(pharmacyId, owner.token, query).expect(400);
        }
        const suffix = randomUUID().slice(0,8);
        const first = await publish(admin.token, pharmacist.token, pharmacyId, draftData(`${suffix} Alpha`));
        const second = await publish(admin.token, pharmacist.token, pharmacyId, draftData(`${suffix} Beta`));
        await submitDraft(admin.token, { ...draftData(`${suffix} Alpha`), tradeName: first.tradeName.toUpperCase() }).expect(409);
        const q = ` ${suffix.toUpperCase()} `;
        const one = (await publicSearch({ q, page: 1, limit: 1 }).expect(200)).body.data;
        const two = (await publicSearch({ q, page: 2, limit: 1 }).expect(200)).body.data;
        expect(one).toMatchObject({ page: 1, limit: 1, total: 2 });
        expect(two).toMatchObject({ page: 2, limit: 1, total: 2 });
        expect([one.items[0].id, two.items[0].id].sort()).toEqual([first.id, second.id].sort());
        const repeat = (await publicSearch({ q, page: 1, limit: 1 }).expect(200)).body.data;
        expect(repeat.items).toEqual(one.items);
    });

    it('restricts stock writes to active members and uses optimistic concurrency without revealing quantities', async () => {
        const admin = await identity('ADMIN');
        const owner = await identity('OWNER');
        const pharmacist = await identity('PHARMACIST');
        const foreignOwner = await identity('OWNER');
        const customer = await identity('CUSTOMER');
        const pharmacyId = await pharmacy(owner.id, pharmacist.id);
        const otherPharmacyId = await pharmacy(foreignOwner.id);
        const item = await publish(admin.token, pharmacist.token, pharmacyId);
        const before = (await stockList(pharmacyId, owner.token, { q: item.tradeName }).expect(200)).body.data.items[0];
        expect(before).toMatchObject({ id: item.id, availability: 'UNKNOWN', quantity: null, version: 0 });
        await http().get(`${root}/pharmacies/${pharmacyId}/stock`).expect(401);
        await stockList(pharmacyId, customer.token).expect(401);
        await stockList(pharmacyId, foreignOwner.token).expect(403);
        await stockUpdate(pharmacyId, item.id, foreignOwner.token, available).expect(403);
        await stockUpdate(pharmacyId, randomUUID(), owner.token, available).expect(409);
        for (const data of [
            { ...available, quantity: -1 }, { ...available, quantity: 1.5 },
            { ...available, quantity: 0 }, { ...available, availability: 'OUT_OF_STOCK' },
            { ...available, expectedVersion: -1 }, { ...available, status: 'APPROVED' },
        ]) await stockUpdate(pharmacyId, item.id, owner.token, data).expect(400);
        const racing = await Promise.all([
            stockUpdate(pharmacyId, item.id, owner.token, available),
            stockUpdate(pharmacyId, item.id, pharmacist.token, { ...available, quantity: 4 }),
        ]);
        expect(racing.map(r => r.status).sort()).toEqual([200,409]);
        const current = (await stockList(pharmacyId, owner.token, { q: item.tradeName }).expect(200)).body.data.items[0];
        expect(current.version).toBe(1);
        expect([3,4]).toContain(current.quantity);
        expect(current.updatedAt).toEqual(expect.any(String));
        await stockUpdate(pharmacyId, item.id, owner.token, available).expect(409);
        const publicHere = (await publicSearch({ pharmacyId, q: item.tradeName }).expect(200)).body.data.items[0];
        await prisma.pharmacy.update({ where: { id: pharmacyId }, data: { operationalStatus: 'CLOSED' } });
        expect((await publicSearch({ pharmacyId, q: item.tradeName }).expect(200)).body.data.items[0].availability).toBe('UNKNOWN');
        await prisma.pharmacy.update({ where: { id: pharmacyId }, data: { operationalStatus: 'OPEN' } });
        const publicThere = (await publicSearch({ pharmacyId: otherPharmacyId, q: item.tradeName }).expect(200)).body.data.items[0];
        expect(publicHere.availability).toBe('AVAILABLE');
        expect(publicThere.availability).toBe('UNKNOWN');
        expect(publicHere).not.toHaveProperty('quantity');
        expect(publicHere).not.toHaveProperty('version');
        expect(publicHere).not.toHaveProperty('updatedBy');
        // Simulate a stale report, not live stock movement.
        await prisma.pharmacyCatalogStock.update({ where: { pharmacyId_productId: { pharmacyId, productId: item.id } }, data: { updatedAt: new Date(Date.now() - 25 * 60 * 60 * 1000) } });
        expect((await publicSearch({ pharmacyId, q: item.tradeName }).expect(200)).body.data.items[0].availability).toBe('UNKNOWN');
        expect((await stockList(pharmacyId, owner.token, { q: item.tradeName }).expect(200)).body.data.items[0]).toMatchObject({ stale: true, version: 1 });
        await stockUpdate(pharmacyId, item.id, pharmacist.token, { availability: 'OUT_OF_STOCK', quantity: 0, expectedVersion: 1 }).expect(200);
        const soldOut = (await publicSearch({ pharmacyId, q: item.tradeName }).expect(200)).body.data.items[0];
        expect(soldOut.availability).toBe('OUT_OF_STOCK');
        const audit = await prisma.auditLog.findMany({ where: { actorId: { in: [owner.id, pharmacist.id] }, entityId: item.id, action: 'CATALOG_STOCK_UPDATED' } });
        expect(audit).toHaveLength(2);
        expect(audit.map(row => (row.metadata as { version: number }).version).sort()).toEqual([1, 2]);
        await stockUpdate(pharmacyId, item.id, owner.token, { availability: 'AVAILABLE', quantity: null, expectedVersion: 2 }).expect(200);
        expect((await stockList(pharmacyId, owner.token, { q: item.tradeName }).expect(200)).body.data.items[0]).toMatchObject({ quantity: null, availability: 'AVAILABLE', version: 3 });
        await stockUpdate(pharmacyId, item.id, owner.token, { availability: 'UNKNOWN', quantity: null, expectedVersion: 3 }).expect(200);
        expect((await publicSearch({ pharmacyId, q: item.tradeName }).expect(200)).body.data.items[0].availability).toBe('UNKNOWN');
        await prisma.pharmacyMember.update({ where: { pharmacyId_userId: { pharmacyId, userId: pharmacist.id } }, data: { status: 'INACTIVE' } });
        await stockUpdate(pharmacyId, item.id, pharmacist.token, { availability: 'UNKNOWN', quantity: null, expectedVersion: 4 }).expect(403);
        await prisma.pharmacy.update({ where: { id: pharmacyId }, data: { approvalStatus: 'SUSPENDED', operationalStatus: 'CLOSED' } });
        await stockList(pharmacyId, owner.token).expect(403);
        await stockUpdate(pharmacyId, item.id, owner.token, { availability: 'UNKNOWN', quantity: null, expectedVersion: 4 }).expect(403);
    });

    it('snapshots selected identity and does not bypass medication review in the order lifecycle', async () => {
        vi.stubEnv('SHAFAQ_PRICING_CURRENCY_UNIT', 'NEW_LIRA');
        vi.stubEnv('SHAFAQ_PRICING_BASE_FEE', '100');
        vi.stubEnv('SHAFAQ_PRICING_PER_KM', '10');
        vi.stubEnv('SHAFAQ_PRICING_MAX_DISTANCE_KM', '100');
        const admin = await identity('ADMIN');
        const owner = await identity('OWNER');
        const pharmacist = await identity('PHARMACIST');
        const customer = await identity('CUSTOMER');
        const pharmacyId = await pharmacy(owner.id, pharmacist.id);
        const unapproved = await createDraft(admin.token);
        const item = await publish(admin.token, pharmacist.token, pharmacyId);
        await stockUpdate(pharmacyId, item.id, owner.token, available).expect(200);
        const orderPayload = {
            pharmacyId, deliveryAddress: 'Synthetic address', deliveryLatitude: '35.5200000',
            deliveryLongitude: '35.7800000', requiresPrescription: false,
        };
        const submit = (medicineName: string, catalogProductId?: string, key = randomUUID()) => http()
            .post('/api/v1/orders').set('Authorization', bearer(customer.token)).set('Idempotency-Key', key)
            .send({ ...orderPayload, items: [{ medicineName, catalogProductId, quantity: 1 }] });
        await submit(unapproved.tradeName, unapproved.id).expect(409);
        await submit(item.tradeName, randomUUID()).expect(409);
        vi.stubEnv('NODE_ENV', 'production');
        try { await submit(item.tradeName, item.id).expect(503); }
        finally { vi.stubEnv('NODE_ENV', 'test'); }
        await submit('SYNTHETIC different product', item.id).expect(400);
        const key = randomUUID();
        const made = await submit(item.tradeName, item.id, key).expect(201);
        const orderId = made.body.id as string;
        const orderItem = made.body.items[0];
        expect(orderItem).toMatchObject({ catalogProductId: item.id, medicineName: item.tradeName, medicationSafety: { decision: 'UNVERIFIED' },
            catalogSnapshot: { ...item, barcode: null } });
        await submit(item.tradeName, undefined, key).expect(409);
        await http().post(`/api/v1/pharmacy/assignments/${made.body.assignments[0].id}/accept`)
            .set('Authorization', bearer(owner.token)).expect(200);
        const quote = () => http().post(`/api/v1/orders/${orderId}/quote`).set('Authorization', bearer(owner.token))
            .send({ currencyUnit: 'NEW_LIRA', items: [{ orderItemId: orderItem.id, available: true, unitPrice: 50 }] });
        await quote().expect(409);
        const review = (productName: string, token = pharmacist.token) => http()
            .post(`/api/v1/orders/${orderId}/items/${orderItem.id}/safety-review`).set('Authorization', bearer(token))
            .send({ decision: 'NON_PRESCRIPTION', expectedRevision: 0, productName,
                strength: item.strength, dosageForm: item.dosageForm, packageDescription: item.packageDescription,
                evidenceReference: 'SYNTHETIC fixture only' });
        await review(item.tradeName, owner.token).expect(403);
        await review('SYNTHETIC wrong identity').expect(409);
        await quote().expect(409);
        await review(item.tradeName).expect(200);
        await quote().expect(200);
        expect(await prisma.pharmacyCatalogStock.findUniqueOrThrow({ where: { pharmacyId_productId: { pharmacyId, productId: item.id } } })).toMatchObject({ quantity: 3, version: 1 });
        const stored = (await http().get(`/api/v1/orders/${orderId}`).set('Authorization', bearer(customer.token)).expect(200)).body.items[0];
        expect(stored).toMatchObject({ catalogProductId: item.id, medicineName: item.tradeName });
        await action(item.id, 'retire', admin.token).expect(201);
        await http().post(`/api/v1/orders/${orderId}/price-response`).set('Authorization', bearer(customer.token))
            .send({ decision: 'ACCEPT', currencyUnit: 'NEW_LIRA' }).expect(409);
        await submit(item.tradeName, item.id).expect(409);
        expect((await submit(item.tradeName, item.id, key).expect(201)).body.id).toBe(orderId);
        const history = (await http().get(`/api/v1/orders/${orderId}`).set('Authorization', bearer(customer.token)).expect(200)).body.items[0];
        expect(history).toMatchObject({ catalogProductId: stored.catalogProductId, medicineName: stored.medicineName });
        expect(history.catalogSnapshot).toEqual(orderItem.catalogSnapshot);
        const manual = await submit('SYNTHETIC free-text request').expect(201);
        expect(manual.body.items[0]).toMatchObject({ medicationSafety: { decision: 'UNVERIFIED' } });
    });
});
