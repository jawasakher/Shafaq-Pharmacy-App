import {
    BadRequestException,
    ConflictException,
    Injectable,
    Logger,
    OnApplicationBootstrap,
    OnModuleDestroy,
    NotFoundException,
    ServiceUnavailableException,
} from '@nestjs/common';
import { OrderStatus, Prisma } from '@prisma/client';
import { createHash } from 'node:crypto';

import { requireFacilityVerification,requireProfessionalVerification,facilityVerificationFilter,assertSyntheticVerificationMode } from '../verification/verification-policy.js';
import { requireApprovedCatalogProduct, reviewMatchesSnapshot } from '../catalog/catalog-policy.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { requireVerifiedSettlement } from '../payments/settlement-gate.js';
import { MedicationSafetyReviewDto } from './dto/medication-safety-review.dto.js';
import { publicSafetyReview, requireMedicationSafety, safetyReviewSelect } from './medication-safety-gate.js';
import { CreateOrderDto } from './dto/create-order.dto.js';
import { DeliveryPricingService } from './delivery-pricing.service.js';
import { PharmacyQuoteDto } from './dto/pharmacy-quote.dto.js';
import { OrderStateService } from './order-state.service.js';
import {
    TRANSFER_OFFER_EXPIRATION_MINUTES,
    TRANSFER_RADIUS_KM,
} from './transfer.config.js';

@Injectable()
export class OrdersService implements OnApplicationBootstrap, OnModuleDestroy {
    private readonly logger = new Logger(OrdersService.name);
    private expiryTimer?: ReturnType<typeof setInterval>;
    private expirySweep?: Promise<void>;

    constructor(
        private readonly prisma: PrismaService,
        private readonly deliveryPricing: DeliveryPricingService,
        private readonly orderState: OrderStateService,
    ) {}

    onApplicationBootstrap() {
        // Tests invoke the bounded sweep explicitly rather than rely on wall-clock timers.
        if (process.env.NODE_ENV === 'test') return;
        this.expiryTimer = setInterval(() => {
            if (this.expirySweep) return;
            this.expirySweep = this.reconcileExpiredTransfers()
                .catch(() => this.logger.warn('Transfer expiry reconciliation could not complete'))
                .finally(() => { this.expirySweep = undefined; });
        }, 30_000);
        this.expiryTimer.unref();
    }

    async onModuleDestroy() {
        if (this.expiryTimer) clearInterval(this.expiryTimer);
        await this.expirySweep;
    }

    async reconcileExpiredTransfers() {
        const cutoff = new Date();
        const expired = await this.prisma.pharmacyAssignment.findMany({
            where: { status: 'OFFERED', expiredAt: { lte: cutoff }, order: { status: 'PHARMACY_REVIEWING' } },
            orderBy: [{ expiredAt: 'asc' }, { id: 'asc' }], take: 100,
            select: { id: true, orderId: true },
        });
        // Multiple backend instances may select the same IDs. The order row
        // lock + conditional assignment update allows exactly one progression.
        for (const offer of expired) {
            try {
                await this.prisma.$transaction(async tx => {
                    await this.lockOrder(tx, offer.orderId);
                    const changed = await tx.pharmacyAssignment.updateMany({
                        where: { id: offer.id, status: 'OFFERED', expiredAt: { lte: cutoff }, order: { status: 'PHARMACY_REVIEWING' } },
                        data: { status: 'EXPIRED' },
                    });
                    if (changed.count === 1) await this.advanceTransferAfterOfferEnd(tx, offer.orderId);
                });
            } catch {
                // A failed row rolls back and remains visible for the next sweep.
                // Do not leak IDs or clinical data to operational logs.
                this.logger.warn('One transfer expiry could not be reconciled');
            }
        }
    }

    async createOrder(customerId: string, dto: CreateOrderDto, idempotencyKey: string | undefined) {
        if (typeof idempotencyKey !== 'string' || !/^[A-Za-z0-9._:-]{1,128}$/.test(idempotencyKey)) {
            throw new BadRequestException('A valid Idempotency-Key header is required');
        }
        if (dto?.requiresPrescription !== undefined && typeof dto.requiresPrescription !== 'boolean') {
            throw new BadRequestException('requiresPrescription must be a boolean');
        }
        if (!dto || !Array.isArray(dto.items) || !dto.items.length) throw new BadRequestException('Order must contain at least one medicine');
        if (dto.items.some(item => !item || typeof item.medicineName !== 'string' || !item.medicineName.trim() || !Number.isInteger(item.quantity) || item.quantity < 1 || item.quantity > 2147483647)) {
            throw new BadRequestException('Order must contain valid medicine items');
        }
        const payload = {
            pharmacyId: dto.pharmacyId,
            deliveryAddress: typeof dto.deliveryAddress === 'string' ? dto.deliveryAddress.trim() : '',
            deliveryLatitude: dto.deliveryLatitude,
            deliveryLongitude: dto.deliveryLongitude,
            items: dto.items.map(item => ({ medicineName: item.medicineName.trim(), quantity: item.quantity, ...(item.catalogProductId !== undefined ? {catalogProductId:item.catalogProductId} : {}) })),
            requiresPrescription: dto.requiresPrescription === true,
        };
        if (typeof payload.pharmacyId !== 'string' || !payload.pharmacyId.trim() || !payload.deliveryAddress ||
            typeof payload.deliveryLatitude !== 'string' || !payload.deliveryLatitude.trim() ||
            typeof payload.deliveryLongitude !== 'string' || !payload.deliveryLongitude.trim() ||
            !Number.isFinite(Number(payload.deliveryLatitude)) ||
            Math.abs(Number(payload.deliveryLatitude)) > 90 ||
            !Number.isFinite(Number(payload.deliveryLongitude)) ||
            Math.abs(Number(payload.deliveryLongitude)) > 180) {
            throw new BadRequestException('Valid delivery address and coordinates are required');
        }
        const fingerprint = createHash('sha256').update(JSON.stringify(payload)).digest('hex');
        return this.prisma.$transaction(async tx => {
            // Serialize submissions by customer; the unique constraint is durable across processes.
            await tx.$queryRaw`SELECT "id" FROM "User" WHERE "id" = ${customerId} FOR UPDATE`;
            const customer = await tx.user.findUnique({ where: { id: customerId }, select: { role: true } });
            if (!customer || customer.role !== 'CUSTOMER') throw new BadRequestException('Only customers can create orders');
            const prior = await tx.order.findUnique({
                where: { customerId_idempotencyKey: { customerId, idempotencyKey } },
                select: { id: true, requestFingerprint: true },
            });
            if (prior) {
                if (prior.requestFingerprint !== fingerprint) throw new ConflictException('Idempotency-Key already used for a different order');
                return this.getOrderForResponse(tx, prior.id);
            }
            if (await tx.orderSubmissionAbandonment.findUnique({
                where: { customerId_idempotencyKey: { customerId, idempotencyKey } },
                select: { customerId: true },
            })) throw new ConflictException('Order submission key was abandoned');
            // Serialize new admission with pharmacy OPEN/CLOSED and approval changes.
            await tx.$queryRaw`SELECT "id" FROM "Pharmacy" WHERE "id" = ${dto.pharmacyId} FOR UPDATE`;
            const pharmacy = await tx.pharmacy.findUnique({
                where: { id: dto.pharmacyId }, select: { approvalStatus: true, operationalStatus: true },
            });
            if (!pharmacy) throw new NotFoundException('Pharmacy not found');
            if (pharmacy.approvalStatus !== 'APPROVED') throw new BadRequestException('Pharmacy is not approved');
            if (pharmacy.operationalStatus !== 'OPEN') throw new BadRequestException('Pharmacy is currently closed');
            await requireFacilityVerification(tx,dto.pharmacyId);
            const productSnapshots = new Map<string,Awaited<ReturnType<typeof requireApprovedCatalogProduct>>>();
            for (const id of [...new Set(payload.items.flatMap(i=>i.catalogProductId === undefined ? [] : [i.catalogProductId]))].sort()) {
                if (typeof id !== 'string' || !id.trim() || id.length>64) throw new BadRequestException('Invalid catalog identity');
                productSnapshots.set(id,await requireApprovedCatalogProduct(tx,id));
            }
            const orderItems=payload.items.map(item=>{
                if(item.catalogProductId===undefined)return item;
                const snapshot=productSnapshots.get(item.catalogProductId);
                if(!snapshot||item.medicineName!==snapshot.tradeName)throw new BadRequestException('Catalog identity does not match selected name');
                return {...item,catalogSnapshot:snapshot};
            });
            const order = await tx.order.create({
                data: {
                    customerId, idempotencyKey, requestFingerprint: fingerprint,
                    pharmacyId: payload.pharmacyId,
                    status: 'PENDING',
                    currencyUnit: 'NEW_LIRA',
                    deliveryAddress: payload.deliveryAddress,
                    deliveryLatitude: payload.deliveryLatitude,
                    deliveryLongitude: payload.deliveryLongitude,
                    requiresPrescription: payload.requiresPrescription,
                    items: { create: orderItems },
                    assignments: { create: { pharmacyId: payload.pharmacyId, status: 'OFFERED' } },
                },
                select: { id: true },
            });
            return this.getOrderForResponse(tx, order.id);
        });
    }

