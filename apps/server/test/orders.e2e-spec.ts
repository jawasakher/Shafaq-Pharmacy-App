import { randomBytes, randomUUID } from 'node:crypto';
import { INestApplication } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import request from 'supertest';
import { App } from 'supertest/types.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AppModule } from '../src/app.module.js';
import { createFixtureInternalToken } from './fixtures/admin-session.js';
import { verifyFixtureFacility, verifyFixtureProfessional } from './fixtures/verified-professional.js';
import { OTP_DELIVERY } from '../src/identity/otp-delivery.port.js';
import { TestOtpDeliveryService } from '../src/identity/test-otp-delivery.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { OrdersService } from '../src/orders/orders.service.js';

describe('Orders API (e2e)', () => {
    let app: INestApplication<App>;
    let prisma: PrismaService;
    let otpDelivery: TestOtpDeliveryService;

    let phoneSequence = 0;

    const createdUserIds = new Set<string>();
    const createdPharmacyIds = new Set<string>();
    const createdOrderIds = new Set<string>();

    const nextTestPhone = () =>
        `+963991${Date.now().toString().slice(-6)}${++phoneSequence}`;

    beforeEach(async () => {
        process.env.SHAFAQ_OTP_HASH_SECRET = randomBytes(32).toString('hex');
        const moduleFixture: TestingModule =
            await Test.createTestingModule({
                imports: [AppModule],
            })
                .overrideProvider(OTP_DELIVERY)
                .useClass(TestOtpDeliveryService)
                .compile();

        app = moduleFixture.createNestApplication();

        await app.init();

        prisma = app.get(PrismaService);

        otpDelivery =
            app.get<TestOtpDeliveryService>(OTP_DELIVERY);
    });

    afterEach(async () => {
        try {
            if (createdOrderIds.size > 0) {
                await prisma.order.deleteMany({
                    where: {
                        id: {
                            in: [...createdOrderIds],
                        },
                    },
                });
            }

            if (createdPharmacyIds.size > 0) {
                await prisma.pharmacy.deleteMany({
                    where: {
                        id: {
                            in: [...createdPharmacyIds],
                        },
                    },
                });
            }

            if (createdUserIds.size > 0) {
                await prisma.user.deleteMany({
                    where: {
                        id: {
                            in: [...createdUserIds],
                        },
                    },
                });
            }
        } finally {
            vi.unstubAllEnvs();
            createdOrderIds.clear();
            createdPharmacyIds.clear();
            createdUserIds.clear();

            await app.close();
        }
    });

    async function authenticateCustomer(
        phone = nextTestPhone(),
    ) {
        await request(app.getHttpServer())
            .post('/api/v1/auth/otp/request')
            .set(
                'x-device-id',
                `e2e-orders-${phone}`,
            )
            .send({ phone })
            .expect(201);

        const code = otpDelivery.getCode(phone);

        expect(code).toMatch(/^\d{6}$/);

        const response = await request(
            app.getHttpServer(),
        )
            .post('/api/v1/auth/otp/verify')
            .send({
                phone,
                code,
            })
            .expect(201);

        const userId =
            response.body.data.user.id as string;

        createdUserIds.add(userId);

        return {
            phone,
            userId,
            token:
                response.body.data.session
                    .token as string,
        };
    }

    async function createUser(
        role:
            | 'CUSTOMER'
            | 'OWNER'
            | 'PHARMACIST'
            | 'ADMIN',
    ) {
        const user = await prisma.user.create({
            data: {
                phone: nextTestPhone(),
                role,
            },
        });

        createdUserIds.add(user.id);

        return user;
    }

    async function createInternalToken(
        userId: string,
    ) {
        return createFixtureInternalToken(app, userId);
    }

    async function createPharmacy(
        approvalStatus:
            | 'PENDING_APPROVAL'
            | 'APPROVED'
            | 'REJECTED'
            | 'SUSPENDED',
        operationalStatus:
            | 'OPEN'
            | 'CLOSED',
    ) {
        const pharmacy =
            await prisma.pharmacy.create({
                data: {
                    name: `E2E Orders Pharmacy ${Date.now()}-${Math.random()}`,
                    phone: '+963991234567',
                    address: 'Orders Test Address',
                    latitude: 35.5141,
                    longitude: 35.7767,
                    approvalStatus,
                    operationalStatus,
                },
            });

        createdPharmacyIds.add(pharmacy.id);
        if (approvalStatus === 'APPROVED') await verifyFixtureFacility(prisma, pharmacy.id);

        return pharmacy;
    }

    const syntheticReview = {
        decision: 'NON_PRESCRIPTION', expectedRevision: 0, productName: 'Synthetic fixture product',
        strength: 'TEST-strength', dosageForm: 'TEST-form', packageDescription: 'TEST-package',
        evidenceReference: 'SYNTHETIC TEST ONLY — not an official drug classification',
    };
    function reviewItem(orderId: string, itemId: string, token: string, overrides: Record<string, unknown> = {}) {
        return request(app.getHttpServer()).post(`/api/v1/orders/${orderId}/items/${itemId}/safety-review`)
            .set('Authorization', `Bearer ${token}`).send({ ...syntheticReview, ...overrides });
    }
    async function addSyntheticPharmacist(pharmacyId: string) {
        const pharmacist = await createUser('PHARMACIST');
        await prisma.pharmacyMember.create({data:{pharmacyId,userId:pharmacist.id,role:'PHARMACIST',status:'ACTIVE'}});
        await verifyFixtureProfessional(prisma, pharmacyId, pharmacist.id);
        return { pharmacist, token: await createInternalToken(pharmacist.id) };
    }

    // ============================================================
    // ORDER CREATION
    // ============================================================

    it('deduplicates concurrent submissions and refuses a different payload using the same key', async () => {
        const customer = await authenticateCustomer();
        const other = await authenticateCustomer();
        const pharmacy = await createPharmacy('APPROVED', 'OPEN');
        const key = randomUUID();
        const payload = {
            pharmacyId: pharmacy.id, deliveryAddress: 'Synthetic address',
            deliveryLatitude: '35.5200000', deliveryLongitude: '35.7800000',
            items: [{ medicineName: 'Synthetic medicine', quantity: 1 }],
        };
        const submit = (body: typeof payload, token = customer.token) => request(app.getHttpServer())
            .post('/api/v1/orders').set('Authorization', `Bearer ${token}`)
            .set('Idempotency-Key', key).send(body);
        const responses = await Promise.all([submit(payload), submit(payload), submit(payload)]);
        for (const response of responses) if (response.body.id) createdOrderIds.add(response.body.id);
        expect(responses.map(r => r.status)).toEqual([201, 201, 201]);
        const orderId = responses[0].body.id;
        expect(responses.map(r => r.body.id)).toEqual([orderId, orderId, orderId]);
        expect(await prisma.order.count({ where: { customerId: customer.userId } })).toBe(1);
        expect(await prisma.orderItem.count({ where: { orderId } })).toBe(1);
        expect(await prisma.pharmacyAssignment.count({ where: { orderId } })).toBe(1);
        await submit({ ...payload, deliveryAddress: 'Changed' }).expect(409);
        const receipt = await request(app.getHttpServer()).post('/api/v1/orders/submission-status').set('Authorization', `Bearer ${customer.token}`).set('Idempotency-Key', key).expect(200);
        expect(receipt.body.id).toBe(orderId);
        await request(app.getHttpServer()).post('/api/v1/orders/submission-status').set('Authorization', `Bearer ${other.token}`).set('Idempotency-Key', key).expect(404);
        const another = await submit(payload, other.token).expect(201);
        createdOrderIds.add(another.body.id);
        expect(another.body.id).not.toBe(orderId);
        await request(app.getHttpServer()).post('/api/v1/orders').set('Authorization', `Bearer ${customer.token}`)
            .send(payload).expect(400);
        const list = await request(app.getHttpServer()).get('/api/v1/orders')
            .set('Authorization', `Bearer ${customer.token}`).expect(200);
        expect(list.body.items.map((row: { id: string }) => row.id)).toEqual([orderId]);
        expect(list.body.items[0]).not.toHaveProperty('requestFingerprint');
        await request(app.getHttpServer()).get(`/api/v1/orders/${orderId}`)
            .set('Authorization', `Bearer ${other.token}`).expect(404);
        await request(app.getHttpServer()).get(`/api/v1/orders/${orderId}`)
            .set('Authorization', `Bearer ${customer.token}`).expect(200);
        await request(app.getHttpServer()).get(`/api/v1/orders/${orderId}/assignments`).set('Authorization', `Bearer ${other.token}`).expect(404);
        const assignments=await request(app.getHttpServer()).get(`/api/v1/orders/${orderId}/assignments`).set('Authorization', `Bearer ${customer.token}`).expect(200);
        expect(assignments.body.data.items).toHaveLength(1);
        await request(app.getHttpServer()).get('/api/v1/orders').query({cursor:orderId}).set('Authorization', `Bearer ${other.token}`).expect(404);
        await request(app.getHttpServer()).get('/api/v1/orders').query({limit:101}).set('Authorization', `Bearer ${customer.token}`).expect(400);
    });

    it('atomically reconciles abandoned submissions, including a late POST and independent customers', async () => {
        const customer = await authenticateCustomer();
        const other = await authenticateCustomer();
        const pharmacy = await createPharmacy('APPROVED','OPEN');
        const payload = { pharmacyId: pharmacy.id, deliveryAddress: 'Synthetic address',
            deliveryLatitude: '35.5200000', deliveryLongitude: '35.7800000',
            items: [{ medicineName: 'Synthetic medicine', quantity: 1 }] };
        const submit = (key: string, token = customer.token) => request(app.getHttpServer())
            .post('/api/v1/orders').set('Authorization', `Bearer ${token}`).set('Idempotency-Key', key).send(payload);
        const abandon = (key: string, token = customer.token) => request(app.getHttpServer())
            .post('/api/v1/orders/submission-abandon').set('Authorization', `Bearer ${token}`).set('Idempotency-Key', key);
        const key = randomUUID();
        expect((await abandon(key).expect(200)).body.outcome).toBe('ABANDONED');
        expect((await abandon(key).expect(200)).body.outcome).toBe('ABANDONED');
        await submit(key).expect(409);
        const foreign = await submit(key, other.token).expect(201);
        createdOrderIds.add(foreign.body.id);
        expect((await abandon(key, other.token).expect(200)).body).toMatchObject({outcome:'SUBMITTED',orderId:foreign.body.id});
        expect(await prisma.order.count({where:{customerId:customer.userId}})).toBe(0);
        const racingKey = randomUUID();
        const [created, abandoned] = await Promise.all([submit(racingKey), abandon(racingKey)]);
        if (created.body.id) createdOrderIds.add(created.body.id);
        expect(abandoned.status).toBe(200);
        if (created.status === 201) {
            expect(abandoned.body).toMatchObject({outcome:'SUBMITTED',orderId:created.body.id});
            expect((await submit(racingKey).expect(201)).body.id).toBe(created.body.id);
        } else {
            expect(created.status).toBe(409);
            expect(abandoned.body.outcome).toBe('ABANDONED');
            await submit(racingKey).expect(409);
        }
        expect(await prisma.order.count({where:{customerId:customer.userId,idempotencyKey:racingKey}})).toBe(created.status===201 ? 1 : 0);
    });

    it('blocks pharmacy intake until a required prescription is uploaded', async () => {
        const customer = await authenticateCustomer();
        const pharmacy = await createPharmacy('APPROVED', 'OPEN');
        const owner = await createUser('OWNER');
        await prisma.pharmacyMember.create({ data: {
            pharmacyId: pharmacy.id, userId: owner.id, role: 'OWNER', status: 'ACTIVE',
        } });
        const response = await request(app.getHttpServer()).post('/api/v1/orders')
            .set('Authorization', `Bearer ${customer.token}`).set('Idempotency-Key', randomUUID())
            .send({ pharmacyId: pharmacy.id, deliveryAddress: 'Synthetic address',
                deliveryLatitude: '35.5200000', deliveryLongitude: '35.7800000',
                items: [{ medicineName: 'Synthetic medicine', quantity: 1 }], requiresPrescription: true }).expect(201);
        createdOrderIds.add(response.body.id);
        const token = await createInternalToken(owner.id);
        const offered = await request(app.getHttpServer()).get('/api/v1/pharmacy/assignments/offers')
            .set('Authorization', `Bearer ${token}`).expect(200);
        expect(offered.body.data.items).toHaveLength(0);
        await request(app.getHttpServer()).post(`/api/v1/pharmacy/assignments/${response.body.assignments[0].id}/accept`)
            .set('Authorization', `Bearer ${token}`).expect(409);
    });

    it('confirms quotes only by owning customer and prepares only a valid paid order as active pharmacy', async () => {
        vi.stubEnv('SHAFAQ_PRICING_CURRENCY_UNIT', 'NEW_LIRA');
        vi.stubEnv('SHAFAQ_PRICING_BASE_FEE', '100');
        vi.stubEnv('SHAFAQ_PRICING_PER_KM', '10');
        vi.stubEnv('SHAFAQ_PRICING_MAX_DISTANCE_KM', '100');
        const customer = await authenticateCustomer();
        const stranger = await authenticateCustomer();
        const pharmacy = await createPharmacy('APPROVED', 'OPEN');
        const owner = await createUser('OWNER');
        const outsider = await createUser('OWNER');
        await prisma.pharmacyMember.create({ data: {
            pharmacyId: pharmacy.id, userId: owner.id, role: 'OWNER', status: 'ACTIVE',
        } });
        const response = await request(app.getHttpServer()).post('/api/v1/orders')
            .set('Authorization', `Bearer ${customer.token}`).set('Idempotency-Key', randomUUID())
            .send({ pharmacyId: pharmacy.id, deliveryAddress: 'Synthetic address',
                deliveryLatitude: '35.5200000', deliveryLongitude: '35.7800000',
                items: [{ medicineName: 'Synthetic medicine', quantity: 1 }] }).expect(201);
        const orderId = response.body.id as string;
        createdOrderIds.add(orderId);
        const pharmacyToken = await createInternalToken(owner.id);
        const outsiderToken = await createInternalToken(outsider.id);
        const pharmacyPost = (action: string, token = pharmacyToken) => request(app.getHttpServer())
            .post(`/api/v1/orders/${orderId}/${action}`).set('Authorization', `Bearer ${token}`);
        await request(app.getHttpServer()).post(`/api/v1/pharmacy/assignments/${response.body.assignments[0].id}/accept`)
            .set('Authorization', `Bearer ${pharmacyToken}`).expect(200);
        const itemId = response.body.items[0].id as string;
        const quoteBody = {currencyUnit:'NEW_LIRA',items:[{orderItemId:itemId,available:true,unitPrice:50}]};
        expect(response.body.currencyUnit).toBe('NEW_LIRA');
        await pharmacyPost('quote').send(quoteBody).expect(409);
        await reviewItem(orderId,itemId,pharmacyToken).expect(403);
        const staff = await addSyntheticPharmacist(pharmacy.id);
        await reviewItem(orderId,itemId,staff.token,{evidenceReference:''}).expect(400);
        await reviewItem(orderId,itemId,staff.token,{decision:'UNVERIFIED'}).expect(200);
        await pharmacyPost('quote').send(quoteBody).expect(409);
        const competing = await Promise.all([
            reviewItem(orderId,itemId,staff.token,{expectedRevision:1,decision:'NOT_PERMITTED'}),
            reviewItem(orderId,itemId,staff.token,{expectedRevision:1,decision:'UNVERIFIED'}),
        ]);
        expect(competing.map(x=>x.status).sort((a,b)=>a-b)).toEqual([200,409]);
        await pharmacyPost('quote').send(quoteBody).expect(409);
        await reviewItem(orderId,itemId,staff.token,{expectedRevision:2}).expect(200);
        expect(await prisma.orderItemSafetyReview.count({where:{orderItemId:itemId}})).toBe(3);
        await pharmacyPost('quote').send({items:quoteBody.items}).expect(409);
        await prisma.order.update({where:{id:orderId},data:{currencyUnit:'UNVERIFIED'}});
        await pharmacyPost('quote').send(quoteBody).expect(409);
        await prisma.order.update({where:{id:orderId},data:{currencyUnit:'NEW_LIRA'}});
        vi.stubEnv('SHAFAQ_PRICING_CURRENCY_UNIT','');
        await pharmacyPost('quote').send(quoteBody).expect(503);
        vi.stubEnv('SHAFAQ_PRICING_CURRENCY_UNIT','NEW_LIRA');
        for (const invalidPrice of [1.005, 10000000000]) {
            await pharmacyPost('quote').send({ currencyUnit: 'NEW_LIRA', items: [{
                orderItemId: response.body.items[0].id, available: true, unitPrice: invalidPrice,
            }] }).expect(400);
            expect((await prisma.order.findUniqueOrThrow({where:{id:orderId}})).status).toBe('PHARMACY_REVIEWING');
            expect((await prisma.orderItem.findUniqueOrThrow({where:{id:response.body.items[0].id}})).status).toBe('PENDING');
        }
        vi.stubEnv('SHAFAQ_PRICING_BASE_FEE','NaN');
        await pharmacyPost('quote').send({ currencyUnit: 'NEW_LIRA', items: [{
            orderItemId: response.body.items[0].id, available: true, unitPrice: 50,
        }] }).expect(503);
        vi.stubEnv('SHAFAQ_PRICING_BASE_FEE','100');
        const quote = await pharmacyPost('quote').send({ currencyUnit: 'NEW_LIRA', items: [{
            orderItemId: response.body.items[0].id, available: true, unitPrice: 50,
        }] }).expect(200);
        expect(quote.body.status).toBe('CUSTOMER_CONFIRMATION_PENDING');
        expect(quote.body.pricingCurrencyUnit).toBe('NEW_LIRA');
        const priceResponse = (token: string) => request(app.getHttpServer())
            .post(`/api/v1/orders/${orderId}/price-response`).set('Authorization', `Bearer ${token}`)
            .send({ decision: 'ACCEPT', currencyUnit: 'NEW_LIRA' });
        await priceResponse(stranger.token).expect(404);
        await request(app.getHttpServer()).post(`/api/v1/orders/${orderId}/price-response`)
            .set('Authorization',`Bearer ${customer.token}`).send({decision:'ACCEPT'}).expect(409);
        await prisma.order.update({where:{id:orderId},data:{pricingCurrencyUnit:null}});
        await priceResponse(customer.token).expect(409);
        await prisma.order.update({where:{id:orderId},data:{pricingCurrencyUnit:'NEW_LIRA'}});
        // Corruption of the stored totals cannot be accepted as a sealed quote.
        await prisma.order.update({where:{id:orderId},data:{totalAmount:0}});
        await priceResponse(customer.token).expect(409);
        expect((await prisma.order.findUniqueOrThrow({where:{id:orderId}})).status).toBe('CUSTOMER_CONFIRMATION_PENDING');
        await prisma.order.update({where:{id:orderId},data:{totalAmount:quote.body.totalAmount}});
        await priceResponse(customer.token).expect(200);
        await priceResponse(customer.token).expect(409);
        await pharmacyPost('prepare').expect(409);
        // Controlled synthetic DB fixture simulates a verified external payment; no payment endpoint or provider is enabled.
        const payment = await prisma.payment.create({ data: { orderId, idempotencyKey: randomUUID(),
            amount: quote.body.totalAmount, currency: quote.body.currency, currencyUnit: 'NEW_LIRA', status: 'UNKNOWN' } });
        try {
            await prisma.order.update({ where: { id: orderId }, data: { status: 'PAID' } });
            await pharmacyPost('prepare').expect(409);
            await prisma.payment.update({ where: { id: payment.id }, data: { status: 'PAID', paidAt: new Date(), amount: 0 } });
            await pharmacyPost('prepare').expect(409);
            await prisma.payment.update({ where: { id: payment.id }, data: { amount: quote.body.totalAmount } });
            await pharmacyPost('prepare', outsiderToken).expect(400);
            await prisma.payment.update({where:{id:payment.id},data:{currencyUnit:'UNVERIFIED'}});
            await pharmacyPost('prepare').expect(409);
            await prisma.payment.update({where:{id:payment.id},data:{currencyUnit:'NEW_LIRA'}});
            // Even a historical PAID row cannot authorize production settlement.
            vi.stubEnv('NODE_ENV','production');
            try {
                const disabled = await pharmacyPost('prepare').expect(503);
                expect(disabled.body.code).toBe('PAYMENT_SETTLEMENT_UNVERIFIED');
                expect((await prisma.order.findUniqueOrThrow({where:{id:orderId}})).status).toBe('PAID');
            } finally { vi.stubEnv('NODE_ENV','test'); }
            const prep = await pharmacyPost('prepare').expect(200);
            expect(prep.body.status).toBe('PHARMACY_PREPARING');
            const races = await Promise.all([pharmacyPost('ready'), pharmacyPost('ready')]);
            expect(races.map(r => r.status).sort((a,b) => a-b)).toEqual([200,409]);
            expect(await prisma.orderStateHistory.count({ where: { orderId, newState: 'READY_FOR_PICKUP' } })).toBe(1);
            expect(await prisma.notification.count({where:{userId:customer.userId,type:'ORDER_STATUS',body:'طلبك جاهز للاستلام من الصيدلية'}})).toBe(1);
            expect(await prisma.notification.count({where:{userId:stranger.userId,type:'ORDER_STATUS'}})).toBe(0);
            expect(await prisma.notification.count({where:{userId:outsider.id,type:'ORDER_STATUS'}})).toBe(0);
            const active = await request(app.getHttpServer()).get('/api/v1/pharmacy/assignments/active')
                .set('Authorization', `Bearer ${pharmacyToken}`).expect(200);
            expect(active.body.data.items).toEqual(expect.arrayContaining([expect.objectContaining({ orderId })]));
        } finally {
            await prisma.payment.delete({ where: { id: payment.id } });
        }
    });

    it('creates a pending order with medicine items for an authenticated customer', async () => {
        const {
            token,
            userId,
        } = await authenticateCustomer();

        const pharmacy =
            await createPharmacy(
                'APPROVED',
                'OPEN',
            );

        const response = await request(
            app.getHttpServer(),
        )
            .post('/api/v1/orders')
            .set('Idempotency-Key', randomUUID())
            .set(
                'Authorization',
                `Bearer ${token}`,
            )
            .send({
                pharmacyId: pharmacy.id,
                deliveryAddress:
                    'Test Delivery Address',
                deliveryLatitude: '35.5200000',
                deliveryLongitude: '35.7800000',
                items: [
                    {
                        medicineName:
                            'Synthetic product A',
                        quantity: 2,
                    },
                    {
                        medicineName:
                            'Synthetic product B',
                        quantity: 1,
                    },
                ],
            })
            .expect(201);

        const orderId =
            response.body.id as string;

        createdOrderIds.add(orderId);

        expect(response.body).toMatchObject({
            id: orderId,
            status: 'PENDING',
            deliveryAddress:
                'Test Delivery Address',
        });

        expect(response.body.items).toHaveLength(2);

        expect(response.body.items).toEqual(
            expect.arrayContaining([
                expect.objectContaining({
                    medicineName:
                        'Synthetic product A',
                    quantity: 2,
                    status: 'PENDING',
                }),
                expect.objectContaining({
                    medicineName:
                        'Synthetic product B',
                    quantity: 1,
                    status: 'PENDING',
                }),
            ]),
        );

        const savedOrder =
            await prisma.order.findUnique({
                where: {
                    id: orderId,
                },
                include: {
                    items: true,
                },
            });

        expect(savedOrder).not.toBeNull();

        expect(
            savedOrder?.customerId,
        ).toBe(userId);

        expect(
            savedOrder?.pharmacyId,
        ).toBe(pharmacy.id);

        expect(
            savedOrder?.status,
        ).toBe('PENDING');

        expect(
            savedOrder?.items,
        ).toHaveLength(2);
    });

    it('creates an offered pharmacy assignment and activates it on pharmacy acceptance', async () => {
        const customer = await authenticateCustomer();
        const owner = await createUser('OWNER');
        const pharmacy = await createPharmacy('APPROVED', 'OPEN');

        await prisma.pharmacyMember.create({
            data: {
                pharmacyId: pharmacy.id,
                userId: owner.id,
                role: 'OWNER',
                status: 'ACTIVE',
            },
        });

        const createResponse = await request(
            app.getHttpServer(),
        )
            .post('/api/v1/orders')
            .set('Idempotency-Key', randomUUID())
            .set('Authorization', `Bearer ${customer.token}`)
            .send({
                pharmacyId: pharmacy.id,
                deliveryAddress: 'Assignment Test Address',
                deliveryLatitude: '35.5200000',
                deliveryLongitude: '35.7800000',
                items: [
                    {
                        medicineName: 'Synthetic product A',
                        quantity: 1,
                    },
                ],
            })
            .expect(201);

        const assignmentId =
            createResponse.body.assignments[0].id as string;
        createdOrderIds.add(createResponse.body.id as string);
        const ownerToken = await createInternalToken(owner.id);

        const acceptResponse = await request(
            app.getHttpServer(),
        )
            .post(
                `/api/v1/pharmacy/assignments/${assignmentId}/accept`,
            )
            .set('Authorization', `Bearer ${ownerToken}`)
            .expect(200);

        expect(acceptResponse.body.data.status).toBe('ACTIVE');
        expect(acceptResponse.body.data.order.status).toBe(
            'PHARMACY_REVIEWING',
        );
    });

    it('allows an active pharmacy member to quote the complete order and moves it to customer confirmation', async () => {
        const customer = await authenticateCustomer();
        const owner = await createUser('OWNER');
        const pharmacy = await createPharmacy('APPROVED', 'OPEN');

        await prisma.pharmacyMember.create({
            data: {
                pharmacyId: pharmacy.id,
                userId: owner.id,
                role: 'OWNER',
                status: 'ACTIVE',
            },
        });

        const createResponse = await request(
            app.getHttpServer(),
        )
            .post('/api/v1/orders')
            .set('Idempotency-Key', randomUUID())
            .set('Authorization', `Bearer ${customer.token}`)
            .send({
                pharmacyId: pharmacy.id,
                deliveryAddress: 'Quote Test Address',
                deliveryLatitude: '35.5200000',
                deliveryLongitude: '35.7800000',
                items: [
                    {
                        medicineName: 'Synthetic product A',
                        quantity: 2,
                    },
                    {
                        medicineName: 'Synthetic product B',
                        quantity: 1,
                    },
                ],
            })
            .expect(201);

        const orderId = createResponse.body.id as string;
        const assignmentId =
            createResponse.body.assignments[0].id as string;
        createdOrderIds.add(orderId);

        const ownerToken = await createInternalToken(owner.id);
        const unrelatedOwner = await createUser('OWNER');
        const unrelatedPharmacy = await createPharmacy('APPROVED', 'OPEN');
        await prisma.pharmacyMember.create({ data: {
            pharmacyId: unrelatedPharmacy.id, userId: unrelatedOwner.id,
            role: 'OWNER', status: 'ACTIVE',
        } });
        const unrelatedToken = await createInternalToken(unrelatedOwner.id);

        const offers = await request(app.getHttpServer())
            .get('/api/v1/pharmacy/assignments/offers')
            .set('Authorization', `Bearer ${ownerToken}`).expect(200);
        expect(offers.body.data.items).toEqual(expect.arrayContaining([
            expect.objectContaining({ id: assignmentId, orderId, order: expect.objectContaining({ status: 'PENDING' }) }),
        ]));
        const otherOffers = await request(app.getHttpServer())
            .get('/api/v1/pharmacy/assignments/offers')
            .set('Authorization', `Bearer ${unrelatedToken}`).expect(200);
        expect(otherOffers.body.data.items).not.toEqual(expect.arrayContaining([
            expect.objectContaining({ orderId }),
        ]));

        await request(app.getHttpServer())
            .post(
                `/api/v1/pharmacy/assignments/${assignmentId}/accept`,
            )
            .set('Authorization', `Bearer ${ownerToken}`)
            .set('x-request-id', 'order-receive-e2e')
            .expect(200);

        const queue = await request(app.getHttpServer())
            .get('/api/v1/pharmacy/assignments/reviewing')
            .set('Authorization', `Bearer ${ownerToken}`).expect(200);
        expect(queue.body.data.items).toEqual(expect.arrayContaining([
            expect.objectContaining({ orderId, status: 'ACTIVE', order: expect.objectContaining({ status: 'PHARMACY_REVIEWING', items: expect.any(Array) }) }),
        ]));
        const otherQueue = await request(app.getHttpServer())
            .get('/api/v1/pharmacy/assignments/reviewing')
            .set('Authorization', `Bearer ${unrelatedToken}`).expect(200);
        expect(otherQueue.body.data.items).not.toEqual(expect.arrayContaining([
            expect.objectContaining({ orderId }),
        ]));

        const reviewingStaff = await addSyntheticPharmacist(pharmacy.id);
        for (const item of createResponse.body.items) await reviewItem(orderId,item.id,reviewingStaff.token).expect(200);
        const previousBase = process.env.SHAFAQ_PRICING_BASE_FEE;
        const previousPerKm = process.env.SHAFAQ_PRICING_PER_KM;
        const previousMaxDistance =
            process.env.SHAFAQ_PRICING_MAX_DISTANCE_KM;

        vi.stubEnv('SHAFAQ_PRICING_CURRENCY_UNIT', 'NEW_LIRA');
        process.env.SHAFAQ_PRICING_BASE_FEE = '100';
        process.env.SHAFAQ_PRICING_PER_KM = '10';
        process.env.SHAFAQ_PRICING_MAX_DISTANCE_KM = '100';

        try {
            const quoteResponse = await request(
                app.getHttpServer(),
            )
                .post(`/api/v1/orders/${orderId}/quote`)
                .set(
                    'Authorization',
                    `Bearer ${ownerToken}`,
                )
                .set('x-request-id', 'order-quote-e2e')
                .send({
                currencyUnit: 'NEW_LIRA',
                    items: [
                        {
                            orderItemId:
                                createResponse.body.items[0].id,
                            available: true,
                            unitPrice: 50,
                        },
                        {
                            orderItemId:
                                createResponse.body.items[1].id,
                            available: true,
                            unitPrice: 25,
                        },
                    ],
                    medicineSubtotal: 1,
                    deliveryFee: 1,
                })
                .expect(200);

            expect(quoteResponse.body.status).toBe(
                'CUSTOMER_CONFIRMATION_PENDING',
            );
            expect(
                quoteResponse.body.medicineSubtotal,
            ).toBe('125');
            expect(
                quoteResponse.body.currency,
            ).toBe('SYP');

            const deliveryFee =
                Number(quoteResponse.body.deliveryFee);
            const totalAmount =
                Number(quoteResponse.body.totalAmount);

            expect(deliveryFee).toBeGreaterThanOrEqual(100);
            expect(totalAmount).toBeCloseTo(
                125 + deliveryFee,
                2,
            );
            expect(
                quoteResponse.body.items,
            ).toEqual(
                expect.arrayContaining([
                    expect.objectContaining({
                        status: 'AVAILABLE',
                        unitPrice: '50',
                        totalPrice: '100',
                    }),
                    expect.objectContaining({
                        status: 'AVAILABLE',
                        unitPrice: '25',
                        totalPrice: '25',
                    }),
                ]),
            );
            const history = await prisma.orderStateHistory.findMany({ where: { orderId } });
            expect(history).toHaveLength(3);
            expect(history).toEqual(expect.arrayContaining([
                expect.objectContaining({ previousState: 'PENDING', newState: 'PHARMACY_REVIEWING', actorId: owner.id, requestId: 'order-receive-e2e', timestamp: expect.any(Date) }),
                expect.objectContaining({ previousState: 'PHARMACY_REVIEWING', newState: 'PHARMACY_CONFIRMED', actorId: owner.id, requestId: 'order-quote-e2e', timestamp: expect.any(Date) }),
                expect.objectContaining({ previousState: 'PHARMACY_CONFIRMED', newState: 'CUSTOMER_CONFIRMATION_PENDING', actorId: owner.id, requestId: 'order-quote-e2e', timestamp: expect.any(Date) }),
            ]));
            const afterQuote = await request(app.getHttpServer())
                .get('/api/v1/pharmacy/assignments/reviewing')
                .set('Authorization', `Bearer ${ownerToken}`).expect(200);
            expect(afterQuote.body.data.items).not.toEqual(expect.arrayContaining([
                expect.objectContaining({ orderId }),
            ]));
        } finally {
            if (previousBase === undefined) {
                delete process.env.SHAFAQ_PRICING_BASE_FEE;
            } else {
                process.env.SHAFAQ_PRICING_BASE_FEE =
                    previousBase;
            }

            if (previousPerKm === undefined) {
                delete process.env.SHAFAQ_PRICING_PER_KM;
            } else {
                process.env.SHAFAQ_PRICING_PER_KM =
                    previousPerKm;
            }

            if (previousMaxDistance === undefined) {
                delete process.env.SHAFAQ_PRICING_MAX_DISTANCE_KM;
            } else {
                process.env.SHAFAQ_PRICING_MAX_DISTANCE_KM =
                    previousMaxDistance;
            }
        }
    });

    it('does not finalize pricing when any requested medicine is unavailable', async () => {
        const customer = await authenticateCustomer();
        const pharmacist = await createUser('PHARMACIST');
        const pharmacy = await createPharmacy('APPROVED', 'OPEN');

        await prisma.pharmacyMember.create({
            data: {
                pharmacyId: pharmacy.id,
                userId: pharmacist.id,
                role: 'PHARMACIST',
                status: 'ACTIVE',
            },
        });
        await verifyFixtureProfessional(prisma, pharmacy.id, pharmacist.id);

        const createResponse = await request(
            app.getHttpServer(),
        )
            .post('/api/v1/orders')
            .set('Idempotency-Key', randomUUID())
            .set('Authorization', `Bearer ${customer.token}`)
            .send({
                pharmacyId: pharmacy.id,
                deliveryAddress: 'Unavailable Medicine Address',
                deliveryLatitude: '35.5200000',
                deliveryLongitude: '35.7800000',
                items: [
                    {
                        medicineName: 'Synthetic product A',
                        quantity: 1,
                    },
                    {
                        medicineName: 'Synthetic product X',
                        quantity: 1,
                    },
                ],
            })
            .expect(201);

        const orderId = createResponse.body.id as string;
        const assignmentId =
            createResponse.body.assignments[0].id as string;
        createdOrderIds.add(orderId);

        const pharmacistToken =
            await createInternalToken(
                pharmacist.id,
            );

        await request(app.getHttpServer())
            .post(
                `/api/v1/pharmacy/assignments/${assignmentId}/accept`,
            )
            .set(
                'Authorization',
                `Bearer ${pharmacistToken}`,
            )
            .expect(200);

        // Only the available item is verified; unverified unavailable items cannot be fulfilled.
        await reviewItem(orderId,createResponse.body.items[0].id,pharmacistToken).expect(200);
        const quoteResponse = await request(
            app.getHttpServer(),
        )
            .post(`/api/v1/orders/${orderId}/quote`)
            .set(
                'Authorization',
                `Bearer ${pharmacistToken}`,
            )
            .send({
                currencyUnit: 'NEW_LIRA',
                items: [
                    {
                        orderItemId:
                            createResponse.body.items[0].id,
                        available: true,
                        unitPrice: 50,
                    },
                    {
                        orderItemId:
                            createResponse.body.items[1].id,
                        available: false,
                    },
                ],
            })
            .expect(200);

        expect(
            quoteResponse.body.status,
        ).toBe('PHARMACY_REVIEWING');
        expect(
            quoteResponse.body.medicineSubtotal,
        ).toBeNull();
        expect(
            quoteResponse.body.totalAmount,
        ).toBeNull();

        expect(
            quoteResponse.body.items,
        ).toEqual(
            expect.arrayContaining([
                expect.objectContaining({
                    status: 'AVAILABLE',
                    unitPrice: '50',
                    totalPrice: '50',
                }),
                expect.objectContaining({
                    status: 'UNAVAILABLE',
                    unitPrice: null,
                    totalPrice: null,
                }),
            ]),
        );
    });

    it('rejects ADMIN from normal pharmacy assignment acceptance', async () => {
        const customer = await authenticateCustomer();
        const admin = await createUser('ADMIN');
        const pharmacy = await createPharmacy('APPROVED', 'OPEN');

        const createResponse = await request(
            app.getHttpServer(),
        )
            .post('/api/v1/orders')
            .set('Idempotency-Key', randomUUID())
            .set('Authorization', `Bearer ${customer.token}`)
            .send({
                pharmacyId: pharmacy.id,
                deliveryAddress: 'Admin Assignment Address',
                deliveryLatitude: '35.5200000',
                deliveryLongitude: '35.7800000',
                items: [
                    {
                        medicineName: 'Synthetic product A',
                        quantity: 1,
                    },
                ],
            })
            .expect(201);

        const orderId = createResponse.body.id as string;
        const assignmentId =
            createResponse.body.assignments[0].id as string;
        createdOrderIds.add(orderId);

        const adminToken =
            await createInternalToken(admin.id);

        await request(app.getHttpServer())
            .post(
                `/api/v1/pharmacy/assignments/${assignmentId}/accept`,
            )
            .set(
                'Authorization',
                `Bearer ${adminToken}`,
            )
            .expect(403);

        const assignment =
            await prisma.pharmacyAssignment.findUnique({
                where: { id: assignmentId },
                select: { status: true },
            });

        expect(assignment?.status).toBe('OFFERED');
    });

    it('transfers a reviewing order only after the receiving pharmacy accepts', async () => {
        const customer = await authenticateCustomer();
        const currentOwner = await createUser('OWNER');
        const receivingOwner = await createUser('OWNER');
        const currentPharmacy = await createPharmacy(
            'APPROVED',
            'OPEN',
        );
        const receivingPharmacy = await createPharmacy(
            'APPROVED',
            'OPEN',
        );

        await prisma.pharmacyMember.createMany({
            data: [
                {
                    pharmacyId: currentPharmacy.id,
                    userId: currentOwner.id,
                    role: 'OWNER',
                    status: 'ACTIVE',
                },
                {
                    pharmacyId: receivingPharmacy.id,
                    userId: receivingOwner.id,
                    role: 'OWNER',
                    status: 'ACTIVE',
                },
            ],
        });

        const createResponse = await request(
            app.getHttpServer(),
        )
            .post('/api/v1/orders')
            .set('Idempotency-Key', randomUUID())
            .set(
                'Authorization',
                `Bearer ${customer.token}`,
            )
            .send({
                pharmacyId: currentPharmacy.id,
                deliveryAddress: 'Transfer Test Address',
                deliveryLatitude: '35.5200000',
                deliveryLongitude: '35.7800000',
                items: [
                    {
                        medicineName: 'Synthetic product A',
                        quantity: 1,
                    },
                ],
            })
            .expect(201);

        const orderId =
            createResponse.body.id as string;
        const originalAssignmentId =
            createResponse.body.assignments[0].id as string;
        createdOrderIds.add(orderId);

        const currentOwnerToken =
            await createInternalToken(
                currentOwner.id,
            );
        const receivingOwnerToken =
            await createInternalToken(
                receivingOwner.id,
            );

        await request(app.getHttpServer())
            .post(
                `/api/v1/pharmacy/assignments/${originalAssignmentId}/accept`,
            )
            .set(
                'Authorization',
                `Bearer ${currentOwnerToken}`,
            )
            .expect(200);

        const transferResponse =
            await request(app.getHttpServer())
                .post(
                    `/api/v1/orders/${orderId}/transfer`,
                )
                .set(
                    'Authorization',
                    `Bearer ${currentOwnerToken}`,
                )
                .send({})
                .expect(201);

        const offeredAssignmentId =
            transferResponse.body.id as string;

        expect(
            transferResponse.body.status,
        ).toBe('OFFERED');

        const beforeAcceptance =
            await prisma.pharmacyAssignment.findMany({
                where: { orderId },
                select: {
                    id: true,
                    pharmacyId: true,
                    status: true,
                },
                orderBy: {
                    createdAt: 'asc',
                },
            });

        expect(beforeAcceptance).toEqual([
            expect.objectContaining({
                id: originalAssignmentId,
                pharmacyId: currentPharmacy.id,
                status: 'ACTIVE',
            }),
            expect.objectContaining({
                id: offeredAssignmentId,
                pharmacyId: receivingPharmacy.id,
                status: 'OFFERED',
            }),
        ]);

        await request(app.getHttpServer())
            .post(
                `/api/v1/pharmacy/assignments/${offeredAssignmentId}/accept`,
            )
            .set(
                'Authorization',
                `Bearer ${receivingOwnerToken}`,
            )
            .expect(200);

        const assignments =
            await prisma.pharmacyAssignment.findMany({
                where: { orderId },
                select: {
                    id: true,
                    pharmacyId: true,
                    status: true,
                },
                orderBy: {
                    createdAt: 'asc',
                },
            });

        expect(assignments).toEqual([
            expect.objectContaining({
                id: originalAssignmentId,
                pharmacyId: currentPharmacy.id,
                status: 'TRANSFERRED',
            }),
            expect.objectContaining({
                id: offeredAssignmentId,
                pharmacyId: receivingPharmacy.id,
                status: 'ACTIVE',
            }),
        ]);

        const order =
            await prisma.order.findUnique({
                where: { id: orderId },
                select: {
                    status: true,
                    pharmacyId: true,
                },
            });

        expect(order?.status).toBe(
            'PHARMACY_REVIEWING',
        );
        expect(order?.pharmacyId).toBe(
            currentPharmacy.id,
        );
    });


    it('selects the nearest eligible pharmacy within 10 km and sets a 15 minute offer expiry', async () => {
        const customer = await authenticateCustomer();
        const currentOwner = await createUser('OWNER');
        const nearOwner = await createUser('OWNER');
        const farOwner = await createUser('OWNER');
        const currentPharmacy = await createPharmacy('APPROVED', 'OPEN');
        const nearPharmacy = await createPharmacy('APPROVED', 'OPEN');
        const farPharmacy = await createPharmacy('APPROVED', 'OPEN');

        await prisma.pharmacy.update({
            where: { id: nearPharmacy.id },
            data: { latitude: 35.521, longitude: 35.781 },
        });
        await prisma.pharmacy.update({
            where: { id: farPharmacy.id },
            data: { latitude: 35.70, longitude: 35.90 },
        });

        await prisma.pharmacyMember.createMany({
            data: [
                { pharmacyId: currentPharmacy.id, userId: currentOwner.id, role: 'OWNER', status: 'ACTIVE' },
                { pharmacyId: nearPharmacy.id, userId: nearOwner.id, role: 'OWNER', status: 'ACTIVE' },
                { pharmacyId: farPharmacy.id, userId: farOwner.id, role: 'OWNER', status: 'ACTIVE' },
            ],
        });

        const createResponse = await request(app.getHttpServer())
            .post('/api/v1/orders')
            .set('Idempotency-Key', randomUUID())
            .set('Authorization', `Bearer ${customer.token}`)
            .send({
                pharmacyId: currentPharmacy.id,
                deliveryAddress: 'Transfer Radius Test',
                deliveryLatitude: '35.5200000',
                deliveryLongitude: '35.7800000',
                items: [{ medicineName: 'Synthetic product A', quantity: 1 }],
            })
            .expect(201);

        const orderId = createResponse.body.id as string;
        const initialAssignmentId = createResponse.body.assignments[0].id as string;
        createdOrderIds.add(orderId);

        const currentToken = await createInternalToken(currentOwner.id);
        await request(app.getHttpServer())
            .post(`/api/v1/pharmacy/assignments/${initialAssignmentId}/accept`)
            .set('Authorization', `Bearer ${currentToken}`)
            .expect(200);

        const response = await request(app.getHttpServer())
            .post(`/api/v1/orders/${orderId}/transfer`)
            .set('Authorization', `Bearer ${currentToken}`)
            .send({})
            .expect(201);

        expect(response.body.pharmacyId).toBe(nearPharmacy.id);
        expect(response.body.status).toBe('OFFERED');

        const offer = await prisma.pharmacyAssignment.findUnique({
            where: { id: response.body.id as string },
            select: { offeredAt: true, expiredAt: true, pharmacyId: true },
        });

        expect(offer?.pharmacyId).toBe(nearPharmacy.id);
        expect(offer?.expiredAt).not.toBeNull();
        expect(offer!.expiredAt!.getTime() - offer!.offeredAt.getTime())
            .toBe(15 * 60 * 1000);
    });

    it('transitions to NO_PHARMACY_AVAILABLE when no eligible transfer candidate remains', async () => {
        const customer = await authenticateCustomer();
        const currentOwner = await createUser('OWNER');
        const currentPharmacy = await createPharmacy('APPROVED', 'OPEN');
        const distantPharmacy = await createPharmacy('APPROVED', 'OPEN');

        await prisma.pharmacy.update({
            where: { id: distantPharmacy.id },
            data: { latitude: 36.5, longitude: 37.5 },
        });

        await prisma.pharmacyMember.create({
            data: {
                pharmacyId: currentPharmacy.id,
                userId: currentOwner.id,
                role: 'OWNER',
                status: 'ACTIVE',
            },
        });

        const createResponse = await request(app.getHttpServer())
            .post('/api/v1/orders')
            .set('Idempotency-Key', randomUUID())
            .set('Authorization', `Bearer ${customer.token}`)
            .send({
                pharmacyId: currentPharmacy.id,
                deliveryAddress: 'No Candidate Test',
                deliveryLatitude: '35.5200000',
                deliveryLongitude: '35.7800000',
                items: [{ medicineName: 'Synthetic product A', quantity: 1 }],
            })
            .expect(201);

        const orderId = createResponse.body.id as string;
        const assignmentId = createResponse.body.assignments[0].id as string;
        createdOrderIds.add(orderId);

        const token = await createInternalToken(currentOwner.id);
        await request(app.getHttpServer())
            .post(`/api/v1/pharmacy/assignments/${assignmentId}/accept`)
            .set('Authorization', `Bearer ${token}`)
            .expect(200);

        const response = await request(app.getHttpServer())
            .post(`/api/v1/orders/${orderId}/transfer`)
            .set('Authorization', `Bearer ${token}`)
            .set('x-request-id', 'transfer-no-candidate-test')
            .send({})
            .expect(201);

        expect(response.body.status).toBe('NO_PHARMACY_AVAILABLE');
        expect(await prisma.pharmacyAssignment.count({where:{orderId,status:'ACTIVE'}})).toBe(0);
        expect((await prisma.pharmacyAssignment.findUniqueOrThrow({where:{id:assignmentId}})).status).toBe('CANCELLED');

        const history = await prisma.orderStateHistory.findMany({
            where: { orderId },
            orderBy: { timestamp: 'asc' },
            select: { previousState: true, newState: true, actorId: true },
        });

        expect(history).toEqual(expect.arrayContaining([
            expect.objectContaining({
                previousState: 'PHARMACY_REVIEWING',
                newState: 'NO_PHARMACY_AVAILABLE',
                actorId: currentOwner.id,
            }),
        ]));
    });

    it('advances to the next candidate after a transfer offer expires', async () => {
        const customer = await authenticateCustomer();
        const currentOwner = await createUser('OWNER');
        const firstOwner = await createUser('OWNER');
        const secondOwner = await createUser('OWNER');
        const currentPharmacy = await createPharmacy('APPROVED', 'OPEN');
        const firstPharmacy = await createPharmacy('APPROVED', 'OPEN');
        const secondPharmacy = await createPharmacy('APPROVED', 'OPEN');

        await prisma.pharmacy.update({
            where: { id: firstPharmacy.id },
            data: { latitude: 35.521, longitude: 35.781 },
        });
        await prisma.pharmacy.update({
            where: { id: secondPharmacy.id },
            data: { latitude: 35.522, longitude: 35.782 },
        });

        await prisma.pharmacyMember.createMany({
            data: [
                { pharmacyId: currentPharmacy.id, userId: currentOwner.id, role: 'OWNER', status: 'ACTIVE' },
                { pharmacyId: firstPharmacy.id, userId: firstOwner.id, role: 'OWNER', status: 'ACTIVE' },
                { pharmacyId: secondPharmacy.id, userId: secondOwner.id, role: 'OWNER', status: 'ACTIVE' },
            ],
        });

        const createResponse = await request(app.getHttpServer())
            .post('/api/v1/orders')
            .set('Idempotency-Key', randomUUID())
            .set('Authorization', `Bearer ${customer.token}`)
            .send({
                pharmacyId: currentPharmacy.id,
                deliveryAddress: 'Expiration Test',
                deliveryLatitude: '35.5200000',
                deliveryLongitude: '35.7800000',
                items: [{ medicineName: 'Synthetic product A', quantity: 1 }],
            })
            .expect(201);

        const orderId = createResponse.body.id as string;
        const initialAssignmentId = createResponse.body.assignments[0].id as string;
        createdOrderIds.add(orderId);

        const currentToken = await createInternalToken(currentOwner.id);
        await request(app.getHttpServer())
            .post(`/api/v1/pharmacy/assignments/${initialAssignmentId}/accept`)
            .set('Authorization', `Bearer ${currentToken}`)
            .expect(200);

        const firstOffer = await request(app.getHttpServer())
            .post(`/api/v1/orders/${orderId}/transfer`)
            .set('Authorization', `Bearer ${currentToken}`)
            .send({})
            .expect(201);

        await prisma.pharmacyAssignment.update({
            where: { id: firstOffer.body.id as string },
            data: { expiredAt: new Date(Date.now() - 1000) },
        });

        await request(app.getHttpServer())
            .post(`/api/v1/pharmacy/assignments/${firstOffer.body.id}/accept`)
            .set('Authorization', `Bearer ${await createInternalToken(firstOwner.id)}`)
            .expect(409);

        const nextOffer = await prisma.pharmacyAssignment.findFirst({
            where: { orderId, status: 'OFFERED' },
            select: { id: true, pharmacyId: true, status: true, expiredAt: true },
        });

        expect(nextOffer).toMatchObject({
            pharmacyId: secondPharmacy.id,
            status: 'OFFERED',
        });
        expect(nextOffer?.expiredAt).not.toBeNull();
        await prisma.pharmacyAssignment.update({where:{id:nextOffer!.id}, data:{expiredAt:new Date(Date.now()-1000)}});
        await request(app.getHttpServer()).post(`/api/v1/pharmacy/assignments/${nextOffer!.id}/reject`)
            .set('Authorization', `Bearer ${await createInternalToken(secondOwner.id)}`).expect(409);
        const expired = await prisma.pharmacyAssignment.findUniqueOrThrow({where:{id:nextOffer!.id}});
        expect(expired.status).toBe('EXPIRED');
        expect(expired.rejectedAt).toBeNull();
        expect((await prisma.order.findUniqueOrThrow({where:{id:orderId}})).status).toBe('NO_PHARMACY_AVAILABLE');
        const another = await request(app.getHttpServer()).post('/api/v1/orders')
            .set('Idempotency-Key',randomUUID()).set('Authorization',`Bearer ${customer.token}`)
            .send({ pharmacyId:currentPharmacy.id,deliveryAddress:'Worker fixture', deliveryLatitude:'35.5200000',
                deliveryLongitude:'35.7800000',items:[{medicineName:'Synthetic medicine',quantity:1}]}).expect(201);
        createdOrderIds.add(another.body.id);
        await request(app.getHttpServer()).post(`/api/v1/pharmacy/assignments/${another.body.assignments[0].id}/accept`)
            .set('Authorization',`Bearer ${currentToken}`).expect(200);
        const first = await request(app.getHttpServer()).post(`/api/v1/orders/${another.body.id}/transfer`)
            .set('Authorization',`Bearer ${currentToken}`).send({}).expect(201);
        await prisma.pharmacyAssignment.update({where:{id:first.body.id},data:{expiredAt:new Date(Date.now()-1000)}});
        const service = app.get(OrdersService);
        await Promise.all([service.reconcileExpiredTransfers(),service.reconcileExpiredTransfers()]);
        expect((await prisma.pharmacyAssignment.findUniqueOrThrow({where:{id:first.body.id}})).status).toBe('EXPIRED');
        const offers = await prisma.pharmacyAssignment.findMany({where:{orderId:another.body.id,status:'OFFERED'}});
        expect(offers).toHaveLength(1);
        expect(offers[0].pharmacyId).toBe(secondPharmacy.id);
    });

    it('allows only one pharmacy to win concurrent transfer acceptance', async () => {
        const customer = await authenticateCustomer();
        const currentOwner = await createUser('OWNER');
        const ownerB = await createUser('OWNER');
        const ownerC = await createUser('OWNER');
        const currentPharmacy = await createPharmacy('APPROVED', 'OPEN');
        const pharmacyB = await createPharmacy('APPROVED', 'OPEN');
        const pharmacyC = await createPharmacy('APPROVED', 'OPEN');

        await prisma.pharmacyMember.createMany({
            data: [
                { pharmacyId: currentPharmacy.id, userId: currentOwner.id, role: 'OWNER', status: 'ACTIVE' },
                { pharmacyId: pharmacyB.id, userId: ownerB.id, role: 'OWNER', status: 'ACTIVE' },
                { pharmacyId: pharmacyC.id, userId: ownerC.id, role: 'OWNER', status: 'ACTIVE' },
            ],
        });

        const createResponse = await request(app.getHttpServer())
            .post('/api/v1/orders')
            .set('Idempotency-Key', randomUUID())
            .set('Authorization', `Bearer ${customer.token}`)
            .send({
                pharmacyId: currentPharmacy.id,
                deliveryAddress: 'Concurrency Test',
                deliveryLatitude: '35.5200000',
                deliveryLongitude: '35.7800000',
                items: [{ medicineName: 'Synthetic product A', quantity: 1 }],
            })
            .expect(201);

        const orderId = createResponse.body.id as string;
        const initialAssignmentId = createResponse.body.assignments[0].id as string;
        createdOrderIds.add(orderId);

        const currentToken = await createInternalToken(currentOwner.id);
        await request(app.getHttpServer())
            .post(`/api/v1/pharmacy/assignments/${initialAssignmentId}/accept`)
            .set('Authorization', `Bearer ${currentToken}`)
            .expect(200);

        const offerB = await prisma.pharmacyAssignment.create({
            data: {
                orderId,
                pharmacyId: pharmacyB.id,
                status: 'OFFERED',
                expiredAt: new Date(Date.now() + 15 * 60 * 1000),
            },
        });
        const offerC = await prisma.pharmacyAssignment.create({
            data: {
                orderId,
                pharmacyId: pharmacyC.id,
                status: 'OFFERED',
                expiredAt: new Date(Date.now() + 15 * 60 * 1000),
            },
        });

        const [acceptB, acceptC] = await Promise.allSettled([
            request(app.getHttpServer())
                .post(`/api/v1/pharmacy/assignments/${offerB.id}/accept`)
                .set('Authorization', `Bearer ${await createInternalToken(ownerB.id)}`),
            request(app.getHttpServer())
                .post(`/api/v1/pharmacy/assignments/${offerC.id}/accept`)
                .set('Authorization', `Bearer ${await createInternalToken(ownerC.id)}`),
        ]);

        const successes = [acceptB, acceptC].filter(
            (result) => result.status === 'fulfilled' && result.value.status === 200,
        );
        expect(successes).toHaveLength(1);

        const active = await prisma.pharmacyAssignment.findMany({
            where: { orderId, status: 'ACTIVE' },
            select: { pharmacyId: true },
        });
        expect(active).toHaveLength(1);
    });

    it('rejects transfer operations when the active membership role does not match the authenticated user role', async () => {
        const customer = await authenticateCustomer();
        const owner = await createUser('OWNER');
        const pharmacy = await createPharmacy('APPROVED', 'OPEN');

        await prisma.pharmacyMember.create({
            data: {
                pharmacyId: pharmacy.id,
                userId: owner.id,
                role: 'PHARMACIST',
                status: 'ACTIVE',
            },
        });

        const createResponse = await request(app.getHttpServer())
            .post('/api/v1/orders')
            .set('Idempotency-Key', randomUUID())
            .set('Authorization', `Bearer ${customer.token}`)
            .send({
                pharmacyId: pharmacy.id,
                deliveryAddress: 'Membership Role Test',
                deliveryLatitude: '35.5200000',
                deliveryLongitude: '35.7800000',
                items: [{ medicineName: 'Synthetic product A', quantity: 1 }],
            })
            .expect(201);

        const orderId = createResponse.body.id as string;
        const assignmentId = createResponse.body.assignments[0].id as string;
        createdOrderIds.add(orderId);

        const ownerToken = await createInternalToken(owner.id);
        await request(app.getHttpServer())
            .post(`/api/v1/pharmacy/assignments/${assignmentId}/accept`)
            .set('Authorization', `Bearer ${ownerToken}`)
            .expect(400);
    });

    it('rejects assignment acceptance from an inactive pharmacy owner membership', async () => {
        const customer = await authenticateCustomer();
        const owner = await createUser('OWNER');
        const pharmacy = await createPharmacy('APPROVED', 'OPEN');

        await prisma.pharmacyMember.create({
            data: {
                pharmacyId: pharmacy.id,
                userId: owner.id,
                role: 'OWNER',
                status: 'INACTIVE',
            },
        });

        const createResponse = await request(
            app.getHttpServer(),
        )
            .post('/api/v1/orders')
            .set('Idempotency-Key', randomUUID())
            .set('Authorization', `Bearer ${customer.token}`)
            .send({
                pharmacyId: pharmacy.id,
                deliveryAddress: 'Inactive Owner Address',
                deliveryLatitude: '35.5200000',
                deliveryLongitude: '35.7800000',
                items: [
                    {
                        medicineName: 'Synthetic product A',
                        quantity: 1,
                    },
                ],
            })
            .expect(201);

        const orderId = createResponse.body.id as string;
        const assignmentId =
            createResponse.body.assignments[0].id as string;
        createdOrderIds.add(orderId);
        const ownerToken = await createInternalToken(owner.id);

        await request(app.getHttpServer())
            .post(
                `/api/v1/pharmacy/assignments/${assignmentId}/accept`,
            )
            .set('Authorization', `Bearer ${ownerToken}`)
            .expect(400);

        const assignment = await prisma.pharmacyAssignment.findUnique({
            where: { id: assignmentId },
            select: { status: true },
        });
        const order = await prisma.order.findUnique({
            where: { id: orderId },
            select: { status: true },
        });

        expect(assignment?.status).toBe('OFFERED');
        expect(order?.status).toBe('PENDING');
    });

    // ============================================================
    // AUTHORIZATION
    // ============================================================

    it('rejects unauthenticated order creation', async () => {
        const pharmacy =
            await createPharmacy(
                'APPROVED',
                'OPEN',
            );

        await request(app.getHttpServer())
            .post('/api/v1/orders')
            .set('Idempotency-Key', randomUUID())
            .send({
                pharmacyId: pharmacy.id,
                deliveryAddress:
                    'Test Address',
                deliveryLatitude:
                    '35.5200000',
                deliveryLongitude:
                    '35.7800000',
                items: [
                    {
                        medicineName:
                            'Synthetic product A',
                        quantity: 1,
                    },
                ],
            })
            .expect(401);
    });

    it('rejects internal sessions from customer order creation', async () => {
        const owner =
            await createUser('OWNER');

        const pharmacy =
            await createPharmacy(
                'APPROVED',
                'OPEN',
            );

        const token =
            await createInternalToken(
                owner.id,
            );

        await request(app.getHttpServer())
            .post('/api/v1/orders')
            .set('Idempotency-Key', randomUUID())
            .set(
                'Authorization',
                `Bearer ${token}`,
            )
            .send({
                pharmacyId: pharmacy.id,
                deliveryAddress:
                    'Test Address',
                deliveryLatitude:
                    '35.5200000',
                deliveryLongitude:
                    '35.7800000',
                items: [
                    {
                        medicineName:
                            'Synthetic product A',
                        quantity: 1,
                    },
                ],
            })
            .expect(401);
    });

    // ============================================================
    // PHARMACY BUSINESS RULES
    // ============================================================

    it('rejects orders for a closed pharmacy', async () => {
        const {
            token,
        } = await authenticateCustomer();

        const pharmacy =
            await createPharmacy(
                'APPROVED',
                'CLOSED',
            );

        const response = await request(
            app.getHttpServer(),
        )
            .post('/api/v1/orders')
            .set('Idempotency-Key', randomUUID())
            .set(
                'Authorization',
                `Bearer ${token}`,
            )
            .send({
                pharmacyId: pharmacy.id,
                deliveryAddress:
                    'Test Address',
                deliveryLatitude:
                    '35.5200000',
                deliveryLongitude:
                    '35.7800000',
                items: [
                    {
                        medicineName:
                            'Synthetic product A',
                        quantity: 1,
                    },
                ],
            })
            .expect(400);

        expect(
            response.body.message,
        ).toBe(
            'Pharmacy is currently closed',
        );
    });

    it('rejects orders for a pharmacy that is not approved', async () => {
        const {
            token,
        } = await authenticateCustomer();

        const pharmacy =
            await createPharmacy(
                'PENDING_APPROVAL',
                'CLOSED',
            );

        const response = await request(
            app.getHttpServer(),
        )
            .post('/api/v1/orders')
            .set('Idempotency-Key', randomUUID())
            .set(
                'Authorization',
                `Bearer ${token}`,
            )
            .send({
                pharmacyId: pharmacy.id,
                deliveryAddress:
                    'Test Address',
                deliveryLatitude:
                    '35.5200000',
                deliveryLongitude:
                    '35.7800000',
                items: [
                    {
                        medicineName:
                            'Synthetic product A',
                        quantity: 1,
                    },
                ],
            })
            .expect(400);

        expect(
            response.body.message,
        ).toBe(
            'Pharmacy is not approved',
        );
    });

    // ============================================================
    // VALIDATION
    // ============================================================

    it('rejects an order without medicine items', async () => {
        const {
            token,
        } = await authenticateCustomer();

        const pharmacy =
            await createPharmacy(
                'APPROVED',
                'OPEN',
            );

        const response = await request(
            app.getHttpServer(),
        )
            .post('/api/v1/orders')
            .set('Idempotency-Key', randomUUID())
            .set(
                'Authorization',
                `Bearer ${token}`,
            )
            .send({
                pharmacyId: pharmacy.id,
                deliveryAddress:
                    'Test Address',
                deliveryLatitude:
                    '35.5200000',
                deliveryLongitude:
                    '35.7800000',
                items: [],
            })
            .expect(400);

        expect(
            response.body.message,
        ).toBe(
            'Order must contain at least one medicine',
        );
    });
});