import {
  BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException,
  HttpException, HttpStatus,
} from '@nestjs/common';
import { randomInt, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { Prisma, DeliveryStatus, OrderStatus } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import { requireMedicationSafety } from '../orders/medication-safety-gate.js';
import { requireVerifiedSettlement } from '../payments/settlement-gate.js';
import { UpdateLocationDto } from './dto/update-location.dto.js';

type Tx = Prisma.TransactionClient;
const SIX_MINUTES = 6 * 60_000;
const OFFER_MS = 15 * 60_000;
const driverSteps: Partial<Record<DeliveryStatus, DeliveryStatus>> = {
  DRIVER_ASSIGNED: 'GOING_TO_PHARMACY',
  GOING_TO_PHARMACY: 'ARRIVED_AT_PHARMACY',
  PICKED_UP: 'ON_THE_WAY',
  ON_THE_WAY: 'ARRIVING_SOON',
  ARRIVING_SOON: 'OTP_PENDING',
};

@Injectable()
export class DeliveryService {
  constructor(private readonly prisma: PrismaService) {}

  private async lockOrder(tx: Tx, orderId: string) {
    await tx.$queryRaw`SELECT id FROM "Order" WHERE id = ${orderId} FOR UPDATE`;
  }

  private async lockDelivery(tx: Tx, deliveryId: string) {
    await tx.$queryRaw`SELECT id FROM "Delivery" WHERE id = ${deliveryId} FOR UPDATE`;
  }

  private async approvedDriver(tx: Tx, userId: string, lock = false) {
    if (lock) await tx.$queryRaw`SELECT id FROM "Driver" WHERE "userId" = ${userId} FOR UPDATE`;
    const driver = await tx.driver.findUnique({ where: { userId } });
    if (!driver || driver.approvalStatus !== 'APPROVED') {
      throw new ForbiddenException('Driver account is not approved');
    }
    return driver;
  }

  private async scopedDelivery(tx: Tx, driverId: string, id: string) {
    const delivery = await tx.delivery.findFirst({ where: { id, driverId } });
    if (!delivery) throw new NotFoundException('Delivery not found');
    return delivery;
  }

  private async pharmacyOrder(tx: Tx, userId: string, orderId: string) {
    const order = await tx.order.findFirst({
      where: {
        id: orderId,
        assignments: { some: { status: 'ACTIVE', pharmacy: {
          approvalStatus: 'APPROVED', members: { some: { userId, status: 'ACTIVE' } },
        } } },
      },
      include: { assignments: { where: { status: 'ACTIVE' }, include: { pharmacy: true } } },
    });
    if (!order || order.assignments.length !== 1) throw new NotFoundException('Order not found');
    return order;
  }

  // A synthetic PAID record is useful to exercise the downstream state
  // machine, but may not silently overwrite pricing/currency evidence.
  private async paidSnapshot(tx: Tx, orderId: string) {
    const order = await tx.order.findUniqueOrThrow({ where: { id: orderId },
      select: { medicineSubtotal: true, deliveryFee: true, totalAmount: true, currency: true, currencyUnit: true, pricingCurrencyUnit: true, payments: {
        select: { status: true, paidAt: true, amount: true, currency: true, currencyUnit: true },
      } } });
    const paid = order.payments.filter(payment => payment.status === 'PAID');
    if (!order.medicineSubtotal || order.medicineSubtotal.lt(0) ||
        !order.deliveryFee || order.deliveryFee.lt(0) || !order.totalAmount ||
        !order.medicineSubtotal.plus(order.deliveryFee).eq(order.totalAmount) ||
        order.currency !== 'SYP' || order.currencyUnit !== 'NEW_LIRA' || order.pricingCurrencyUnit !== 'NEW_LIRA' || paid.length !== 1 || !paid[0]?.paidAt ||
        !paid[0].amount.eq(order.totalAmount) || paid[0].currency !== order.currency || paid[0].currencyUnit !== 'NEW_LIRA' ||
        order.payments.some(payment => ['UNKNOWN','REFUND_PENDING','REFUNDED','PARTIALLY_REFUNDED'].includes(payment.status))) {
      throw new ConflictException('Valid confirmed payment and pricing snapshot are required');
    }
    return { deliveryFee: order.deliveryFee, currency: order.currency, currencyUnit: order.currencyUnit };
  }

  private async recordState(tx: Tx, deliveryId: string, from: DeliveryStatus | null, to: DeliveryStatus, actorId: string) {
    await tx.deliveryStateHistory.create({
      data: { deliveryId, previousState: from, newState: to, actorId },
    });
  }

  private async transition(tx: Tx, deliveryId: string, from: DeliveryStatus, to: DeliveryStatus, actorId: string, extra: Prisma.DeliveryUpdateManyMutationInput = {}) {
    const result = await tx.delivery.updateMany({
      where: { id: deliveryId, status: from }, data: { ...extra, status: to },
    });
    if (result.count !== 1) throw new ConflictException('Invalid delivery transition');
    await this.recordState(tx, deliveryId, from, to, actorId);
    return tx.delivery.findUniqueOrThrow({ where: { id: deliveryId } });
  }

  private async orderTransition(tx: Tx, orderId: string, from: OrderStatus, to: OrderStatus, actorId: string) {
    const result = await tx.order.updateMany({ where: { id: orderId, status: from }, data: { status: to } });
    if (result.count !== 1) throw new ConflictException('Invalid order transition');
    await tx.orderStateHistory.create({ data: {
      orderId, previousState: from, newState: to, actorId, reason: 'Delivery workflow',
    } });
    const order = await tx.order.findUniqueOrThrow({where:{id:orderId},select:{customerId:true}});
    const statusText:Partial<Record<OrderStatus,string>>={IN_DELIVERY:'طلبك قيد التوصيل',DELIVERED:'تم التسليم',COMPLETED:'اكتمل الطلب'};
    await tx.notification.create({data:{userId:order.customerId,type:'ORDER_STATUS',title:'تحديث حالة الطلب',body:statusText[to] ?? 'تم تحديث حالة طلبك'}});
  }

  async getProfile(userId: string) {
    const driver = await this.approvedDriver(this.prisma, userId);
    return { id: driver.id, approvalStatus: driver.approvalStatus, availability: driver.availability };
  }

  async updateDriverLocation(userId: string, dto: UpdateLocationDto) {
    if (!dto || typeof dto.latitude !== 'number' || !Number.isFinite(dto.latitude) || Math.abs(dto.latitude) > 90 ||
        typeof dto.longitude !== 'number' || !Number.isFinite(dto.longitude) || Math.abs(dto.longitude) > 180 ||
        (dto.heading !== undefined && (!Number.isFinite(dto.heading) || dto.heading < 0 || dto.heading >= 360)) ||
        (dto.speed !== undefined && (!Number.isFinite(dto.speed) || dto.speed < 0 || dto.speed > 999))) {
      throw new BadRequestException('Invalid location');
    }
    return this.prisma.$transaction(async tx => {
      const driver = await this.approvedDriver(tx, userId, true);
      if (driver.availability === 'OFFLINE') throw new ConflictException('Driver is offline');
      const active = await tx.delivery.findFirst({ where: { driverId: driver.id, status: { not: 'COMPLETED' } }, select: { id: true } });
      const data = { driverId: driver.id, deliveryId: active?.id ?? null,
        latitude: dto.latitude, longitude: dto.longitude, heading: dto.heading, speed: dto.speed };
      const current = await tx.driverCurrentLocation.upsert({
        where: { driverId: driver.id }, create: data, update: { ...data, recordedAt: new Date() },
      });
      await tx.driverLocationHistory.create({ data });
      return current;
    });
  }

  async toggleAvailability(userId: string, availability: unknown) {
    if (availability !== 'OFFLINE' && availability !== 'AVAILABLE') throw new BadRequestException('Invalid availability');
    return this.prisma.$transaction(async tx => {
      const driver = await this.approvedDriver(tx, userId, true);
      const active = await tx.delivery.findFirst({ where: { driverId: driver.id, status: { not: 'COMPLETED' } }, select: { id: true } });
      if (active || driver.availability === 'BUSY') throw new ConflictException('Driver has an active delivery');
      return tx.driver.update({ where: { id: driver.id }, data: { availability },
        select: { id: true, approvalStatus: true, availability: true } });
    });
  }

  async dispatch(userId: string, orderId: string) {
    requireVerifiedSettlement();
    return this.prisma.$transaction(async tx => {
      await this.lockOrder(tx, orderId);
      const order = await this.pharmacyOrder(tx, userId, orderId);
      if (order.status !== 'READY_FOR_PICKUP') throw new ConflictException('Order is not ready for pickup');
      await this.paidSnapshot(tx,orderId);
      await requireMedicationSafety(tx, orderId, order.assignments[0]);
      const pharmacy = order.assignments[0].pharmacy;
      if (!pharmacy.address || order.deliveryFee === null) throw new ConflictException('Delivery pricing or pickup address missing');
      let delivery = await tx.delivery.findFirst({ where: { orderId, status: { not: 'COMPLETED' } } });
      if (!delivery) {
        delivery = await tx.delivery.create({ data: {
          orderId, status: 'SEARCHING_FOR_DRIVER', startedAt: new Date(),
          pickupAddress: pharmacy.address, pickupLatitude: pharmacy.latitude, pickupLongitude: pharmacy.longitude,
          dropoffAddress: order.deliveryAddress, dropoffLatitude: order.deliveryLatitude, dropoffLongitude: order.deliveryLongitude,
        } });
        await this.recordState(tx, delivery.id, null, 'SEARCHING_FOR_DRIVER', userId);
      } else {
        await this.lockDelivery(tx, delivery.id);
        delivery = await tx.delivery.findUniqueOrThrow({ where: { id: delivery.id } });
      }
      if (delivery.status !== 'SEARCHING_FOR_DRIVER' || delivery.driverId) throw new ConflictException('Delivery already assigned');
      const now = new Date();
      await tx.deliveryOffer.updateMany({ where: { deliveryId: delivery.id, status: 'OFFERED', expiresAt: { lte: now } }, data: { status: 'EXPIRED' } });
      const candidates = await tx.driver.findMany({
        where: { approvalStatus: 'APPROVED', availability: 'AVAILABLE',
          deliveries: { none: { status: { not: 'COMPLETED' } } },
          deliveryOffers: { none: { deliveryId: delivery.id, status: 'OFFERED' } } },
        select: { id: true },
      });
      await tx.deliveryOffer.createMany({ data: candidates.map(driver => ({
        deliveryId: delivery.id, driverId: driver.id, expiresAt: new Date(now.getTime() + OFFER_MS),
      })) });
      const offerCount = await tx.deliveryOffer.count({ where: { deliveryId: delivery.id, status: 'OFFERED' } });
      return { id: delivery.id, status: delivery.status, offerCount };
    });
  }

  async pharmacyStatus(userId: string, orderId: string) {
    await this.pharmacyOrder(this.prisma, userId, orderId);
    return this.prisma.delivery.findFirst({ where: { orderId }, orderBy: { createdAt: 'desc' }, select: { id: true, status: true } });
  }

  async pharmacyHandover(userId: string, orderId: string) {
    requireVerifiedSettlement();
    return this.prisma.$transaction(async tx => {
      await this.lockOrder(tx, orderId);
      const order = await this.pharmacyOrder(tx, userId, orderId);
      await this.paidSnapshot(tx, orderId);
      await requireMedicationSafety(tx, orderId, order.assignments[0]);
      const delivery = await tx.delivery.findFirst({ where: { orderId, status: 'ARRIVED_AT_PHARMACY' } });
      if (!delivery || order.status !== 'IN_DELIVERY') throw new ConflictException('Driver has not arrived');
      await this.lockDelivery(tx, delivery.id);
      const updated = await this.transition(tx, delivery.id, 'ARRIVED_AT_PHARMACY', 'HANDOVER_PENDING', userId);
      return { id: updated.id, status: updated.status };
    });
  }

  async listDeliveryOffers(userId: string) {
    const driver = await this.approvedDriver(this.prisma, userId);
    if (driver.availability !== 'AVAILABLE') return [];
    return this.prisma.deliveryOffer.findMany({
      where: { driverId: driver.id, status: 'OFFERED',
        expiresAt: { gt: new Date() }, delivery: { status: 'SEARCHING_FOR_DRIVER', driverId: null } },
      select: { id: true, deliveryId: true, status: true, expiresAt: true,
        delivery: { select: { pickupAddress: true, order: { select: { id: true } } } } },
      orderBy: { createdAt: 'desc' },
    });
  }

  async acceptDeliveryOffer(userId: string, offerId: string) {
    requireVerifiedSettlement();
    return this.prisma.$transaction(async tx => {
      const driver = await this.approvedDriver(tx, userId, true);
      if (driver.availability !== 'AVAILABLE') throw new ConflictException('Driver is not available');
      const reference = await tx.deliveryOffer.findFirst({ where: { id: offerId, driverId: driver.id }, select: { deliveryId: true } });
      if (!reference) throw new NotFoundException('Delivery offer not found');
      const initial = await tx.delivery.findUniqueOrThrow({ where: { id: reference.deliveryId }, select: { orderId: true } });
      await this.lockOrder(tx, initial.orderId);
      await this.lockDelivery(tx, reference.deliveryId);
      const offer = await tx.deliveryOffer.findFirst({ where: { id: offerId, driverId: driver.id, status: 'OFFERED', expiresAt: { gt: new Date() } } });
      if (!offer) throw new ConflictException('Delivery offer is no longer available');
      const delivery = await tx.delivery.findUniqueOrThrow({ where: { id: offer.deliveryId } });
      if (delivery.status !== 'SEARCHING_FOR_DRIVER' || delivery.driverId) throw new ConflictException('Delivery already assigned');
      await this.paidSnapshot(tx,delivery.orderId);
      if (await tx.delivery.count({ where: { driverId: driver.id, status: { not: 'COMPLETED' } } })) throw new ConflictException('Driver already has a delivery');
      await tx.deliveryOffer.update({ where: { id: offer.id }, data: { status: 'ACCEPTED', acceptedAt: new Date() } });
      await tx.deliveryOffer.updateMany({ where: { deliveryId: delivery.id, status: 'OFFERED', id: { not: offer.id } }, data: { status: 'CANCELLED' } });
      await tx.delivery.update({ where: { id: delivery.id }, data: { driverId: driver.id } });
      const updated = await this.transition(tx, delivery.id, 'SEARCHING_FOR_DRIVER', 'DRIVER_ASSIGNED', userId);
      await tx.driver.update({ where: { id: driver.id }, data: { availability: 'BUSY' } });
      await this.orderTransition(tx, delivery.orderId, 'READY_FOR_PICKUP', 'IN_DELIVERY', userId);
      return updated;
    });
  }

  async activeDelivery(userId: string) {
    const driver = await this.approvedDriver(this.prisma, userId);
    return this.prisma.delivery.findFirst({ where: { driverId: driver.id, status: { not: 'COMPLETED' } },
      include: { order: { select: { id: true, deliveryFee: true, currency: true, currencyUnit: true, pricingCurrencyUnit: true } }, cashCollection: true } });
  }

  async history(userId: string) {
    const driver = await this.approvedDriver(this.prisma, userId);
    return this.prisma.delivery.findMany({ where: { driverId: driver.id, status: 'COMPLETED' },
      select: { id: true, orderId: true, status: true, completedAt: true },
      orderBy: { completedAt: 'desc' }, take: 100 });
  }

  async advance(userId: string, deliveryId: string, target: unknown) {
    requireVerifiedSettlement();
    return this.prisma.$transaction(async tx => {
      const driver = await this.approvedDriver(tx, userId, true);
      await this.lockDelivery(tx, deliveryId);
      const delivery = await this.scopedDelivery(tx, driver.id, deliveryId);
      const next = driverSteps[delivery.status];
      if (!next || next !== target) throw new ConflictException('Invalid delivery transition');
      return this.transition(tx, deliveryId, delivery.status, next, userId);
    });
  }

  async pickupDelivery(userId: string, deliveryId: string) {
    requireVerifiedSettlement();
    return this.prisma.$transaction(async tx => {
      const driver = await this.approvedDriver(tx, userId, true);
      const preliminary = await this.scopedDelivery(tx, driver.id, deliveryId);
      await this.lockOrder(tx, preliminary.orderId);
      await this.lockDelivery(tx, deliveryId);
      const delivery = await this.scopedDelivery(tx, driver.id, deliveryId);
      if (delivery.status !== 'HANDOVER_PENDING') throw new ConflictException('Invalid delivery transition');
      await this.paidSnapshot(tx, delivery.orderId);
      const assignment = await tx.pharmacyAssignment.findFirst({ where: { orderId: delivery.orderId, status: 'ACTIVE' }, select: { id: true, pharmacyId: true } });
      if (!assignment) throw new ConflictException('Order has no active pharmacy assignment');
      await requireMedicationSafety(tx, delivery.orderId, assignment);
      return this.transition(tx, deliveryId, 'HANDOVER_PENDING', 'PICKED_UP', userId, { pickedUpAt: new Date() });
    });
  }

  async customerTracking(userId: string, orderId: string) {
    const order = await this.prisma.order.findFirst({ where: { id: orderId, customerId: userId }, select: { id: true, status: true } });
    if (!order) throw new NotFoundException('Order not found');
    const delivery = await this.prisma.delivery.findFirst({ where: { orderId }, orderBy: { createdAt: 'desc' },
      select: { id: true, status: true, updatedAt: true, currentLocations: { orderBy: { recordedAt: 'desc' }, take: 1,
        select: { latitude: true, longitude: true, recordedAt: true } } } });
    return { order, delivery: delivery ? { ...delivery, currentLocations: ['ON_THE_WAY', 'ARRIVING_SOON', 'OTP_PENDING'].includes(delivery.status) ? delivery.currentLocations : [] } : null };
  }

  async issueOtp(userId: string, deliveryId: string) {
    requireVerifiedSettlement();
    return this.prisma.$transaction(async tx => {
      await this.lockDelivery(tx, deliveryId);
      const delivery = await tx.delivery.findFirst({ where: { id: deliveryId, order: { customerId: userId } } });
      if (!delivery) throw new NotFoundException('Delivery not found');
      if (delivery.status !== 'OTP_PENDING') throw new ConflictException('Delivery is not awaiting OTP');
      const since = new Date(Date.now() - 15 * 60_000);
      if (await tx.deliveryOtp.count({ where: { deliveryId, createdAt: { gte: since } } }) >= 3)
        throw new HttpException('OTP request limit exceeded', HttpStatus.TOO_MANY_REQUESTS);
      await tx.deliveryOtp.updateMany({ where: { deliveryId, status: 'ACTIVE' }, data: { status: 'REVOKED', revokedAt: new Date() } });
      const otp = randomInt(0, 1_000_000).toString().padStart(6, '0');
      const salt = randomBytes(16).toString('hex');
      const otpHash = salt + ':' + scryptSync(otp, salt, 32).toString('hex');
      const expiresAt = new Date(Date.now() + SIX_MINUTES);
      await tx.deliveryOtp.create({ data: { deliveryId, otpHash, expiresAt } });
      // Only the authenticated owning customer receives the ephemeral code.
      return { otp, expiresAt };
    });
  }

  async verifyOtp(userId: string, deliveryId: string, otp: unknown) {
    requireVerifiedSettlement();
    if (typeof otp !== 'string' || !/^\d{6}$/.test(otp)) throw new BadRequestException('Invalid OTP');
    const result = await this.prisma.$transaction(async tx => {
      const driver = await this.approvedDriver(tx, userId, true);
      const preliminary = await this.scopedDelivery(tx, driver.id, deliveryId);
      await this.lockOrder(tx, preliminary.orderId);
      await this.lockDelivery(tx, deliveryId);
      const delivery = await this.scopedDelivery(tx, driver.id, deliveryId);
      if (delivery.status !== 'OTP_PENDING') throw new ConflictException('Delivery is not awaiting OTP');
      const challenge = await tx.deliveryOtp.findFirst({ where: { deliveryId, status: 'ACTIVE' }, orderBy: { createdAt: 'desc' } });
      if (!challenge || challenge.attemptCount >= challenge.maxAttempts) return null;
      if (challenge.expiresAt <= new Date()) {
        await tx.deliveryOtp.update({ where: { id: challenge.id }, data: { status: 'EXPIRED' } });
        return null;
      }
      const [salt, digest] = challenge.otpHash.split(':');
      const expected = Buffer.from(digest ?? '', 'hex');
      const matches = expected.length === 32 && timingSafeEqual(expected, scryptSync(otp, salt, 32));
      if (!matches) {
        await tx.deliveryOtp.update({ where: { id: challenge.id }, data: {
          attemptCount: { increment: 1 }, ...(challenge.attemptCount + 1 >= challenge.maxAttempts ? { status: 'LOCKED' } : {}),
        } });
        return null;
      }
      const order = await this.paidSnapshot(tx,delivery.orderId);
      await tx.deliveryOtp.update({ where: { id: challenge.id }, data: { status: 'CONSUMED', consumedAt: new Date() } });
      await this.transition(tx, deliveryId, 'OTP_PENDING', 'DELIVERED', userId, { deliveredAt: new Date() });
      await this.orderTransition(tx, delivery.orderId, 'IN_DELIVERY', 'DELIVERED', userId);
      await tx.cashCollection.create({ data: { deliveryId, expectedAmount: order.deliveryFee, currency: order.currency, currencyUnit: order.currencyUnit,
        status: order.deliveryFee.eq(0) ? 'NOT_DUE' : 'DUE' } });
      return this.transition(tx, deliveryId, 'DELIVERED', 'CASH_PENDING', userId);
    });
    if (!result) throw new BadRequestException('Invalid or expired OTP');
    return result;
  }

  async reportException(userId: string, deliveryId: string, reason: unknown) {
    if (reason !== 'UNABLE_TO_COMPLETE') throw new BadRequestException('Invalid exception reason');
    return this.prisma.$transaction(async tx => {
      const driver = await this.approvedDriver(tx, userId, true);
      await this.lockDelivery(tx, deliveryId);
      const delivery = await this.scopedDelivery(tx, driver.id, deliveryId);
      if (!['DRIVER_ASSIGNED','GOING_TO_PHARMACY','ARRIVED_AT_PHARMACY','HANDOVER_PENDING',
        'PICKED_UP','ON_THE_WAY','ARRIVING_SOON','OTP_PENDING'].includes(delivery.status))
        throw new ConflictException('Exception reporting is unavailable');
      const currentCustodian = ['DRIVER_ASSIGNED','GOING_TO_PHARMACY','ARRIVED_AT_PHARMACY','HANDOVER_PENDING'].includes(delivery.status) ? 'PHARMACY' : 'DRIVER';
      await tx.deliveryException.create({data:{ deliveryId, driverId:driver.id, reason, currentCustodian }});
      await tx.deliveryOtp.updateMany({where:{deliveryId,status:'ACTIVE'},data:{status:'REVOKED',revokedAt:new Date()}});
      return this.transition(tx, deliveryId, delivery.status, 'EXCEPTION', userId);
    });
  }

  async reportCashException(userId: string, deliveryId: string, receivedAmount: unknown, currencyUnit?: unknown) {
    requireVerifiedSettlement();
    if (currencyUnit !== 'NEW_LIRA') throw new BadRequestException('New Syrian lira cash acknowledgement required');
    if (typeof receivedAmount !== 'number' || !Number.isFinite(receivedAmount) || receivedAmount < 0 ||
        Math.round(receivedAmount * 100) / 100 !== receivedAmount) throw new BadRequestException('Invalid received amount');
    return this.prisma.$transaction(async tx => {
      const driver = await this.approvedDriver(tx, userId, true);
      const preliminary = await this.scopedDelivery(tx,driver.id,deliveryId);
      await this.lockOrder(tx,preliminary.orderId);
      await this.lockDelivery(tx, deliveryId);
      const delivery = await this.scopedDelivery(tx, driver.id, deliveryId);
      const cash = await tx.cashCollection.findUnique({where:{deliveryId}});
      const pricing = await this.paidSnapshot(tx,delivery.orderId);
      if (cash && (!cash.expectedAmount.eq(pricing.deliveryFee) || cash.currency !== pricing.currency || cash.currencyUnit !== pricing.currencyUnit)) throw new ConflictException('Cash pricing snapshot mismatch');
      if (delivery.status !== 'CASH_PENDING' || !cash || cash.status !== 'DUE')
        throw new ConflictException('Cash resolution is unavailable');
      if (cash.expectedAmount.eq(receivedAmount) || cash.expectedAmount.lt(receivedAmount))
        throw new BadRequestException('Cash exception requires an unpaid or partial amount');
      const status = receivedAmount === 0 ? 'UNPAID' : 'PARTIALLY_PAID';
      await tx.cashCollection.update({where:{deliveryId},data:{status,receivedAmount,verifiedByUserId:userId,
        verificationMethod:'DRIVER_REPORTED_EXCEPTION',reason:status}});
      await tx.deliveryException.create({data:{deliveryId,driverId:driver.id,reason:status,currentCustodian:'OTHER'}});
      return this.transition(tx,deliveryId,'CASH_PENDING','EXCEPTION',userId);
    });
  }

  async completeDelivery(userId: string, deliveryId: string, receivedAmount: unknown, currencyUnit?: unknown) {
    requireVerifiedSettlement();
    if (currencyUnit !== 'NEW_LIRA') throw new BadRequestException('New Syrian lira cash acknowledgement required');
    return this.prisma.$transaction(async tx => {
      const driver = await this.approvedDriver(tx, userId, true);
      const preliminary = await this.scopedDelivery(tx, driver.id, deliveryId);
      await this.lockOrder(tx, preliminary.orderId);
      await this.lockDelivery(tx, deliveryId);
      const delivery = await this.scopedDelivery(tx, driver.id, deliveryId);
      const cash = await tx.cashCollection.findUnique({ where: { deliveryId } });
      const pricing = await this.paidSnapshot(tx,delivery.orderId);
      if (cash && (!cash.expectedAmount.eq(pricing.deliveryFee) || cash.currency !== pricing.currency || cash.currencyUnit !== pricing.currencyUnit)) throw new ConflictException('Cash pricing snapshot mismatch');
      if (delivery.status !== 'CASH_PENDING' || !cash || !['DUE', 'NOT_DUE'].includes(cash.status))
        throw new ConflictException('Cash resolution is unavailable');
      if (typeof receivedAmount !== 'number' || !Number.isFinite(receivedAmount) || receivedAmount < 0 ||
          !cash.expectedAmount.eq(receivedAmount))
        throw new BadRequestException('Cash must equal the recorded delivery fee');
      await tx.cashCollection.update({ where: { deliveryId }, data: {
        status: cash.expectedAmount.eq(0) ? 'NOT_DUE' : 'RECEIVED', receivedAmount,
        receivedAt: new Date(), verifiedByUserId: userId, verificationMethod: 'DRIVER_CONFIRMATION',
      } });
      const completed = await this.transition(tx, deliveryId, 'CASH_PENDING', 'COMPLETED', userId, { completedAt: new Date() });
      await this.orderTransition(tx, delivery.orderId, 'DELIVERED', 'COMPLETED', userId);
      await tx.driver.update({ where: { id: driver.id }, data: { availability: 'AVAILABLE' } });
      return completed;
    });
  }
}