    private readonly customerOrderInclude = {
        items: { include: { safetyReviews: { orderBy: { revision: 'desc' }, select: safetyReviewSelect } } },
        pharmacy: { select: { id: true, name: true } },
        assignments: {
            orderBy: { createdAt: 'asc' },
            select: { id: true, pharmacyId: true, status: true, offeredAt: true, activatedAt: true,
                pharmacy: { select: { id: true, name: true } } },
        },
        prescription: { select: { status: true } },
        stateHistory: { orderBy: { timestamp: 'asc' }, select: { previousState: true, newState: true, timestamp: true } },
    } as const;

    async listCustomerOrders(customerId: string, cursor?: string, rawLimit?: string, status?: string) {
        const limit = rawLimit === undefined ? 30 : Number(rawLimit);
        if (!Number.isInteger(limit) || limit < 1 || limit > 100 || (cursor !== undefined && !/^[a-zA-Z0-9-]{1,64}$/.test(cursor)) || (status && !Object.values(OrderStatus).includes(status as OrderStatus))) throw new BadRequestException('Invalid order page');
        const where = {customerId,...(status ? {status:status as OrderStatus} : {})};
        return this.prisma.$transaction(async tx => {
            if (cursor && !await tx.order.findFirst({where:{...where,id:cursor},select:{id:true}})) throw new NotFoundException('Order page not found');
            const rows = await tx.order.findMany({where,orderBy:[{createdAt:'desc'},{id:'desc'}],take:limit+1,
                ...(cursor ? {cursor:{id:cursor},skip:1} : {}), include:this.customerOrderInclude});
            const page=rows.slice(0,limit);
            return {items:page.map(order=>this.toOrderResponse(order)),nextCursor:rows.length>limit ? page[page.length-1].id : null};
        },{isolationLevel:Prisma.TransactionIsolationLevel.RepeatableRead});
    }

    async customerAssignmentHistory(customerId:string,orderId:string) {
        const order=await this.prisma.order.findFirst({where:{id:orderId,customerId},select:{assignments:{orderBy:[{createdAt:'asc'},{id:'asc'}],select:{id:true,orderId:true,pharmacyId:true,status:true,offeredAt:true,activatedAt:true,expiredAt:true,pharmacy:{select:{id:true,name:true}}}}}});
        if(!order)throw new NotFoundException('Order not found');
        return order.assignments;
    }

    async getCustomerOrder(customerId: string, orderId: string) {
        const order = await this.prisma.order.findFirst({
            where: { id: orderId, customerId }, include: this.customerOrderInclude,
        });
        if (!order) throw new NotFoundException('Order not found');
        return this.toOrderResponse(order);
    }

    async getSubmissionStatus(customerId: string, key: string | undefined) {
        if (typeof key !== 'string' || !/^[A-Za-z0-9._:-]{1,128}$/.test(key)) throw new BadRequestException('Idempotency-Key is required');
        const order = await this.prisma.order.findUnique({
            where: { customerId_idempotencyKey: { customerId, idempotencyKey: key } },
            select: { id: true, status: true, requiresPrescription: true, prescription: { select: { id: true, status: true } } },
        });
        if (!order) throw new NotFoundException('Order submission not found');
        return order;
    }

    async abandonSubmission(customerId: string, key: string | undefined) {
        if (typeof key !== 'string' || !/^[A-Za-z0-9._:-]{1,128}$/.test(key)) throw new BadRequestException('Idempotency-Key is required');
        return this.prisma.$transaction(async tx => {
            // Same lock as createOrder: either observe the submitted order or
            // reserve its unused key forever. A delayed request cannot slip between.
            await tx.$queryRaw`SELECT "id" FROM "User" WHERE "id" = ${customerId} FOR UPDATE`;
            const owner = await tx.user.findUnique({ where: { id: customerId }, select: { role: true } });
            if (owner?.role !== 'CUSTOMER') throw new BadRequestException('Only customers can reconcile orders');
            const prior = await tx.order.findUnique({
                where: { customerId_idempotencyKey: { customerId, idempotencyKey: key } },
                select: { id: true, status: true },
            });
            if (prior) return { outcome: 'SUBMITTED' as const, orderId: prior.id };
            await tx.orderSubmissionAbandonment.upsert({
                where: { customerId_idempotencyKey: { customerId, idempotencyKey: key } },
                create: { customerId, idempotencyKey: key },
                update: {},
            });
            return { outcome: 'ABANDONED' as const };
        });
    }

