import { ConflictException, Injectable } from '@nestjs/common';
import { Prisma, OrderStatus } from '@prisma/client';

// SRS 03-state-transition-matrix §5: no ad-hoc transition is permitted.
const allowedTransitions: Partial<Record<OrderStatus, readonly OrderStatus[]>> = {
    PENDING: ['PHARMACY_REVIEWING'],
    PHARMACY_REVIEWING: ['PHARMACY_CONFIRMED', 'NO_PHARMACY_AVAILABLE'],
    PHARMACY_CONFIRMED: ['CUSTOMER_CONFIRMATION_PENDING'],
    CUSTOMER_CONFIRMATION_PENDING: ['PAYMENT_PENDING', 'CLOSED'],
    PAYMENT_PENDING: ['PAID'],
    PAID: ['PHARMACY_PREPARING'],
    PHARMACY_PREPARING: ['READY_FOR_PICKUP'],
    READY_FOR_PICKUP: ['IN_DELIVERY'],
    IN_DELIVERY: ['DELIVERED'],
    DELIVERED: ['COMPLETED'],
};

@Injectable()
export class OrderStateService {
    async transition(
        tx: Prisma.TransactionClient,
        input: {
            orderId: string;
            from: OrderStatus;
            to: OrderStatus;
            actorUserId?: string;
            reason?: string;
            requestId?: string;
            metadata?: Prisma.InputJsonValue;
        },
    ) {
        if (!allowedTransitions[input.from]?.includes(input.to)) {
            throw new ConflictException('Order transition is not permitted by the state machine');
        }
        const updated = await tx.order.updateMany({
            where: {
                id: input.orderId,
                status: input.from,
            },
            data: {
                status: input.to,
            },
        });

        if (updated.count !== 1) {
            throw new ConflictException(
                `Order cannot transition from ${input.from} to ${input.to}`,
            );
        }

        await tx.orderStateHistory.create({
            data: {
                orderId: input.orderId,
                previousState: input.from,
                newState: input.to,
                actorId: input.actorUserId,
                reason: input.reason,
                requestId: input.requestId,
                metadata: input.metadata,
            },
        });
    }
    async transitionToNoPharmacyAvailable(
        tx: Prisma.TransactionClient,
        input: {
            orderId: string;
            actorUserId?: string;
            reason?: string;
            requestId?: string;
            metadata?: Prisma.InputJsonValue;
        },
    ) {
        return this.transition(tx, {
            orderId: input.orderId,
            from: 'PHARMACY_REVIEWING',
            to: 'NO_PHARMACY_AVAILABLE',
            actorUserId: input.actorUserId,
            reason: input.reason,
            requestId: input.requestId,
            metadata: input.metadata,
        });
    }

}
