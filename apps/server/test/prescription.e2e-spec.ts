import { chmod, copyFile, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash, randomBytes } from 'node:crypto';

import { INestApplication } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import request from 'supertest';
import { App } from 'supertest/types.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AppModule } from '../src/app.module.js';
import { AuthSessionService } from '../src/identity/auth-session.service.js';
import { OTP_DELIVERY } from '../src/identity/otp-delivery.port.js';
import { TestOtpDeliveryService } from '../src/identity/test-otp-delivery.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { verifyFixtureFacility, verifyFixtureProfessional } from './fixtures/verified-professional.js';
import { PRIVATE_STORAGE, type PrivateStoragePort } from '../src/prescription/storage/private-storage.port.js';

describe('Prescription API (e2e)', () => {
    let app: INestApplication<App>;
    let prisma: PrismaService;
    let otpDelivery: TestOtpDeliveryService;
    let storagePath: string;
    let storageId: string;
    const extraStorageDirs: string[] = [];

    const createdUserIds = new Set<string>();
    const createdOrderIds = new Set<string>();
    const createdPharmacyIds = new Set<string>();

    let phoneSequence = 0;

    const nextPhone = () =>
        '+963992' +
        Date.now().toString().slice(-6) +
        (++phoneSequence);

    beforeEach(async () => {
        process.env.SHAFAQ_OTP_HASH_SECRET = randomBytes(32).toString('hex');
        storagePath = await mkdtemp(join(tmpdir(), 'shafaq-prescription-e2e-'));
        vi.stubEnv('SHAFAQ_STORAGE_SIGNING_SECRET', randomBytes(32).toString('hex'));
        vi.stubEnv('SHAFAQ_PRESCRIPTION_MAX_BYTES', String(1024 * 1024));
        vi.stubEnv('SHAFAQ_PRIVATE_STORAGE_PATH', storagePath);
        storageId = 'shafaq-test-' + randomBytes(16).toString('hex');
        vi.stubEnv('SHAFAQ_PRIVATE_STORAGE_ID', storageId);
        await writeFile(join(storagePath, '.shafaq-storage-id'), storageId, { mode: 0o600, flag: 'wx' });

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
        otpDelivery = app.get<TestOtpDeliveryService>(OTP_DELIVERY);
    });

    afterEach(async () => {
        try {
            if (createdOrderIds.size) {
                await prisma.order.deleteMany({
                    where: {
                        id: { in: [...createdOrderIds] },
                    },
                });
            }

            if (createdPharmacyIds.size) {
                await prisma.pharmacy.deleteMany({
                    where: {
                        id: { in: [...createdPharmacyIds] },
                    },
                });
            }

            if (createdUserIds.size) {
                await prisma.user.deleteMany({
                    where: {
                        id: { in: [...createdUserIds] },
                    },
                });
            }
        } finally {
            createdOrderIds.clear();
            createdPharmacyIds.clear();
            createdUserIds.clear();

            try {
                await app.close();
                // Only remove the unique directory created by this test fixture.
                await rm(storagePath, { recursive: true, force: true });
                for (const dir of extraStorageDirs.splice(0)) await rm(dir, { recursive: true, force: true });
            } finally {
                vi.unstubAllEnvs();
            }
        }
    });

    async function authenticateCustomer() {
        const phone = nextPhone();

        await request(app.getHttpServer())
            .post('/api/v1/auth/otp/request')
            .set('x-device-id', 'e2e-prescription-' + phone)
            .send({ phone })
            .expect(201);

        const code = otpDelivery.getCode(phone);

        const response = await request(app.getHttpServer())
            .post('/api/v1/auth/otp/verify')
            .send({ phone, code })
            .expect(201);

        const userId = response.body.data.user.id as string;
        createdUserIds.add(userId);

        return {
            userId,
            token: response.body.data.session.token as string,
        };
    }

    async function createUser(
        role: 'OWNER' | 'PHARMACIST' | 'CUSTOMER',
    ) {
        const user = await prisma.user.create({
            data: {
                phone: nextPhone(),
                role,
            },
        });

        createdUserIds.add(user.id);
        return user;
    }

    async function createInternalToken(userId: string) {
        return (
            await app
                .get(AuthSessionService)
                .createInternalSession(userId)
        ).token;
    }

    async function createPrescriptionFixture() {
        const customer = await authenticateCustomer();
        const owner = await createUser('OWNER');
        const pharmacist = await createUser('PHARMACIST');

        const pharmacy =
            await prisma.pharmacy.create({
                data: {
                    name: 'E2E Prescription Pharmacy',
                    phone: '+963991234567',
                    address: 'Prescription Test Address',
                    latitude: 35.5141,
                    longitude: 35.7767,
                    approvalStatus: 'APPROVED',
                    operationalStatus: 'OPEN',
                    members: {
                        create: [
                            { userId: owner.id, role: 'OWNER', status: 'ACTIVE' },
                            { userId: pharmacist.id, role: 'PHARMACIST', status: 'ACTIVE' },
                        ],
                    },
                },
            });

        createdPharmacyIds.add(pharmacy.id);
        await verifyFixtureFacility(prisma, pharmacy.id, owner.id);
        await verifyFixtureProfessional(prisma, pharmacy.id, pharmacist.id);

        const order =
            await prisma.order.create({
                data: {
                    customerId: customer.userId,
                    pharmacyId: pharmacy.id,
                    status: 'PHARMACY_REVIEWING',
                    deliveryAddress: 'Customer Address',
                    deliveryLatitude: 35.52,
                    deliveryLongitude: 35.78,
                    items: {
                        create: {
                            medicineName: 'Synthetic prescription fixture',
                            quantity: 1,
                            status: 'PENDING',
                        },
                    },
                    assignments: {
                        create: {
                            pharmacyId: pharmacy.id,
                            status: 'ACTIVE',
                            activatedAt: new Date(),
                        },
                    },
                },
            });

        createdOrderIds.add(order.id);

        return {
            customer,
            owner,
            pharmacist,
            pharmacy,
            order,
            pharmacistToken: await createInternalToken(pharmacist.id),
            ownerToken: await createInternalToken(owner.id),
        };
    }

    // A real synthetic 1x1 PNG; never use a real prescription in tests.
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4//8/AAX+Av4N70a4AAAAAElFTkSuQmCC', 'base64');

    it('blocks customer false prescription flag until assigned pharmacist verifies the exact product and current prescription version', async () => {
        const fixture = await createPrescriptionFixture();
        const orderId = fixture.order.id;
        await prisma.order.update({where:{id:orderId},data:{requiresPrescription:false,currencyUnit:'NEW_LIRA'}});
        const item=await prisma.orderItem.findFirstOrThrow({where:{orderId}});
        vi.stubEnv('SHAFAQ_PRICING_BASE_FEE','100');
        vi.stubEnv('SHAFAQ_PRICING_PER_KM','10');
        vi.stubEnv('SHAFAQ_PRICING_CURRENCY_UNIT','NEW_LIRA');
        const quote=()=>request(app.getHttpServer()).post(`/api/v1/orders/${orderId}/quote`)
            .set('Authorization','Bearer '+fixture.pharmacistToken)
            .send({currencyUnit:'NEW_LIRA',items:[{orderItemId:item.id,available:true,unitPrice:50}]});
        await quote().expect(409);
        const reviewItem=()=>request(app.getHttpServer()).post(`/api/v1/orders/${orderId}/items/${item.id}/safety-review`)
            .set('Authorization','Bearer '+fixture.pharmacistToken)
            .send({decision:'PRESCRIPTION_REQUIRED',expectedRevision:0, productName:'Synthetic test product',strength:'TEST',dosageForm:'TEST',packageDescription:'TEST',evidenceReference:'SYNTHETIC TEST ONLY'});
        await reviewItem().expect(200);
        expect((await prisma.order.findUniqueOrThrow({where:{id:orderId}})).requiresPrescription).toBe(true);
        await quote().expect(409);
        const owner=await request(app.getHttpServer()).post(`/api/v1/orders/${orderId}/items/${item.id}/safety-review`)
            .set('Authorization','Bearer '+fixture.ownerToken).send({decision:'NON_PRESCRIPTION',expectedRevision:1}).expect(403);
        expect(owner.status).toBe(403);
        const upload=await request(app.getHttpServer()).post(`/api/v1/orders/${orderId}/prescription`)
            .set('Authorization','Bearer '+fixture.customer.token)
            .attach('file',png,{filename:'synthetic.png',contentType:'image/png'}).expect(201);
        await quote().expect(409);
        const review=(version:number)=>request(app.getHttpServer()).post(`/api/v1/prescriptions/${upload.body.id}/review`)
            .set('Authorization','Bearer '+fixture.pharmacistToken).send({decision:'ACCEPT',version});
        await review(2).expect(409);
        await review(1).expect(201);
        const version=await prisma.prescriptionVersion.findFirstOrThrow({where:{prescriptionId:upload.body.id}});
        const assignment=await prisma.pharmacyAssignment.findFirstOrThrow({where:{orderId,status:'ACTIVE'}});
        expect(version.reviewedAssignmentId).toBe(assignment.id);
        // An accepted legacy or previous-pharmacy prescription is not proof for the present assignment.
        await prisma.prescriptionVersion.update({where:{id:version.id},data:{reviewedAssignmentId:null}});
        await quote().expect(409);
        await review(1).expect(201);
        await quote().expect(200);
        expect((await prisma.order.findUniqueOrThrow({where:{id:orderId}})).status).toBe('CUSTOMER_CONFIRMATION_PENDING');
    });

    it('uploads a private prescription and returns a signed temporary URL', async () => {
        const fixture = await createPrescriptionFixture();

        const upload = await request(app.getHttpServer())
            .post(
                '/api/v1/orders/' +
                    fixture.order.id +
                    '/prescription',
            )
            .set(
                'Authorization',
                'Bearer ' + fixture.customer.token,
            )
            .attach('file', png, {
                filename: 'prescription.png',
                contentType: 'image/png',
            })
            .expect(201);

        expect(upload.body.status).toBe('UPLOADED');
        expect(upload.body.latestVersion.version).toBe(1);
        expect(upload.body.latestVersion.mimeType).toBe(
            'image/png',
        );

        const prescription =
            await prisma.prescription.findUnique({
                where: {
                    orderId: fixture.order.id,
                },
                include: { versions: true },
            });

        expect(prescription).not.toBeNull();
        expect(prescription?.versions).toHaveLength(1);
        expect(prescription?.versions[0].storageKey).toMatch(/^[0-9a-f-]+\.png$/i);
        expect(prescription?.versions[0].storageKey).not.toContain('prescription.png');

        const getResponse =
            await request(app.getHttpServer())
                .get(
                    '/api/v1/orders/' +
                        fixture.order.id +
                        '/prescription',
                )
                .set(
                    'Authorization',
                    'Bearer ' + fixture.customer.token,
                )
                .expect(200);

        expect(getResponse.body.downloadUrl).toMatch(
            /\/api\/v1\/prescriptions\/file\?token=/,
        );

        const signedPath =
            new URL(getResponse.body.downloadUrl).pathname +
            new URL(getResponse.body.downloadUrl).search;

        const fileResponse = await request(
            app.getHttpServer(),
        )
            .get(signedPath)
            .set('Authorization', 'Bearer ' + fixture.customer.token)
            .expect(200);

        expect(fileResponse.headers['content-type']).toMatch(/^image\/png/);
        expect(fileResponse.headers['cache-control']).toBe('private, no-store');
        await request(app.getHttpServer()).get(signedPath).expect(401);
        await request(app.getHttpServer()).get(signedPath).set('Authorization', 'Bearer ' + fixture.pharmacistToken).expect(403);
        expect(fileResponse.body).toEqual(Buffer.from(png));

        // The responsible pharmacy may retrieve the private prescription.
        const pharmacyResponse = await request(app.getHttpServer())
            .get('/api/v1/orders/' + fixture.order.id + '/prescription')
            .set('Authorization', 'Bearer ' + fixture.pharmacistToken)
            .expect(200);
        await request(app.getHttpServer()).get('/api/v1/orders/' + fixture.order.id + '/prescription')
            .set('Authorization', 'Bearer ' + fixture.ownerToken).expect(403);
        expect(pharmacyResponse.body.downloadUrl).toMatch(/prescriptions\/file\?token=/);

        const url = new URL(getResponse.body.downloadUrl);
        const token = url.searchParams.get('token')!;
        const tampered = token.slice(0, -1) + (token.endsWith('A') ? 'B' : 'A');
        await request(app.getHttpServer()).get(url.pathname).query({ token: tampered }).set('Authorization', 'Bearer ' + fixture.customer.token).expect(400);
        const storage = app.get<PrivateStoragePort>(PRIVATE_STORAGE);
        const expired = storage.createSignedToken(prescription!.versions[0].storageKey, fixture.customer.userId, Date.now() - 1000);
        await request(app.getHttpServer()).get(url.pathname).query({ token: expired }).set('Authorization', 'Bearer ' + fixture.customer.token).expect(400);
    });

    it('allows only the responsible pharmacy member to review and supports reupload', async () => {
        const fixture = await createPrescriptionFixture();

        const upload = await request(app.getHttpServer())
            .post(
                '/api/v1/orders/' +
                    fixture.order.id +
                    '/prescription',
            )
            .set(
                'Authorization',
                'Bearer ' + fixture.customer.token,
            )
            .attach('file', png, {
                filename: 'first.png',
                contentType: 'image/png',
            })
            .expect(201);

        const prescriptionId =
            upload.body.id as string;

        const review =
            await request(app.getHttpServer())
                .post(
                    '/api/v1/prescriptions/' +
                        prescriptionId +
                        '/review',
                )
                .set(
                    'Authorization',
                    'Bearer ' + fixture.pharmacistToken,
                )
                .send({
                    decision: 'REUPLOAD',
                    version: 1,
                    rejectionReason: 'Image is not clear',
                })
                .expect(201);

        expect(review.body.status).toBe(
            'REUPLOAD_REQUIRED',
        );

        await request(app.getHttpServer())
            .post(
                '/api/v1/prescriptions/' +
                    prescriptionId +
                    '/reupload',
            )
            .set(
                'Authorization',
                'Bearer ' + fixture.customer.token,
            )
            .attach('file', png, {
                filename: 'second.png',
                contentType: 'image/png',
            })
            .expect(201);

        const saved =
            await prisma.prescription.findUnique({
                where: { id: prescriptionId },
                include: {
                    versions: {
                        orderBy: { version: 'asc' },
                    },
                },
            });

        expect(saved?.status).toBe('UPLOADED');
        expect(saved?.versions).toHaveLength(2);
        expect(saved?.versions[1].version).toBe(2);
        expect(saved?.versions[1].status).toBe('UPLOADED');

        const accepted =
            await request(app.getHttpServer())
                .post(
                    '/api/v1/prescriptions/' +
                        prescriptionId +
                        '/review',
                )
                .set(
                    'Authorization',
                    'Bearer ' + fixture.pharmacistToken,
                )
                .send({ decision: 'ACCEPT', version: 2 })
                .expect(201);

        expect(accepted.body.status).toBe('ACCEPTED');
    });

    it('rejects prescription review from a non-member and rejects invalid file types', async () => {
        const fixture = await createPrescriptionFixture();
        const outsider = await createUser('OWNER');
        const outsiderToken =
            await createInternalToken(outsider.id);

        const upload = await request(app.getHttpServer())
            .post(
                '/api/v1/orders/' +
                    fixture.order.id +
                    '/prescription',
            )
            .set(
                'Authorization',
                'Bearer ' + fixture.customer.token,
            )
            .attach(
                'file',
                Buffer.from('not an image'),
                {
                    filename: 'note.txt',
                    contentType: 'text/plain',
                },
            )
            .expect(400);

        expect(upload.body.message).toBe(
            'Prescription file is required',
        );

        const validUpload =
            await request(app.getHttpServer())
                .post(
                    '/api/v1/orders/' +
                        fixture.order.id +
                        '/prescription',
                )
                .set(
                    'Authorization',
                    'Bearer ' + fixture.customer.token,
                )
                .attach('file', png, {
                    filename: 'valid.png',
                    contentType: 'image/png',
                })
                .expect(201);

        await request(app.getHttpServer())
            .post(
                '/api/v1/prescriptions/' +
                    validUpload.body.id +
                    '/review',
            )
            .set(
                'Authorization',
                'Bearer ' + outsiderToken,
            )
            .send({ decision: 'ACCEPT', version: 1 })
            .expect(403);
    });

    it('preserves the latest private version after restart and revokes older links after reupload', async () => {
        const f = await createPrescriptionFixture();
        const authorization = 'Bearer ' + f.customer.token, staff = 'Bearer ' + f.pharmacistToken;
        const upload = await request(app.getHttpServer()).post(`/api/v1/orders/${f.order.id}/prescription`)
            .set('Authorization', authorization).attach('file', png, { filename: 'initial.png', contentType: 'image/png' }).expect(201);
        const path = `/api/v1/orders/${f.order.id}/prescription`;
        const before = await request(app.getHttpServer()).get(path).set('Authorization', authorization).expect(200);
        const old = new URL(before.body.downloadUrl);
        const review = `/api/v1/prescriptions/${upload.body.id}/review`;
        await request(app.getHttpServer()).post(review).set('Authorization', staff)
            .send({ decision: 'REUPLOAD', version: 1, rejectionReason: 'Unclear synthetic image' }).expect(201);
        const reupload = `/api/v1/prescriptions/${upload.body.id}/reupload`;
        const attempts = await Promise.all([1, 2].map(() => request(app.getHttpServer()).post(reupload).set('Authorization', authorization)
            .attach('file', png, { filename: 'replacement.png', contentType: 'image/png' })));
        expect(attempts.map(r => r.status).sort((a, b) => a - b)).toEqual([201, 409]);
        await request(app.getHttpServer()).get(old.pathname + old.search).set('Authorization', authorization).expect(404);
        await request(app.getHttpServer()).post(review).set('Authorization', staff)
            .send({ decision: 'ACCEPT', version: 1 }).expect(409);
        await app.close();
        const restarted = await Test.createTestingModule({ imports: [AppModule] })
            .overrideProvider(OTP_DELIVERY).useClass(TestOtpDeliveryService).compile();
        app = restarted.createNestApplication();
        await app.init();
        prisma = app.get(PrismaService);
        const fresh = await request(app.getHttpServer()).get(path).set('Authorization', authorization).expect(200);
        expect(fresh.body.latestVersion.version).toBe(2);
        const current = new URL(fresh.body.downloadUrl);
        const downloaded = await request(app.getHttpServer()).get(current.pathname + current.search)
            .set('Authorization', authorization).expect(200);
        expect(downloaded.body).toEqual(png);
        const staffLink = await request(app.getHttpServer()).get(path).set('Authorization', staff).expect(200);
        const staffUrl = new URL(staffLink.body.downloadUrl);
        await prisma.pharmacyMember.updateMany({ where: { userId: f.pharmacist.id, pharmacyId: f.pharmacy.id }, data: { status: 'INACTIVE' } });
        const denied = await request(app.getHttpServer()).get(staffUrl.pathname + staffUrl.search).set('Authorization', staff);
        expect([401, 403]).toContain(denied.status);
    });

    it('serializes competing initial uploads and review decisions; only one becomes authoritative', async () => {
        const f = await createPrescriptionFixture();
        const authorization = 'Bearer ' + f.customer.token;
        const path = `/api/v1/orders/${f.order.id}/prescription`;
        const uploads = await Promise.all([1, 2].map(() => request(app.getHttpServer()).post(path).set('Authorization', authorization)
            .attach('file', png, { filename: 'synthetic.png', contentType: 'image/png' })));
        expect(uploads.map(r => r.status).sort((a, b) => a - b)).toEqual([201, 201]);
        expect(uploads[0].body.id).toBe(uploads[1].body.id);
        const prescriptionId = uploads[0].body.id;
        await request(app.getHttpServer()).post(path).set('Authorization', authorization).attach('file', Buffer.concat([png, Buffer.from([0])]), { filename: 'different.png', contentType: 'image/png' }).expect(409);
        const review = `/api/v1/prescriptions/${prescriptionId}/review`;
        const decisions = await Promise.all(['ACCEPT', 'REUPLOAD'].map(decision => request(app.getHttpServer()).post(review)
            .set('Authorization', 'Bearer ' + f.pharmacistToken).send({ decision, version: 1, rejectionReason: 'Synthetic reason' })));
        expect(decisions.map(r => r.status).sort((a, b) => a - b)).toEqual([201, 409]);
        const saved = await prisma.prescription.findUnique({ where: { id: prescriptionId }, include: { versions: true } });
        expect(saved?.status).toBe(saved?.versions[0].status);
        expect(saved?.versions).toHaveLength(1);
    });

    it('fails closed for missing/wrong storage volume and preserves all synthetic prescription versions in backup restore', async () => {
        const f = await createPrescriptionFixture();
        const authorization = 'Bearer ' + f.customer.token, staff = 'Bearer ' + f.pharmacistToken;
        const path = `/api/v1/orders/${f.order.id}/prescription`;
        const attach = () => request(app.getHttpServer()).post(path).set('Authorization', authorization)
            .attach('file', png, { filename: 'synthetic.png', contentType: 'image/png' });
        const wrong = await mkdtemp(join(tmpdir(), 'shafaq-prescription-wrong-volume-'));
        extraStorageDirs.push(wrong);
        vi.stubEnv('SHAFAQ_PRIVATE_STORAGE_PATH', wrong);
        await attach().expect(500);
        expect(await prisma.prescription.count({ where: { orderId: f.order.id } })).toBe(0);
        expect(await readdir(wrong)).toEqual([]); // missing mount is never silently initialized
        await writeFile(join(wrong, '.shafaq-storage-id'), 'shafaq-test-invalid-marker', { mode: 0o600, flag: 'wx' });
        await attach().expect(500);
        expect(await prisma.prescription.count({ where: { orderId: f.order.id } })).toBe(0);
        vi.stubEnv('SHAFAQ_PRIVATE_STORAGE_PATH', storagePath);
        const first = await attach().expect(201);
        await request(app.getHttpServer()).post(`/api/v1/prescriptions/${first.body.id}/review`)
            .set('Authorization', staff).send({ decision: 'REUPLOAD', version: 1, rejectionReason: 'Synthetic fixture' }).expect(201);
        // A second actual PNG, different pixel data from the first fixture.
        const replacement = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC', 'base64');
        await request(app.getHttpServer()).post(`/api/v1/prescriptions/${first.body.id}/reupload`)
            .set('Authorization', authorization).attach('file', replacement, { filename: 'replacement.png', contentType: 'image/png' }).expect(201);
        const rows = await prisma.prescriptionVersion.findMany({ where: { prescriptionId: first.body.id }, orderBy: { version: 'asc' } });
        expect(rows).toHaveLength(2);
        expect(rows[0].contentSha256).toBe(createHash('sha256').update(png).digest('hex'));
        expect(rows[1].contentSha256).toBe(createHash('sha256').update(replacement).digest('hex'));
        const backup = await mkdtemp(join(tmpdir(), 'shafaq-synthetic-prescription-backup-'));
        const restored = await mkdtemp(join(tmpdir(), 'shafaq-synthetic-prescription-restore-'));
        extraStorageDirs.push(backup, restored);
        // Quiesce application writes. Snapshot only explicitly tracked synthetic
        // versions (including the superseded one), never arbitrary storage paths.
        await app.close();
        for (const version of rows) {
            await copyFile(join(storagePath, version.storageKey), join(backup, version.storageKey));
            await chmod(join(backup, version.storageKey), 0o600);
            expect(createHash('sha256').update(await readFile(join(backup, version.storageKey))).digest('hex')).toBe(version.contentSha256);
            await copyFile(join(backup, version.storageKey), join(restored, version.storageKey));
            await chmod(join(restored, version.storageKey), 0o600);
            expect((await stat(join(restored, version.storageKey))).size).toBe(version.sizeBytes);
        }
        await writeFile(join(restored, '.shafaq-storage-id'), storageId, { mode: 0o600, flag: 'wx' });
        vi.stubEnv('SHAFAQ_PRIVATE_STORAGE_PATH', restored);
        const restarted = await Test.createTestingModule({ imports: [AppModule] }).overrideProvider(OTP_DELIVERY).useClass(TestOtpDeliveryService).compile();
        app = restarted.createNestApplication();
        await app.init();
        prisma = app.get(PrismaService);
        const stored = app.get<PrivateStoragePort>(PRIVATE_STORAGE);
        expect(await stored.read(rows[0].storageKey)).toEqual(png);
        expect(await stored.read(rows[1].storageKey)).toEqual(replacement);
        const current = new URL((await request(app.getHttpServer()).get(path).set('Authorization', authorization).expect(200)).body.downloadUrl);
        expect((await request(app.getHttpServer()).get(current.pathname + current.search).set('Authorization', authorization).expect(200)).body).toEqual(replacement);
        // Corruption of equal length must not become an authorized prescription.
        const altered = Buffer.from(replacement); altered[altered.length - 1] ^= 1;
        await writeFile(join(restored, rows[1].storageKey), altered);
        await request(app.getHttpServer()).get(current.pathname + current.search).set('Authorization', authorization).expect(404);
        expect(await readFile(join(storagePath, rows[1].storageKey))).toEqual(replacement);
        expect(await prisma.prescriptionVersion.count({ where: { prescriptionId: first.body.id } })).toBe(2);
    });

    it('does not allow another customer to read the prescription', async () => {
        const fixture = await createPrescriptionFixture();
        const otherCustomer =
            await authenticateCustomer();

        await request(app.getHttpServer())
            .post(
                '/api/v1/orders/' +
                    fixture.order.id +
                    '/prescription',
            )
            .set(
                'Authorization',
                'Bearer ' + fixture.customer.token,
            )
            .attach('file', png, {
                filename: 'private.png',
                contentType: 'image/png',
            })
            .expect(201);

        await request(app.getHttpServer())
            .get(
                '/api/v1/orders/' +
                    fixture.order.id +
                    '/prescription',
            )
            .set(
                'Authorization',
                'Bearer ' +
                    otherCustomer.token,
            )
            .expect(400);
    });
});