    async advancePreparation(orderId: string, actorUserId: string, to: 'PHARMACY_PREPARING' | 'READY_FOR_PICKUP', requestId?: string) {
        // Provider proof and fee settlement semantics are not approved. Only the
        // guarded isolated test mode may exercise synthetic paid fixtures.
        requireVerifiedSettlement();
        return this.prisma.$transaction(async tx => {
            await this.lockOrder(tx, orderId);
            const order = await tx.order.findUnique({
                where: { id: orderId }, include: { payments: true, prescription: { select: { status: true } } },
            });
            if (!order) throw new NotFoundException('Order not found');
            const assignment = await this.getActiveAssignment(tx, orderId);
            await this.requireActivePharmacyMembership(tx, assignment.pharmacyId, actorUserId);
            const from = to === 'PHARMACY_PREPARING' ? 'PAID' : 'PHARMACY_PREPARING';
            if (order.status !== from) throw new ConflictException('Order is not ready for this operation');
            const paid = order.payments.filter(payment => payment.status === 'PAID');
            if (paid.length !== 1 || !paid[0]?.paidAt || !order.totalAmount ||
                !paid[0].amount.equals(order.totalAmount) || paid[0].currency !== order.currency ||
                order.currency !== 'SYP' || order.currencyUnit !== 'NEW_LIRA' || order.pricingCurrencyUnit !== 'NEW_LIRA' || paid[0].currencyUnit !== 'NEW_LIRA' ||
                order.payments.some(payment => ['UNKNOWN', 'REFUND_PENDING', 'REFUNDED', 'PARTIALLY_REFUNDED'].includes(payment.status))) {
                throw new ConflictException('Valid confirmed payment is required');
            }
            await requireMedicationSafety(tx, orderId, assignment);
            if (to === 'READY_FOR_PICKUP' && await tx.delivery.findFirst({
                where: { orderId, status: { not: 'COMPLETED' } },
                select: { id: true },
            })) throw new ConflictException('Order already has a conflicting delivery');
            await this.orderState.transition(tx, { orderId, from, to, actorUserId, requestId,
                reason: to === 'READY_FOR_PICKUP' ? 'Pharmacy confirmed preparation' : 'Pharmacy started preparing paid order' });
            return this.getOrderForResponse(tx, orderId);
        });
    }

    async acceptPharmacyAssignment(
        assignmentId: string,
        actorUserId: string,
        requestId?: string,
    ) {
        const result = await this.prisma.$transaction(async (tx) => {
            const reference = await tx.pharmacyAssignment.findUnique({
                where: { id: assignmentId },
                select: {
                    id: true,
                    orderId: true,
                    pharmacyId: true,
                    status: true,
                    expiredAt: true,
                },
            });

            if (!reference) {
                throw new NotFoundException('Pharmacy assignment not found');
            }

            // Serialize competing acceptances for the same order before reading
            // current assignment/order status. A stale competing offer must not
            // transfer responsibility again after another pharmacy won.
            await this.lockOrder(tx, reference.orderId);
            await this.requireTransferMembership(tx, reference.pharmacyId, actorUserId);
            await requireFacilityVerification(tx,reference.pharmacyId);
            const assignment = await tx.pharmacyAssignment.findUniqueOrThrow({
                where: { id: assignmentId },
                select: { id: true, orderId: true, pharmacyId: true, status: true, expiredAt: true },
            });
            const order = await tx.order.findUnique({
                where: { id: assignment.orderId },
                select: {
                    id: true,
                    status: true,
                    deliveryLatitude: true,
                    deliveryLongitude: true,
                    requiresPrescription: true,
                    prescription: { select: { status: true } },
                },
            });

            if (!order) {
                throw new NotFoundException('Order not found');
            }

            const now = new Date();
            if (
                assignment.status === 'OFFERED' &&
                assignment.expiredAt &&
                assignment.expiredAt <= now
            ) {
                const expired = await tx.pharmacyAssignment.updateMany({
                    where: { id: assignment.id, status: 'OFFERED' },
                    data: { status: 'EXPIRED' },
                });

                if (expired.count === 1) {
                    await this.advanceTransferAfterOfferEnd(
                        tx,
                        order.id,
                        actorUserId,
                        requestId,
                    );
                }

                // Commit the expiry/next offer before returning HTTP 409.
                return null;
            }

            if (assignment.status !== 'OFFERED') {
                throw new ConflictException(
                    'Pharmacy assignment is not available for acceptance',
                );
            }

            if (
                order.status !== 'PENDING' &&
                order.status !== 'PHARMACY_REVIEWING'
            ) {
                throw new ConflictException(
                    'Order is not available for pharmacy assignment acceptance',
                );
            }

            if (order.requiresPrescription && (!order.prescription || order.prescription.status === 'PENDING_UPLOAD')) {
                throw new ConflictException('Prescription upload must be completed first');
            }

            const targetPharmacy = await tx.pharmacy.findUnique({
                where: { id: assignment.pharmacyId },
                select: {
                    id: true,
                    approvalStatus: true,
                    operationalStatus: true,
                },
            });

            if (
                !targetPharmacy ||
                targetPharmacy.approvalStatus !== 'APPROVED' ||
                targetPharmacy.operationalStatus !== 'OPEN'
            ) {
                throw new ConflictException(
                    'Pharmacy is no longer eligible to receive this order',
                );
            }

            if (order.status === 'PHARMACY_REVIEWING') {
                const previousAssignment = await tx.pharmacyAssignment.findFirst({
                    where: {
                        orderId: order.id,
                        status: 'ACTIVE',
                        id: { not: assignment.id },
                    },
                    select: { id: true, pharmacyId: true },
                });

                if (!previousAssignment) {
                    throw new ConflictException(
                        'Order has no previous active pharmacy assignment',
                    );
                }

                const transferred = await tx.pharmacyAssignment.updateMany({
                    where: {
                        id: previousAssignment.id,
                        status: 'ACTIVE',
                    },
                    data: {
                        status: 'TRANSFERRED',
                        transferredAt: now,
                    },
                });

                if (transferred.count !== 1) {
                    throw new ConflictException(
                        'Order responsibility changed before transfer acceptance',
                    );
                }

                await tx.order.update({
                    where: { id: order.id },
                    data: {
                        medicineSubtotal: null,
                        deliveryFee: null,
                        totalAmount: null,
                        pricingOriginPharmacyId: null,
                        pricingOriginLatitude: null,
                        pricingOriginLongitude: null,
                        pricingDistance: null,
                        pricingDistanceUnit: null,
                        pricingCalculatedAt: null,
                        pricingQuoteAt: null,
                        pricingSupported: null,
                        pricingCurrencyUnit: null,
                        pricingConfigurationVersion: null,
                        pricingStrategy: null,
                        pricingConfigurationRef: null,
                    },
                });
            }

            const activated = await tx.pharmacyAssignment.updateMany({
                where: {
                    id: assignment.id,
                    status: 'OFFERED',
                    OR: [{ expiredAt: null }, { expiredAt: { gt: now } }],
                },
                data: {
                    status: 'ACTIVE',
                    activatedAt: now,
                },
            });

            if (activated.count !== 1) {
                throw new ConflictException(
                    'Pharmacy assignment is no longer available',
                );
            }

            await tx.pharmacyAssignment.updateMany({
                where: { orderId: order.id, status: 'OFFERED', id: { not: assignment.id } },
                data: { status: 'CANCELLED', cancelledAt: now },
            });

            if (order.status === 'PENDING') {
                await this.orderState.transition(tx, {
                    orderId: order.id,
                    from: 'PENDING',
                    to: 'PHARMACY_REVIEWING',
                    actorUserId,
                    requestId,
                    reason: 'Pharmacy assignment accepted',
                });
            }

            return tx.pharmacyAssignment.findUniqueOrThrow({
                where: { id: assignment.id },
                include: {
                    order: {
                        select: { id: true, status: true },
                    },
                },
            });
        });
        if (result === null) throw new ConflictException('Pharmacy assignment offer has expired');
        return result;
    }

