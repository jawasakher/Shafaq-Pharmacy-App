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

const customerStatusMessages: Partial<Record<OrderStatus, string>> = {
    PHARMACY_REVIEWING: 'طلبك الآن قيد المراجعة',
    NO_PHARMACY_AVAILABLE: 'تعذر إيجاد صيدلية متاحة لطلبك',
    CUSTOMER_CONFIRMATION_PENDING: 'يوجد تحديث يحتاج مراجعتك في صفحة الطلبات',
    PAYMENT_PENDING: 'تم تسجيل موافقتك على عرض السعر',
    CLOSED: 'تم إغلاق طلبك',
    PAID: 'تم تأكيد الدفع لطلبك',
    PHARMACY_PREPARING: 'بدأ تجهيز طلبك',
    READY_FOR_PICKUP: 'طلبك جاهز للاستلام من الصيدلية',
    IN_DELIVERY: 'طلبك قيد التوصيل',
    DELIVERED: 'تم تسليم طلبك',
    COMPLETED: 'اكتمل طلبك',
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
        // Only a successful state mutation creates a user-facing notification.
        // No medicine, patient details, coordinates, reference or amount is included.
        const body = customerStatusMessages[input.to];
        if (body) {
            const order = await tx.order.findUniqueOrThrow({ where: { id: input.orderId }, select: { customerId: true } });
            await tx.notification.create({ data: {
                userId: order.customerId, title: 'تحديث حالة طلبك', body, type: 'ORDER_STATUS',
            } });
        }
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
