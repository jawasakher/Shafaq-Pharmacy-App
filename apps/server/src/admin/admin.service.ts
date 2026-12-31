import {
  BadRequestException,
  ConflictException,
  HttpException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Prisma, type DriverApprovalStatus } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import { PharmacyService } from '../pharmacy/pharmacy.service.js';
type Db = Prisma.TransactionClient;
type Page = { page: number; limit: number };
type Approval = 'APPROVED' | 'REJECTED' | 'SUSPENDED';
const orderBy = [{ createdAt: 'desc' as const }, { id: 'asc' as const }];
const briefUser = { id: true, name: true, role: true } as const;
const briefPharmacy = {
  id: true,
  name: true,
  address: true,
  approvalStatus: true,
  operationalStatus: true,
  createdAt: true,
} as const;
const briefDriver = {
  id: true,
  approvalStatus: true,
  availability: true,
  createdAt: true,
  updatedAt: true,
  user: { select: briefUser },
} as const;

@Injectable()
export class AdminService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly pharmacies: PharmacyService,
  ) {}

  async getDashboardMetrics() {
    return this.read(async (tx) => {
      const [
        usersByRole,
        ordersByStatus,
        driversByAvailability,
        pharmaciesByApproval,
        consultationsByStatus,
      ] = await Promise.all([
        tx.user.groupBy({ by: ['role'], _count: { id: true } }),
        tx.order.groupBy({ by: ['status'], _count: { id: true } }),
        tx.driver.groupBy({ by: ['availability'], _count: { id: true } }),
        tx.pharmacy.groupBy({ by: ['approvalStatus'], _count: { id: true } }),
        tx.consultation.groupBy({ by: ['status'], _count: { id: true } }),
      ]);
      return {
        usersByRole: Object.fromEntries(
          usersByRole.map((u) => [u.role, u._count.id]),
        ),
        ordersByStatus: Object.fromEntries(
          ordersByStatus.map((o) => [o.status, o._count.id]),
        ),
        driversByAvailability: Object.fromEntries(
          driversByAvailability.map((d) => [d.availability, d._count.id]),
        ),
        pharmaciesByApproval: Object.fromEntries(
          pharmaciesByApproval.map((p) => [p.approvalStatus, p._count.id]),
        ),
        consultationsByStatus: Object.fromEntries(
          consultationsByStatus.map((c) => [c.status, c._count.id]),
        ),
      };
    });
  }
  private async paginated<T>(
    page: Page,
    work: (tx: Db, skip: number, take: number) => Promise<[T[], number]>,
  ) {
    return this.read(async (tx) => {
      const [items, total] = await work(
        tx,
        (page.page - 1) * page.limit,
        page.limit,
      );
      return {
        items,
        pagination: {
          ...page,
          total,
          totalPages: Math.ceil(total / page.limit),
        },
      };
    });
  }
  async getAuditLogs(page: Page) {
    return this.paginated(page, (tx, skip, take) =>
      Promise.all([
        tx.auditLog.findMany({
          select: {
            id: true,
            action: true,
            entityType: true,
            entityId: true,
            createdAt: true,
            requestId: true,
            actor: { select: briefUser },
          },
          orderBy,
          skip,
          take,
        }),
        tx.auditLog.count(),
      ]),
    );
  }
  async getTransfers(page: Page) {
    return this.paginated(page, (tx, skip, take) =>
      Promise.all([
        tx.pharmacyAssignment.findMany({
          select: {
            id: true,
            orderId: true,
            pharmacyId: true,
            status: true,
            offeredAt: true,
            activatedAt: true,
            transferredAt: true,
            rejectedAt: true,
            expiredAt: true,
            pharmacy: { select: { id: true, name: true } },
          },
          orderBy,
          skip,
          take,
        }),
        tx.pharmacyAssignment.count(),
      ]),
    );
  }
  async getDeliveries(page: Page) {
    return this.paginated(page, (tx, skip, take) =>
      Promise.all([
        tx.delivery.findMany({
          select: {
            id: true,
            orderId: true,
            driverId: true,
            status: true,
            startedAt: true,
            pickedUpAt: true,
            deliveredAt: true,
            completedAt: true,
            createdAt: true,
            updatedAt: true,
            driver: {
              select: {
                id: true,
                availability: true,
                currentLocation: { select: { recordedAt: true } },
              },
            },
          },
          orderBy,
          skip,
          take,
        }),
        tx.delivery.count(),
      ]),
    );
  }
  async getConsultations(page: Page) {
    return this.paginated(page, (tx, skip, take) =>
      Promise.all([
        tx.consultation.findMany({
          select: {
            id: true,
            status: true,
            createdAt: true,
            updatedAt: true,
            pharmacistId: true,
            pharmacyId: true,
            pharmacist: { select: { id: true, name: true } },
            pharmacy: { select: { id: true, name: true } },
          },
          orderBy,
          skip,
          take,
        }),
        tx.consultation.count(),
      ]),
    );
  }
  async getUsers(page: Page) {
    return this.paginated(page, (tx, skip, take) =>
      Promise.all([
        tx.user.findMany({
          select: { ...briefUser, createdAt: true },
          orderBy,
          skip,
          take,
        }),
        tx.user.count(),
      ]),
    );
  }
  async getOrders(page: Page) {
    return this.paginated(page, (tx, skip, take) =>
      Promise.all([
        tx.order.findMany({
          select: { id: true, status: true, createdAt: true, updatedAt: true },
          orderBy,
          skip,
          take,
        }),
        tx.order.count(),
      ]),
    );
  }
  async getPharmacies(page: Page) {
    return this.paginated(page, (tx, skip, take) =>
      Promise.all([
        tx.pharmacy.findMany({ select: briefPharmacy, orderBy, skip, take }),
        tx.pharmacy.count(),
      ]),
    );
  }
  async getDrivers(page: Page) {
    return this.paginated(page, (tx, skip, take) =>
      Promise.all([
        tx.driver.findMany({ select: briefDriver, orderBy, skip, take }),
        tx.driver.count(),
      ]),
    );
  }

  async changePharmacyApproval(id: string, next: Approval, actorId: string) {
    try {
      const current = await this.prisma.pharmacy.findUnique({
        where: { id },
        select: { approvalStatus: true },
      });
      if (!current) throw new NotFoundException('Pharmacy not found');
      if (next === 'APPROVED' && current.approvalStatus === 'PENDING_APPROVAL')
        return await this.pharmacies.approveApplication(id, actorId);
      if (next === 'APPROVED' && current.approvalStatus === 'SUSPENDED')
        return await this.pharmacies.restorePharmacy(id, actorId);
      if (next === 'REJECTED' && current.approvalStatus === 'PENDING_APPROVAL')
        return await this.pharmacies.rejectApplication(id, actorId);
      if (next === 'SUSPENDED' && current.approvalStatus === 'APPROVED')
        return await this.pharmacies.suspendPharmacy(id, actorId);
      throw new ConflictException('Invalid pharmacy approval transition');
    } catch (e) {
      if (e instanceof BadRequestException)
        throw new ConflictException('Invalid pharmacy approval transition');
      if (e instanceof HttpException) throw e;
      throw new ServiceUnavailableException(
        'Administration service unavailable',
      );
    }
  }
  async changeDriverApproval(id: string, next: Approval, actorId: string) {
    try {
      return await this.prisma.$transaction(async (tx) => {
        const current = await tx.driver.findUnique({
          where: { id },
          select: {
            id: true,
            userId: true,
            approvalStatus: true,
            availability: true,
            user: { select: { role: true } },
          },
        });
        if (!current) throw new NotFoundException('Driver not found');
        const allowed: Partial<Record<DriverApprovalStatus, Approval[]>> = {
          PENDING_APPROVAL: ['APPROVED', 'REJECTED'],
          APPROVED: ['SUSPENDED'],
          SUSPENDED: ['APPROVED'],
        };
        if (
          current.user.role !== 'DRIVER' ||
          !allowed[current.approvalStatus]?.includes(next)
        )
          throw new ConflictException('Invalid driver approval transition');
        // Do not change availability, revoke custody access or reassign a driver with unresolved delivery/cash obligations.
        if (
          current.availability === 'BUSY' ||
          (await tx.delivery.count({
            where: { driverId: id, status: { not: 'COMPLETED' } },
          }))
        )
          throw new ConflictException(
            'Resolve active delivery obligations before changing driver approval',
          );
        const updated = await tx.driver.updateMany({
          where: {
            id,
            approvalStatus: current.approvalStatus,
            availability: { not: 'BUSY' },
            user: { role: 'DRIVER' },
            deliveries: { none: { status: { not: 'COMPLETED' } } },
          },
          data: { approvalStatus: next, availability: 'OFFLINE' },
        });
        if (updated.count !== 1)
          throw new ConflictException('Driver approval changed concurrently');
        if (next !== 'APPROVED')
          await tx.authSession.updateMany({
            where: {
              userId: current.userId,
              type: 'INTERNAL',
              revokedAt: null,
            },
            data: { revokedAt: new Date() },
          });
        await tx.auditLog.create({
          data: {
            actorId,
            action: 'DRIVER_APPROVAL_CHANGED',
            entityType: 'Driver',
            entityId: id,
            metadata: { from: current.approvalStatus, to: next },
          },
        });
        return tx.driver.findUniqueOrThrow({
          where: { id },
          select: briefDriver,
        });
      });
    } catch (e) {
      if (e instanceof HttpException) throw e;
      if (
        e instanceof Prisma.PrismaClientKnownRequestError &&
        e.code === 'P2034'
      )
        throw new ConflictException('Driver approval changed concurrently');
      throw new ServiceUnavailableException(
        'Administration service unavailable',
      );
    }
  }
  private async read<T>(work: (tx: Db) => Promise<T>) {
    try {
      return await this.prisma.$transaction(work, {
        isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead,
      });
    } catch (e) {
      if (e instanceof HttpException) throw e;
      throw new ServiceUnavailableException(
        'Administration service unavailable',
      );
    }
  }
}