    async requestOrderTransfer(
        orderId: string,
        actorUserId: string,
        requestId?: string,
    ) {
        return this.prisma.$transaction(async (tx) => {
            await this.lockOrder(tx, orderId);
            const order = await tx.order.findUnique({
                where: { id: orderId },
                select: {
                    id: true,
                    status: true,
                    deliveryLatitude: true,
                    deliveryLongitude: true,
                },
            });

            if (!order) {
                throw new NotFoundException('Order not found');
            }

            if (order.status !== 'PHARMACY_REVIEWING') {
                throw new ConflictException(
                    'Order is not available for pharmacy transfer',
                );
            }

            const currentAssignment = await this.getActiveAssignment(tx, order.id);
            await this.requireTransferMembership(
                tx,
                currentAssignment.pharmacyId,
                actorUserId,
            );

            await assertSyntheticVerificationMode(tx);
            await this.expireTransferOffers(tx, order.id);

            const existingOffer = await tx.pharmacyAssignment.findFirst({
                where: { orderId: order.id, status: 'OFFERED' },
                select: { id: true },
            });

            if (existingOffer) {
                throw new ConflictException(
                    'A transfer offer is already pending for this order',
                );
            }

            return this.offerNextEligiblePharmacy(
                tx,
                order,
                actorUserId,
                requestId,
            );
        });
    }

    private async listMemberPharmacyIds(actorUserId: string) {
        const user = await this.prisma.user.findUnique({
            where: { id: actorUserId },
            select: { role: true },
        });
        if (user?.role !== 'OWNER' && user?.role !== 'PHARMACIST') return [];
        const memberships = await this.prisma.pharmacyMember.findMany({
            where: {
                userId: actorUserId,
                status: 'ACTIVE',
                role: user.role,
                pharmacy: { approvalStatus: 'APPROVED' },
            },
            select: { pharmacyId: true },
        });
        return memberships.map(({ pharmacyId }) => pharmacyId);
    }

    async listPharmacyAssignmentOffers(actorUserId: string) {
        const pharmacyIds = await this.listMemberPharmacyIds(actorUserId);
        if (pharmacyIds.length === 0) return [];

        const offers = await this.prisma.pharmacyAssignment.findMany({
            where: {
                pharmacyId: { in: pharmacyIds },
                status: 'OFFERED',
                order: { status: 'PHARMACY_REVIEWING' },
            },
            select: { id: true, orderId: true, expiredAt: true },
        });

        for (const offer of offers) {
            if (offer.expiredAt && offer.expiredAt <= new Date()) {
                await this.prisma.$transaction(async (tx) => {
                    await this.lockOrder(tx, offer.orderId);
                    const expired = await tx.pharmacyAssignment.updateMany({
                        where: { id: offer.id, status: 'OFFERED', expiredAt: { lte: new Date() } },
                        data: { status: 'EXPIRED' },
                    });
                    if (expired.count === 1) {
                        await this.advanceTransferAfterOfferEnd(
                            tx,
                            offer.orderId,
                            actorUserId,
                        );
                    }
                });
            }
        }

        return this.prisma.pharmacyAssignment.findMany({
            where: {
                pharmacyId: { in: pharmacyIds },
                status: 'OFFERED',
                order: { status: { in: ['PENDING', 'PHARMACY_REVIEWING'] }, OR: [
                    { requiresPrescription: false },
                    { prescription: { is: { status: { not: 'PENDING_UPLOAD' } } } },
                ] },
                OR: [{ expiredAt: null }, { expiredAt: { gt: new Date() } }],
            },
            orderBy: [{ offeredAt: 'asc' }, { id: 'asc' }],
            include: {
                order: { select: { id: true, status: true, items: true, requiresPrescription: true } },
            },
        });
    }

    async listPharmacyReviewingAssignments(actorUserId: string) {
        const pharmacyIds = await this.listMemberPharmacyIds(actorUserId);
        if (pharmacyIds.length === 0) return [];
        const rows = await this.prisma.pharmacyAssignment.findMany({
            where: {
                pharmacyId: { in: pharmacyIds },
                status: 'ACTIVE',
                order: { status: 'PHARMACY_REVIEWING' },
            },
            orderBy: [{ offeredAt: 'asc' }, { id: 'asc' }],
            select: {
                id: true, orderId: true, status: true,
                order: { select: { id: true, status: true, currency: true, currencyUnit: true, items: { select: {
                    id: true, medicineName: true, quantity: true, status: true, unitPrice: true, catalogProductId:true,catalogSnapshot:true,
                    safetyReviews: { orderBy: { revision: 'desc' }, select: safetyReviewSelect },
                } } } },
            },
        });
        return rows.map(row => ({ ...row, order: { ...row.order, items: row.order.items.map(item => {
            const { safetyReviews, ...details } = item;
            return { ...details, medicationSafety: publicSafetyReview(safetyReviews, row.id) };
        }) } }));
    }

    async listPharmacyActiveOrders(actorUserId: string) {
        const pharmacyIds = await this.listMemberPharmacyIds(actorUserId);
        if (!pharmacyIds.length) return [];
        const rows = await this.prisma.pharmacyAssignment.findMany({
            where: { pharmacyId: { in: pharmacyIds }, status: 'ACTIVE',
                order: { status: { in: ['CUSTOMER_CONFIRMATION_PENDING', 'PAYMENT_PENDING', 'PAID', 'PHARMACY_PREPARING', 'READY_FOR_PICKUP', 'IN_DELIVERY'] } } },
            orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
            select: { id: true, orderId: true, status: true, order: { select: {
                id: true, status: true, totalAmount: true, currency: true, currencyUnit: true, pricingCurrencyUnit: true,
                items: { include: { safetyReviews: { orderBy: { revision: 'desc' }, select: safetyReviewSelect } } },
                deliveries: { orderBy: { createdAt: 'desc' }, take: 1, select: { id: true, status: true } },
            } } },
        });
        return rows.map(row => ({ ...row, order: { ...row.order, items: row.order.items.map(item => {
            const { safetyReviews, ...details } = item;
            return { ...details, medicationSafety: publicSafetyReview(safetyReviews, row.id) };
        }) } }));

    }

    async listPharmacyTransferHistory(actorUserId: string) {
        const pharmacyIds = await this.listMemberPharmacyIds(actorUserId);
        if (!pharmacyIds.length) return [];
        return this.prisma.pharmacyAssignment.findMany({
            where: { pharmacyId: { in: pharmacyIds }, OR: [
                { status: 'TRANSFERRED' },
                { expiredAt: { not: null } },
            ] },
            orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
            select: { id: true, orderId: true, status: true, offeredAt: true, expiredAt: true, updatedAt: true },
        });
    }

