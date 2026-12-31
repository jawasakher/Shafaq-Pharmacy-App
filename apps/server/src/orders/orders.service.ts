import {
    BadRequestException,
    ConflictException,
    Injectable,
    NotFoundException,
} from '@nestjs/common';
import { OrderStatus, Prisma } from '@prisma/client';
import { createHash } from 'node:crypto';

import { PrismaService } from '../prisma/prisma.service.js';
import { CreateOrderDto } from './dto/create-order.dto.js';
import { DeliveryPricingService } from './delivery-pricing.service.js';
import { PharmacyQuoteDto } from './dto/pharmacy-quote.dto.js';
import { OrderStateService } from './order-state.service.js';
import {
    TRANSFER_OFFER_EXPIRATION_MINUTES,
    TRANSFER_RADIUS_KM,
} from './transfer.config.js';

@Injectable()
export class OrdersService {
    constructor(
        private readonly prisma: PrismaService,
        private readonly deliveryPricing: DeliveryPricingService,
        private readonly orderState: OrderStateService,
    ) {}

    async createOrder(customerId: string, dto: CreateOrderDto, idempotencyKey: string | undefined) {
        if (typeof idempotencyKey !== 'string' || !/^[A-Za-z0-9._:-]{1,128}$/.test(idempotencyKey)) {
            throw new BadRequestException('A valid Idempotency-Key header is required');
        }
        if (dto.requiresPrescription !== undefined && typeof dto.requiresPrescription !== 'boolean') {
            throw new BadRequestException('requiresPrescription must be a boolean');
        }
        if (!dto.items?.length) throw new BadRequestException('Order must contain at least one medicine');
        if (dto.items.some(item => !item.medicineName?.trim() || !Number.isInteger(item.quantity) || item.quantity < 1)) {
            throw new BadRequestException('Order must contain valid medicine items');
        }
        const payload = {
            pharmacyId: dto.pharmacyId,
            deliveryAddress: dto.deliveryAddress?.trim(),
            deliveryLatitude: dto.deliveryLatitude,
            deliveryLongitude: dto.deliveryLongitude,
            items: dto.items.map(item => ({ medicineName: item.medicineName.trim(), quantity: item.quantity })),
            requiresPrescription: dto.requiresPrescription === true,
        };
        if (!payload.deliveryAddress ||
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
            const pharmacy = await tx.pharmacy.findUnique({
                where: { id: dto.pharmacyId }, select: { approvalStatus: true, operationalStatus: true },
            });
            if (!pharmacy) throw new NotFoundException('Pharmacy not found');
            if (pharmacy.approvalStatus !== 'APPROVED') throw new BadRequestException('Pharmacy is not approved');
            if (pharmacy.operationalStatus !== 'OPEN') throw new BadRequestException('Pharmacy is currently closed');
            const order = await tx.order.create({
                data: {
                    customerId, idempotencyKey, requestFingerprint: fingerprint,
                    pharmacyId: payload.pharmacyId,
                    status: 'PENDING',
                    deliveryAddress: payload.deliveryAddress,
                    deliveryLatitude: payload.deliveryLatitude,
                    deliveryLongitude: payload.deliveryLongitude,
                    requiresPrescription: payload.requiresPrescription,
                    items: { create: payload.items },
                    assignments: { create: { pharmacyId: payload.pharmacyId, status: 'OFFERED' } },
                },
                select: { id: true },
            });
            return this.getOrderForResponse(tx, order.id);
        });
    }

    private readonly customerOrderInclude = {
        items: true,
        pharmacy: { select: { id: true, name: true } },
        assignments: {
            orderBy: { createdAt: 'asc' },
            select: { id: true, pharmacyId: true, status: true, offeredAt: true, activatedAt: true,
                pharmacy: { select: { id: true, name: true } } },
        },
        prescription: { select: { status: true } },
        stateHistory: { orderBy: { timestamp: 'asc' }, select: { previousState: true, newState: true, timestamp: true } },
    } as const;

    async listCustomerOrders(customerId: string) {
        const orders = await this.prisma.order.findMany({
            where: { customerId }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
            include: this.customerOrderInclude,
        });
        return { items: orders.map(order => this.toOrderResponse(order)) };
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

    async advancePreparation(orderId: string, actorUserId: string, to: 'PHARMACY_PREPARING' | 'READY_FOR_PICKUP', requestId?: string) {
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
                order.payments.some(payment => ['UNKNOWN', 'REFUND_PENDING', 'REFUNDED', 'PARTIALLY_REFUNDED'].includes(payment.status))) {
                throw new ConflictException('Valid confirmed payment is required');
            }
            if ((order.requiresPrescription || order.prescription) && order.prescription?.status !== 'ACCEPTED') {
                throw new ConflictException('Accepted prescription is required');
            }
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

            await this.requireTransferMembership(
                tx,
                reference.pharmacyId,
                actorUserId,
            );

            // Serialize competing acceptances for the same order before reading
            // current assignment/order status. A stale competing offer must not
            // transfer responsibility again after another pharmacy won.
            await this.lockOrder(tx, reference.orderId);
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
        return this.prisma.pharmacyAssignment.findMany({
            where: {
                pharmacyId: { in: pharmacyIds },
                status: 'ACTIVE',
                order: { status: 'PHARMACY_REVIEWING' },
            },
            orderBy: [{ offeredAt: 'asc' }, { id: 'asc' }],
            select: {
                id: true, orderId: true, status: true,
                order: { select: { id: true, status: true, items: { select: {
                    id: true, medicineName: true, quantity: true, status: true, unitPrice: true,
                } } } },
            },
        });
    }

    async listPharmacyActiveOrders(actorUserId: string) {
        const pharmacyIds = await this.listMemberPharmacyIds(actorUserId);
        if (!pharmacyIds.length) return [];
        return this.prisma.pharmacyAssignment.findMany({
            where: { pharmacyId: { in: pharmacyIds }, status: 'ACTIVE',
                order: { status: { in: ['CUSTOMER_CONFIRMATION_PENDING', 'PAYMENT_PENDING', 'PAID', 'PHARMACY_PREPARING', 'READY_FOR_PICKUP', 'IN_DELIVERY'] } } },
            orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
            select: { id: true, orderId: true, status: true, order: { select: {
                id: true, status: true, totalAmount: true, currency: true, items: true,
                deliveries: { orderBy: { createdAt: 'desc' }, take: 1, select: { id: true, status: true } },
            } } },
        });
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
        return this.prisma.$transaction(async (tx) => {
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

            await this.requireTransferMembership(
                tx,
                assignment.pharmacyId,
                actorUserId,
            );

            await this.lockOrder(tx, assignment.orderId);
            if (assignment.status !== 'OFFERED') {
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

            const rejected = await tx.pharmacyAssignment.updateMany({
                where: { id: assignment.id, status: 'OFFERED' },
                data: { status: 'REJECTED', rejectedAt: new Date() },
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

            return tx.pharmacyAssignment.findUniqueOrThrow({
                where: { id: assignment.id },
            });
        });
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

            if ((order.requiresPrescription || order.prescription) && order.prescription?.status !== 'ACCEPTED') {
                throw new ConflictException('Prescription must be accepted before pricing');
            }

            if (await tx.pharmacyAssignment.findFirst({ where: { orderId, status: 'OFFERED' }, select: { id: true } })) {
                throw new ConflictException('Order has a pending pharmacy transfer');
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

                const totalPrice =
                    unitPrice.mul(orderItem.quantity);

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

            await tx.order.update({
                where: { id: order.id },
                data: {
                    medicineSubtotal,
                    deliveryFee:
                        pricing.deliveryFee,
                    totalAmount,
                    currency: pricing.currency,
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
        return this.requireTransferMembership(tx, pharmacyId, userId);
    }

    private async requireTransferMembership(
        tx: Prisma.TransactionClient,
        pharmacyId: string,
        userId: string,
    ) {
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

        const pharmacies = await tx.pharmacy.findMany({
            where: {
                approvalStatus: 'APPROVED',
                operationalStatus: 'OPEN',
                id: { notIn: [...excluded] },
                members: {
                    some: {
                        status: 'ACTIVE',
                        role: { in: ['OWNER', 'PHARMACIST'] },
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

        const candidate = candidates[0];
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
            !quoteItems ||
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
            items: order.items,
            assignments: order.assignments,
            medicineSubtotal: order.medicineSubtotal,
            deliveryFee: order.deliveryFee,
            totalAmount: order.totalAmount,
            currency: order.currency,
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