    async rejectPharmacyAssignment(
        assignmentId: string,
        actorUserId: string,
        requestId?: string,
    ) {
        const result = await this.prisma.$transaction(async (tx) => {
            const assignment = await tx.pharmacyAssignment.findUnique({
                where: { id: assignmentId },
                select: {
                    id: true,
                    orderId: true,
                    pharmacyId: true,
                    status: true,
                    expiredAt: true,
                },
            });

            if (!assignment) {
                throw new NotFoundException('Pharmacy assignment not found');
            }

            await this.lockOrder(tx, assignment.orderId);
            await this.requireTransferMembership(tx, assignment.pharmacyId, actorUserId);
            const currentAssignment = await tx.pharmacyAssignment.findUniqueOrThrow({ where: { id: assignment.id }, select: { status: true, expiredAt: true } });
            if (currentAssignment.status !== 'OFFERED') {
                throw new ConflictException(
                    'Pharmacy assignment is not available for rejection',
                );
            }

            const order = await tx.order.findUnique({
                where: { id: assignment.orderId },
                select: { id: true, status: true },
            });

            if (!order) throw new NotFoundException('Order not found');
            if (order.status !== 'PHARMACY_REVIEWING') {
                throw new ConflictException(
                    'Only transfer offers can be rejected in the current order state',
                );
            }

            const now = new Date();
            const expired = currentAssignment.expiredAt && currentAssignment.expiredAt <= now;
            const rejected = await tx.pharmacyAssignment.updateMany({
                where: { id: assignment.id, status: 'OFFERED' },
                data: expired ? { status: 'EXPIRED' } : { status: 'REJECTED', rejectedAt: now },
            });

            if (rejected.count !== 1) {
                throw new ConflictException('Pharmacy assignment changed before rejection');
            }

            await this.advanceTransferAfterOfferEnd(
                tx,
                order.id,
                actorUserId,
                requestId,
            );

            if (expired) return null;
            return tx.pharmacyAssignment.findUniqueOrThrow({
                where: { id: assignment.id },
            });
        });
        if (result === null) throw new ConflictException('Pharmacy assignment offer has expired');
        return result;
    }

    async startPharmacyReview(
        orderId: string,
        actorUserId: string,
    ) {
        return this.prisma.$transaction(async (tx) => {
            await this.lockOrder(tx, orderId);
            const order =
                await tx.order.findUnique({
                    where: { id: orderId },
                    select: {
                        id: true,
                        status: true,
                    },
                });

            if (!order) {
                throw new NotFoundException(
                    'Order not found',
                );
            }

            const assignment =
                await this.getActiveAssignment(
                    tx,
                    order.id,
                );

            await this.requireActivePharmacyMembership(
                tx,
                assignment.pharmacyId,
                actorUserId,
            );

            if (order.status === 'PHARMACY_REVIEWING') {
                return this.getOrderForResponse(
                    tx,
                    order.id,
                );
            }

            if (order.status !== 'PENDING') {
                throw new ConflictException(
                    'Order is not available to start pharmacy review',
                );
            }

            await this.orderState.transition(tx, {
                orderId: order.id,
                from: 'PENDING',
                to: 'PHARMACY_REVIEWING',
                actorUserId,
                reason: 'Pharmacy review started',
            });

            return this.getOrderForResponse(
                tx,
                order.id,
            );
        });
    }

    async reviewMedicationItem(orderId: string, itemId: string, actorUserId: string, dto: MedicationSafetyReviewDto, requestId?: string) {
        if (!dto || !['UNVERIFIED', 'NON_PRESCRIPTION', 'PRESCRIPTION_REQUIRED', 'NOT_PERMITTED'].includes(dto.decision) ||
            !Number.isInteger(dto.expectedRevision) || dto.expectedRevision < 0 || dto.expectedRevision >= 2147483647) {
            throw new BadRequestException('Invalid medication review');
        }
        const verified = ['NON_PRESCRIPTION', 'PRESCRIPTION_REQUIRED'].includes(dto.decision);
        const field = (value: unknown, limit: number) => {
            if (value === undefined || value === null) return null;
            if (typeof value !== 'string' || value.trim().length > limit || [...value].some(character => character.charCodeAt(0) < 32)) throw new BadRequestException('Invalid medication review fields');
            return value.trim() || null;
        };
        const evidence = {
            productName: field(dto.productName, 200), strength: field(dto.strength, 100),
            dosageForm: field(dto.dosageForm, 100), packageDescription: field(dto.packageDescription, 100),
            evidenceReference: field(dto.evidenceReference, 500),
        };
        if (verified && Object.values(evidence).some(value => !value)) throw new BadRequestException('Verified classification requires exact product identity and evidence reference');
        return this.prisma.$transaction(async tx => {
            await this.lockOrder(tx, orderId);
            const order = await tx.order.findUnique({ where: { id: orderId }, select: { status: true, customerId: true, requiresPrescription: true } });
            const item=await tx.orderItem.findFirst({where:{id:itemId,orderId},select:{id:true,catalogProductId:true,catalogSnapshot:true}});
            if (!order || !item) throw new NotFoundException('Order item not found');
            if (order.status !== 'PHARMACY_REVIEWING') throw new ConflictException('Medication review is unavailable');
            const assignment = await this.getActiveAssignment(tx, orderId);
            const member = await this.requireActivePharmacyMembership(tx, assignment.pharmacyId, actorUserId);
            if (member.role !== 'PHARMACIST') throw new BadRequestException('Only the responsible pharmacist may review medication safety');
            await requireProfessionalVerification(tx,assignment.pharmacyId,actorUserId);
            if (verified && item.catalogProductId) {
                await requireApprovedCatalogProduct(tx,item.catalogProductId);
                if(!reviewMatchesSnapshot(item.catalogSnapshot,evidence)) throw new ConflictException('Selected catalog identity cannot be substituted');
            }
            if (await tx.pharmacyAssignment.findFirst({ where: { orderId, status: 'OFFERED' }, select: { id: true } })) throw new ConflictException('Order has a pending pharmacy transfer');
            const previous = await tx.orderItemSafetyReview.findFirst({ where: { orderItemId: itemId, assignmentId: assignment.id }, orderBy: { revision: 'desc' }, select: { revision: true } });
            if ((previous?.revision ?? 0) !== dto.expectedRevision) throw new ConflictException('Medication review changed; reload before deciding');
            const review = await tx.orderItemSafetyReview.create({
                data: { orderItemId: itemId, assignmentId: assignment.id, reviewerId: actorUserId,
                    decision: dto.decision, revision: dto.expectedRevision + 1, ...evidence },
                select: safetyReviewSelect,
            });
            if (dto.decision === 'PRESCRIPTION_REQUIRED' && !order.requiresPrescription) {
                await tx.order.update({ where: { id: orderId }, data: { requiresPrescription: true } });
                await tx.notification.create({ data: { userId: order.customerId, type: 'ORDER_STATUS',
                    title: 'تحديث حالة الطلب', body: 'يلزم استكمال طلبك قبل المعالجة' } });
            }
            await tx.auditLog.create({ data: { actorId: actorUserId, action: 'MEDICATION_SAFETY_REVIEWED',
                entityType: 'OrderItem', entityId: itemId, requestId,
                metadata: { revision: review.revision, assignmentId: assignment.id } } });
            return publicSafetyReview([review], assignment.id);
        });
    }

    async quotePharmacyOrder(
        orderId: string,
        actorUserId: string,
        dto: PharmacyQuoteDto,
        requestId?: string,
    ) {
        return this.prisma.$transaction(async (tx) => {
            await this.lockOrder(tx, orderId);
            const order =
                await tx.order.findUnique({
                    where: { id: orderId },
                    include: {
                        items: true,
                        prescription: { select: { status: true } },
                    },
                });

            if (!order) {
                throw new NotFoundException(
                    'Order not found',
                );
            }

            if (order.status !== 'PHARMACY_REVIEWING') {
                throw new ConflictException(
                    'Order is not available for pharmacy quote',
                );
            }

            const assignment =
                await this.getActiveAssignment(
                    tx,
                    order.id,
                );

            await this.requireActivePharmacyMembership(
                tx,
                assignment.pharmacyId,
                actorUserId,
            );

            if (await tx.pharmacyAssignment.findFirst({ where: { orderId, status: 'OFFERED' }, select: { id: true } })) {
                throw new ConflictException('Order has a pending pharmacy transfer');
            }

            if (order.currency !== 'SYP' || order.currencyUnit !== 'NEW_LIRA' || dto.currencyUnit !== 'NEW_LIRA') {
                throw new ConflictException('Order or quote currency unit is not verified as new Syrian lira');
            }

            this.validateQuoteItems(
                order.items,
                dto.items,
            );

            const quotedItems = new Map(
                dto.items.map((item) => [
                    item.orderItemId,
                    item,
                ]),
            );

            const hasUnavailableItem =
                order.items.some(
                    (item) =>
                        !quotedItems.get(item.id)?.available,
                );
            // Availability-only updates are allowed for unavailable items,
            // but no available line receives a price until safety is verified.
            await requireMedicationSafety(tx, orderId, assignment,
                hasUnavailableItem ? order.items.filter(item => quotedItems.get(item.id)?.available).map(item => item.id) : undefined);


            for (const orderItem of order.items) {
                const quote = quotedItems.get(orderItem.id)!;

                if (!quote.available) {
                    await tx.orderItem.update({
                        where: { id: orderItem.id },
                        data: {
                            status: 'UNAVAILABLE',
                            unitPrice: null,
                            totalPrice: null,
                        },
                    });
                    continue;
                }

                if (
                    quote.unitPrice === undefined ||
                    !Number.isFinite(quote.unitPrice) ||
                    quote.unitPrice < 0
                ) {
                    throw new BadRequestException(
                        'Available medicine must have a valid unit price',
                    );
                }

                const unitPrice =
                    new Prisma.Decimal(
                        quote.unitPrice,
                    );

                const totalPrice = unitPrice.mul(orderItem.quantity);
                if (unitPrice.decimalPlaces() > 2 || unitPrice.greaterThan('9999999999.99') || totalPrice.greaterThan('9999999999.99')) {
                    throw new BadRequestException('Medicine price must fit the currency precision and total limits');
                }

                await tx.orderItem.update({
                    where: { id: orderItem.id },
                    data: {
                        status: 'AVAILABLE',
                        unitPrice,
                        totalPrice,
                    },
                });
            }

            if (hasUnavailableItem) {
                await tx.order.update({
                    where: { id: order.id },
                    data: {
                        medicineSubtotal: null,
                        deliveryFee: null,
                        totalAmount: null,
                        pricingOriginPharmacyId: null,
                        pricingOriginLatitude: null,
                        pricingOriginLongitude: null,
                        pricingDistance: null,
                        pricingDistanceUnit: null,
                        pricingCalculatedAt: null,
                        pricingQuoteAt: null,
                        pricingSupported: null,
                        pricingCurrencyUnit: null,
                        pricingConfigurationVersion: null,
                        pricingStrategy: null,
                        pricingConfigurationRef: null,
                    },
                });

                return this.getOrderForResponse(
                    tx,
                    order.id,
                );
            }

            const pharmacy =
                await tx.pharmacy.findUnique({
                    where: {
                        id: assignment.pharmacyId,
                    },
                    select: {
                        id: true,
                        latitude: true,
                        longitude: true,
                    },
                });

            if (!pharmacy) {
                throw new NotFoundException(
                    'Responsible pharmacy not found',
                );
            }

            const pricing =
                this.deliveryPricing.calculate({
                    originLatitude:
                        pharmacy.latitude,
                    originLongitude:
                        pharmacy.longitude,
                    destinationLatitude:
                        order.deliveryLatitude,
                    destinationLongitude:
                        order.deliveryLongitude,
                });

            if (!pricing.supported) {
                throw new BadRequestException(
                    'Delivery destination is outside the supported area',
                );
            }

            const pricedItems =
                await tx.orderItem.findMany({
                    where: {
                        orderId: order.id,
                    },
                    select: {
                        id: true,
                        totalPrice: true,
                    },
                });

            const medicineSubtotal =
                pricedItems.reduce(
                    (
                        total: Prisma.Decimal,
                        item,
                    ) =>
                        total.plus(
                            item.totalPrice ??
                                new Prisma.Decimal(0),
                        ),
                    new Prisma.Decimal(0),
                );

            const totalAmount =
                medicineSubtotal.plus(
                    pricing.deliveryFee,
                );

            if (totalAmount.greaterThan('9999999999.99') || !totalAmount.isFinite()) {
                throw new BadRequestException('Order total exceeds supported currency limits');
            }

            await tx.order.update({
                where: { id: order.id },
                data: {
                    medicineSubtotal,
                    deliveryFee:
                        pricing.deliveryFee,
                    totalAmount,
                    currency: pricing.currency,
                    pricingCurrencyUnit: pricing.currencyUnit,
                    pricingConfigurationVersion:
                        pricing.pricingConfigurationVersion,
                    pricingStrategy:
                        pricing.pricingStrategy,
                    pricingConfigurationRef:
                        pricing.pricingConfigurationRef,
                    pricingOriginPharmacyId:
                        assignment.pharmacyId,
                    pricingOriginLatitude:
                        pharmacy.latitude,
                    pricingOriginLongitude:
                        pharmacy.longitude,
                    pricingDistance:
                        pricing.distance,
                    pricingDistanceUnit:
                        pricing.distanceUnit,
                    pricingCalculatedAt:
                        pricing.calculatedAt,
                    pricingQuoteAt:
                        pricing.calculatedAt,
                    pricingSupported: true,
                },
            });

            await this.orderState.transition(tx, {
                orderId: order.id,
                from: 'PHARMACY_REVIEWING',
                to: 'PHARMACY_CONFIRMED',
                actorUserId,
                requestId,
                reason: 'Pharmacy confirmed complete order and authoritative price',
            });

            await this.orderState.transition(tx, {
                orderId: order.id,
                from: 'PHARMACY_CONFIRMED',
                to: 'CUSTOMER_CONFIRMATION_PENDING',
                actorUserId,
                requestId,
                reason: 'Final price is available for customer confirmation',
            });

            return this.getOrderForResponse(
                tx,
                order.id,
            );
        });
    }

    async respondToPrice(
        orderId: string,
        customerId: string,
        decision: 'ACCEPT' | 'REJECT' | undefined,
        currencyUnit?: 'NEW_LIRA',
    ) {
        if (decision !== 'ACCEPT' && decision !== 'REJECT') {
            throw new BadRequestException(
                'Price decision is required',
            );
        }

        return this.prisma.$transaction(async (tx) => {
            await this.lockOrder(tx, orderId);
            const order =
                await tx.order.findUnique({
                    where: { id: orderId },
                    select: {
                        id: true,
                        customerId: true,
                        status: true,
                        medicineSubtotal: true, deliveryFee: true, totalAmount: true,
                        currency: true, currencyUnit: true, pricingCurrencyUnit: true,
                        pricingOriginPharmacyId: true, pricingSupported: true, pricingQuoteAt: true,
                        items: { select: { quantity: true, status: true, unitPrice: true, totalPrice: true } },
                        prescription: { select: { status: true } }, requiresPrescription: true,
                    },
                });

            if (!order) {
                throw new NotFoundException(
                    'Order not found',
                );
            }

            if (order.customerId !== customerId) {
                throw new NotFoundException('Order not found');
            }

            if (
                order.status !==
                'CUSTOMER_CONFIRMATION_PENDING'
            ) {
                throw new ConflictException(
                    'Order is not awaiting customer price confirmation',
                );
            }

            if (decision === 'ACCEPT') {
                if (currencyUnit !== 'NEW_LIRA' || order.currency !== 'SYP' || order.currencyUnit !== 'NEW_LIRA' || order.pricingCurrencyUnit !== 'NEW_LIRA') throw new ConflictException('New Syrian lira quote acknowledgement required');
                const assignment = await this.getActiveAssignment(tx, order.id);
                await requireMedicationSafety(tx, orderId, assignment);
                const pharmacy = await tx.pharmacy.findUnique({ where: { id: assignment.pharmacyId }, select: { approvalStatus: true } });
                const validItems = order.items.length > 0 && order.items.every(item =>
                    item.status === 'AVAILABLE' && item.unitPrice !== null && item.totalPrice !== null &&
                    !item.unitPrice.isNegative() && item.unitPrice.mul(item.quantity).equals(item.totalPrice));
                const subtotal = order.items.reduce((sum, item) => sum.plus(item.totalPrice ?? 0), new Prisma.Decimal(0));
                if (!validItems || !order.medicineSubtotal || !order.deliveryFee || !order.totalAmount ||
                    order.deliveryFee.isNegative() || !subtotal.equals(order.medicineSubtotal) ||
                    !subtotal.plus(order.deliveryFee).equals(order.totalAmount) || !order.pricingQuoteAt || !order.pricingSupported ||
                    order.pricingOriginPharmacyId !== assignment.pharmacyId || pharmacy?.approvalStatus !== 'APPROVED' ||
                    ((order.requiresPrescription || order.prescription) && order.prescription?.status !== 'ACCEPTED')) {
                    throw new ConflictException('Order has no valid authoritative final quote');
                }
            }

            const nextStatus =
                decision === 'ACCEPT'
                    ? 'PAYMENT_PENDING'
                    : 'CLOSED';

            await this.orderState.transition(tx, {
                orderId: order.id,
                from: 'CUSTOMER_CONFIRMATION_PENDING',
                to: nextStatus,
                actorUserId: customerId,
                reason:
                    decision === 'ACCEPT'
                        ? 'Customer accepted final price'
                        : 'Customer rejected final price',
            });

            if (decision === 'REJECT') {
                await tx.pharmacyAssignment.updateMany({
                    where: { orderId: order.id, status: { in: ['OFFERED', 'ACTIVE'] } },
                    data: { status: 'CANCELLED', cancelledAt: new Date() },
                });
            }
            return this.getOrderForResponse(tx, order.id);
        });
    }

    private async lockOrder(tx: Prisma.TransactionClient, orderId: string) {
        await tx.$queryRaw`SELECT "id" FROM "Order" WHERE "id" = ${orderId} FOR UPDATE`;
    }

    private async getActiveAssignment(
        tx: Prisma.TransactionClient,
        orderId: string,
    ) {
        const assignment =
            await tx.pharmacyAssignment.findFirst({
                where: {
                    orderId,
                    status: 'ACTIVE',
                },
                select: {
                    id: true,
                    pharmacyId: true,
                },
            });

        if (!assignment) {
            throw new ConflictException(
                'Order has no active pharmacy assignment',
            );
        }

        return assignment;
    }

    private async requireActivePharmacyMembership(
        tx: Prisma.TransactionClient,
        pharmacyId: string,
        userId: string,
    ) {
        const member=await this.requireTransferMembership(tx,pharmacyId,userId);
        await requireFacilityVerification(tx,pharmacyId);
        if(member.role==='PHARMACIST')await requireProfessionalVerification(tx,pharmacyId,userId);
        return member;
    }

    private async requireTransferMembership(
        tx: Prisma.TransactionClient,
        pharmacyId: string,
        userId: string,
    ) {
        await tx.$queryRaw`SELECT "id" FROM "Pharmacy" WHERE "id" = ${pharmacyId} FOR SHARE`;
        await tx.$queryRaw`SELECT "id" FROM "PharmacyMember" WHERE "pharmacyId" = ${pharmacyId} AND "userId" = ${userId} FOR SHARE`;
        const membership = await tx.pharmacyMember.findFirst({
            where: {
                pharmacyId,
                userId,
                status: 'ACTIVE',
                role: { in: ['OWNER', 'PHARMACIST'] },
                pharmacy: { approvalStatus: 'APPROVED' },
            },
            select: { id: true, role: true },
        });
        if (!membership) {
            throw new BadRequestException('User is not an active pharmacy member with transfer authority');
        }

        const user = await tx.user.findUnique({
            where: { id: userId },
            select: { role: true },
        });
        if (!user || user.role !== membership.role) {
            throw new BadRequestException('User role does not match pharmacy membership role');
        }
        return membership;
    }

    private async expireTransferOffers(
        tx: Prisma.TransactionClient,
        orderId: string,
    ) {
        await tx.pharmacyAssignment.updateMany({
            where: {
                orderId,
                status: 'OFFERED',
                expiredAt: { lte: new Date() },
            },
            data: { status: 'EXPIRED' },
        });
    }

    private async offerNextEligiblePharmacy(
        tx: Prisma.TransactionClient,
        order: {
            id: string;
            deliveryLatitude: Prisma.Decimal;
            deliveryLongitude: Prisma.Decimal;
            status: OrderStatus;
        },
        actorUserId?: string,
        requestId?: string,
    ) {
        const current = await this.getActiveAssignment(tx, order.id);
        const history = await tx.pharmacyAssignment.findMany({
            where: { orderId: order.id },
            select: { pharmacyId: true },
            distinct: ['pharmacyId'],
        });
        const excluded = new Set(history.map((item) => item.pharmacyId));
        excluded.add(current.pharmacyId);

        if(process.env.NODE_ENV==='test')await assertSyntheticVerificationMode(tx);
        const pharmacies = process.env.NODE_ENV!=='test'?[]:await tx.pharmacy.findMany({
            where: {
                approvalStatus: 'APPROVED',
                operationalStatus: 'OPEN',
                id: { notIn: [...excluded] },
                professionalVerifications:{some:facilityVerificationFilter()},
                members: {
                    some: {
                        status: 'ACTIVE',
                        OR: [
                            { role: 'OWNER', user: { role: 'OWNER' } },
                            { role: 'PHARMACIST', user: { role: 'PHARMACIST' } },
                        ],
                    },
                },
            },
            select: {
                id: true,
                latitude: true,
                longitude: true,
            },
        });

        const candidates = pharmacies
            .map((pharmacy) => ({
                ...pharmacy,
                distanceKm: this.haversineKm(
                    Number(order.deliveryLatitude),
                    Number(order.deliveryLongitude),
                    Number(pharmacy.latitude),
                    Number(pharmacy.longitude),
                ),
            }))
            .filter((candidate) => candidate.distanceKm <= TRANSFER_RADIUS_KM)
            .sort(
                (a, b) =>
                    a.distanceKm - b.distanceKm ||
                    a.id.localeCompare(b.id),
            );

        let candidate:typeof candidates[number]|undefined;
        for(const potential of candidates){
            try { await requireFacilityVerification(tx,potential.id); candidate=potential;break; }
            catch(error){ if(!(error instanceof ConflictException))throw error; }
        }
        if (!candidate) {
            await this.orderState.transitionToNoPharmacyAvailable(tx, {
                orderId: order.id,
                actorUserId,
                requestId,
                reason: 'No eligible pharmacy remains for transfer',
                metadata: {
                    transferRadiusKm: TRANSFER_RADIUS_KM,
                },
            });
            await tx.pharmacyAssignment.updateMany({
                where: { id: current.id, status: 'ACTIVE' },
                data: { status: 'CANCELLED', cancelledAt: new Date() },
            });
            return tx.order.findUniqueOrThrow({
                where: { id: order.id },
                select: { id: true, status: true },
            });
        }

        const offeredAt = new Date();
        const expiredAt = new Date(
            offeredAt.getTime() +
                TRANSFER_OFFER_EXPIRATION_MINUTES * 60 * 1000,
        );

        return tx.pharmacyAssignment.create({
            data: {
                orderId: order.id,
                pharmacyId: candidate.id,
                status: 'OFFERED',
                offeredAt,
                expiredAt,
            },
        });
    }

    private async advanceTransferAfterOfferEnd(
        tx: Prisma.TransactionClient,
        orderId: string,
        actorUserId?: string,
        requestId?: string,
    ) {
        const order = await tx.order.findUnique({
            where: { id: orderId },
            select: {
                id: true,
                status: true,
                deliveryLatitude: true,
                deliveryLongitude: true,
            },
        });
        if (!order || order.status !== 'PHARMACY_REVIEWING') return;

        const pending = await tx.pharmacyAssignment.findFirst({
            where: { orderId, status: 'OFFERED' },
            select: { id: true },
        });
        if (pending) return;

        await this.offerNextEligiblePharmacy(
            tx,
            order,
            actorUserId,
            requestId,
        );
    }

    private haversineKm(
        latitude1: number,
        longitude1: number,
        latitude2: number,
        longitude2: number,
    ) {
        const earthRadiusKm = 6371.0088;
        const toRadians = (degrees: number) => (degrees * Math.PI) / 180;
        const dLatitude = toRadians(latitude2 - latitude1);
        const dLongitude = toRadians(longitude2 - longitude1);
        const a =
            Math.sin(dLatitude / 2) ** 2 +
            Math.cos(toRadians(latitude1)) *
                Math.cos(toRadians(latitude2)) *
                Math.sin(dLongitude / 2) ** 2;
        return 2 * earthRadiusKm * Math.asin(Math.sqrt(a));
    }

    private validateQuoteItems(
        orderItems: Array<{ id: string }>,
        quoteItems: PharmacyQuoteDto['items'],
    ) {
        if (
            !Array.isArray(quoteItems) ||
            quoteItems.length !== orderItems.length
        ) {
            throw new BadRequestException(
                'Every order item must be quoted exactly once',
            );
        }

        const orderItemIds = new Set(
            orderItems.map((item) => item.id),
        );
        const quotedIds = new Set<string>();

        for (const item of quoteItems) {
            if (!item || typeof item.available !== 'boolean' || typeof item.orderItemId !== 'string') {
                throw new BadRequestException('Invalid item availability');
            }
            if (quotedIds.has(item.orderItemId)) {
                throw new BadRequestException(
                    'Duplicate order item in pharmacy quote',
                );
            }

            if (!orderItemIds.has(item.orderItemId)) {
                throw new BadRequestException(
                    'Pharmacy quote contains an unknown order item',
                );
            }

            quotedIds.add(item.orderItemId);
        }
    }

    private async getOrderForResponse(tx: Prisma.TransactionClient, orderId: string) {
        const order = await tx.order.findUniqueOrThrow({
            where: { id: orderId }, include: this.customerOrderInclude,
        });
        return this.toOrderResponse(order);
    }

    private toOrderResponse(order: any) {
        return {
            id: order.id,
            status: order.status,
            customerId: order.customerId,
            pharmacyId: order.pharmacyId,
            pharmacy: order.pharmacy,
            requiresPrescription: order.requiresPrescription,
            prescription: order.prescription,
            stateHistory: order.stateHistory,
            deliveryAddress: order.deliveryAddress,
            deliveryLatitude: order.deliveryLatitude,
            deliveryLongitude: order.deliveryLongitude,
            items: order.items.map((item: { safetyReviews: Parameters<typeof publicSafetyReview>[0]; [key: string]: unknown }) => {
                const { safetyReviews, ...details } = item;
                const current = order.assignments?.find((assignment: { status: string }) => assignment.status === 'ACTIVE')
                    ?? order.assignments?.find((assignment: { status: string }) => assignment.status === 'COMPLETED');
                return { ...details, medicationSafety: publicSafetyReview(safetyReviews, current?.id) };
            }),
            assignments: order.assignments,
            medicineSubtotal: order.medicineSubtotal,
            deliveryFee: order.deliveryFee,
            totalAmount: order.totalAmount,
            currency: order.currency,
            currencyUnit: order.currencyUnit,
            pricingCurrencyUnit: order.pricingCurrencyUnit,
            pricingConfigurationVersion:
                order.pricingConfigurationVersion,
            pricingStrategy: order.pricingStrategy,
            pricingConfigurationRef:
                order.pricingConfigurationRef,
            pricingOriginPharmacyId:
                order.pricingOriginPharmacyId,
            pricingOriginLatitude:
                order.pricingOriginLatitude,
            pricingOriginLongitude:
                order.pricingOriginLongitude,
            pricingDistance:
                order.pricingDistance,
            pricingDistanceUnit:
                order.pricingDistanceUnit,
            pricingCalculatedAt:
                order.pricingCalculatedAt,
            pricingQuoteAt:
                order.pricingQuoteAt,
            pricingSupported:
                order.pricingSupported,
            createdAt: order.createdAt,
            updatedAt: order.updatedAt,
        };
    }
}
