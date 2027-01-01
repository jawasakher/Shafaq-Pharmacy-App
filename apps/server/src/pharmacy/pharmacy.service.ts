
import {
    BadRequestException,
    Injectable,
    ServiceUnavailableException,
    NotFoundException,
} from '@nestjs/common';

import { requireFacilityVerification } from '../verification/verification-policy.js';
import { PrismaService } from '../prisma/prisma.service.js';

export type PharmacyApplicationInput = {
    name: string;
    phone?: string;
    address: string;
    latitude: number;
    longitude: number;
};

export type PharmacyMemberInput = {
    userId: string;
};

@Injectable()
export class PharmacyService {
    constructor(private readonly prisma: PrismaService) {}

    async findAll() {
        try {
            return await this.prisma.pharmacy.findMany({
                where: {
                    approvalStatus: 'APPROVED',
                    operationalStatus: 'OPEN',
                },
                orderBy: {
                    name: 'asc',
                },
                select: {
                    id: true,
                    name: true,
                    phone: true,
                    address: true,
                    latitude: true,
                    longitude: true,
                    approvalStatus: true,
                    operationalStatus: true,
                },
            });
        } catch {
            throw new ServiceUnavailableException('Pharmacy directory unavailable');
        }
    }

    /** Public detail for a known approved pharmacy. CLOSED remains visible to a
     * stale draft so the client can refuse new orders; non-approved rows are hidden. */
    async findPublicById(pharmacyId: string) {
        let pharmacy;
        try {
            pharmacy = await this.prisma.pharmacy.findFirst({ where: { id: pharmacyId, approvalStatus: 'APPROVED' }, select: { id: true, name: true, phone: true, address: true, latitude: true, longitude: true, approvalStatus: true, operationalStatus: true } });
        } catch { throw new ServiceUnavailableException('Pharmacy directory unavailable'); }
        if (!pharmacy) throw new NotFoundException('Pharmacy not found');
        return pharmacy;
    }

    async listMyMemberships(userId: string, role: string) {
        if (role !== 'OWNER' && role !== 'PHARMACIST') return [];
        return this.prisma.pharmacyMember.findMany({
            where: { userId, role, status: 'ACTIVE', user: { role } },
            orderBy: { createdAt: 'asc' },
            select: { id: true, role: true, pharmacy: {
                select: { id: true, name: true, approvalStatus: true, operationalStatus: true },
            } },
        });
    }

    async listApplications() {
        return this.prisma.pharmacy.findMany({
            where: {
                approvalStatus: 'PENDING_APPROVAL',
            },
            orderBy: {
                createdAt: 'asc',
            },
            select: {
                id: true,
                name: true,
                phone: true,
                address: true,
                latitude: true,
                longitude: true,
                approvalStatus: true,
                operationalStatus: true,
                createdAt: true,
            },
        });
    }

    async listPharmacists(
        pharmacyId: string,
        actorUserId: string,
        actorRole: string,
    ) {
        await this.assertManagementAccess(
            pharmacyId,
            actorUserId,
            actorRole,
        );

        return this.prisma.pharmacyMember.findMany({
            where: {
                pharmacyId,
                role: 'PHARMACIST',
            },
            orderBy: { createdAt: 'asc' },
            select: {
                id: true,
                userId: true,
                role: true,
                status: true,
                createdAt: true,
                user: {
                    select: {
                        id: true,
                        phone: true,
                        name: true,
                        role: true,
                    },
                },
            },
        });
    }

    async addPharmacist(
        pharmacyId: string,
        userId: string,
        actorUserId: string,
        actorRole: string,
    ) {
        await this.assertManagementAccess(
            pharmacyId,
            actorUserId,
            actorRole,
        );

        const user = await this.prisma.user.findUnique({
            where: { id: userId },
            select: { id: true, role: true },
        });

        if (!user) {
            throw new NotFoundException('User not found');
        }

        if (user.role !== 'PHARMACIST') {
            throw new BadRequestException(
                'Only pharmacist users can be added to a pharmacy',
            );
        }

        const existing = await this.prisma.pharmacyMember.findUnique({
            where: {
                pharmacyId_userId: { pharmacyId, userId },
            },
            select: { id: true, role: true, status: true },
        });

        if (existing) {
            if (existing.role !== 'PHARMACIST') {
                throw new BadRequestException(
                    'The user is already an owner of this pharmacy',
                );
            }

            if (existing.status === 'ACTIVE') {
                throw new BadRequestException(
                    'User is already an active pharmacist',
                );
            }

            return this.prisma.pharmacyMember.update({
                where: { id: existing.id },
                data: { status: 'ACTIVE' },
                select: {
                    id: true,
                    pharmacyId: true,
                    userId: true,
                    role: true,
                    status: true,
                },
            });
        }

        return this.prisma.pharmacyMember.create({
            data: {
                pharmacyId,
                userId,
                role: 'PHARMACIST',
                status: 'ACTIVE',
            },
            select: {
                id: true,
                pharmacyId: true,
                userId: true,
                role: true,
                status: true,
            },
        });
    }

    async removePharmacist(
        pharmacyId: string,
        userId: string,
        actorUserId: string,
        actorRole: string,
    ) {
        await this.assertManagementAccess(
            pharmacyId,
            actorUserId,
            actorRole,
        );

        const membership = await this.prisma.pharmacyMember.findUnique({
            where: {
                pharmacyId_userId: { pharmacyId, userId },
            },
            select: { id: true, role: true, status: true },
        });

        if (!membership) {
            throw new NotFoundException('Pharmacy membership not found');
        }

        if (membership.role !== 'PHARMACIST') {
            throw new BadRequestException(
                'Owner membership requires a documented ownership transfer',
            );
        }

        if (membership.status === 'INACTIVE') {
            throw new BadRequestException(
                'Pharmacist membership is already inactive',
            );
        }

        return this.prisma.$transaction(async tx => {
            const changed = await tx.pharmacyMember.updateMany({
                where: { id: membership.id, status: 'ACTIVE', role: 'PHARMACIST' },
                data: { status: 'INACTIVE' },
            });
            if (changed.count !== 1) throw new BadRequestException('Pharmacist membership is already inactive');
            await tx.authSession.updateMany({
                where: { userId, type: 'INTERNAL', revokedAt: null },
                data: { revokedAt: new Date() },
            });
            return tx.pharmacyMember.findUniqueOrThrow({
                where: { id: membership.id },
                select: { id: true, pharmacyId: true, userId: true, role: true, status: true },
            });
        });
    }

    async approveApplication(pharmacyId: string, actorUserId: string) {
        return this.transitionApproval(
            pharmacyId,
            'PENDING_APPROVAL',
            'APPROVED',
            actorUserId,
        );
    }

    async rejectApplication(pharmacyId: string, actorUserId: string) {
        return this.transitionApproval(
            pharmacyId,
            'PENDING_APPROVAL',
            'REJECTED',
            actorUserId,
        );
    }

    async suspendPharmacy(pharmacyId: string, actorUserId: string) {
        return this.transitionApproval(
            pharmacyId,
            'APPROVED',
            'SUSPENDED',
            actorUserId,
        );
    }

    async restorePharmacy(pharmacyId: string, actorUserId: string) {
        return this.transitionApproval(pharmacyId, 'SUSPENDED', 'APPROVED', actorUserId);
    }

    async openPharmacy(
        pharmacyId: string,
        actorUserId: string,
        actorRole: 'OWNER' | 'ADMIN',
    ) {
        if (actorRole === 'OWNER') {
            await this.assertActiveOwner(
                pharmacyId,
                actorUserId,
            );
        }

        return this.prisma.$transaction(async tx => {
        const result = await tx.pharmacy.updateMany({
            where: {
                id: pharmacyId,
                approvalStatus: 'APPROVED',
                operationalStatus: 'CLOSED',
                ...(actorRole === 'OWNER' ? { members: { some: { userId: actorUserId, role: 'OWNER', status: 'ACTIVE', user: { role: 'OWNER' } } } } : {}),
            },
            data: {
                operationalStatus: 'OPEN',
            },
        });

        if (result.count === 0) {
            await this.assertPharmacyExists(pharmacyId);

            throw new BadRequestException(
                'Pharmacy cannot be opened from its current state',
            );
        }

        await requireFacilityVerification(tx,pharmacyId);
        await tx.auditLog.create({ data: { actorId: actorUserId, action: 'PHARMACY_OPERATION_CHANGED', entityType: 'Pharmacy', entityId: pharmacyId, metadata: { from: 'CLOSED', to: 'OPEN' } } });
        return tx.pharmacy.findUniqueOrThrow({
            where: {
                id: pharmacyId,
            },
            select: {
                id: true,
                name: true,
                approvalStatus: true,
                operationalStatus: true,
            },
        });
        });
    }

    async closePharmacy(
        pharmacyId: string,
        actorUserId: string,
        actorRole: 'OWNER' | 'ADMIN',
    ) {
        if (actorRole === 'OWNER') {
            await this.assertActiveOwner(
                pharmacyId,
                actorUserId,
            );
        }

        return this.prisma.$transaction(async tx => {
        const result = await tx.pharmacy.updateMany({
            where: {
                id: pharmacyId,
                operationalStatus: 'OPEN',
                ...(actorRole === 'OWNER' ? { members: { some: { userId: actorUserId, role: 'OWNER', status: 'ACTIVE', user: { role: 'OWNER' } } } } : {}),
            },
            data: {
                operationalStatus: 'CLOSED',
            },
        });

        if (result.count === 0) {
            await this.assertPharmacyExists(pharmacyId);

            throw new BadRequestException(
                'Pharmacy cannot be closed from its current state',
            );
        }

        await tx.auditLog.create({ data: { actorId: actorUserId, action: 'PHARMACY_OPERATION_CHANGED', entityType: 'Pharmacy', entityId: pharmacyId, metadata: { from: 'OPEN', to: 'CLOSED' } } });
        return tx.pharmacy.findUniqueOrThrow({
            where: {
                id: pharmacyId,
            },
            select: {
                id: true,
                name: true,
                approvalStatus: true,
                operationalStatus: true,
            },
        });
        });
    }

    private async transitionApproval(
        pharmacyId: string,
        expectedStatus:
            | 'PENDING_APPROVAL'
            | 'APPROVED'
            | 'SUSPENDED',
        nextStatus:
            | 'APPROVED'
            | 'REJECTED'
            | 'SUSPENDED',
        actorUserId: string,
    ) {
        return this.prisma.$transaction(async tx => {
            const result = await tx.pharmacy.updateMany({
                where: {
                    id: pharmacyId,
                    approvalStatus: expectedStatus,
                },
                data: {
                    approvalStatus: nextStatus,
                    ...(nextStatus === 'SUSPENDED' || expectedStatus === 'SUSPENDED'
                        ? {
                            operationalStatus: 'CLOSED',
                        }
                        : {}),
                },
            });

            if (result.count === 0) {
                const pharmacy =
                    await tx.pharmacy.findUnique({
                        where: {
                            id: pharmacyId,
                        },
                        select: {
                            id: true,
                            approvalStatus: true,
                        },
                    });

                if (!pharmacy) {
                    throw new NotFoundException(
                        'Pharmacy not found',
                    );
                }

                throw new BadRequestException(
                    `Invalid pharmacy approval transition from ${pharmacy.approvalStatus}`,
                );
            }

            if (nextStatus === 'SUSPENDED') {
                const members = await tx.pharmacyMember.findMany({ where: { pharmacyId, status: 'ACTIVE' }, select: { userId: true } });
                await tx.authSession.updateMany({
                    where: { userId: { in: members.map(member => member.userId) }, type: 'INTERNAL', revokedAt: null },
                    data: { revokedAt: new Date() },
                });
            }
            await tx.auditLog.create({ data: { actorId: actorUserId, action: 'PHARMACY_APPROVAL_CHANGED', entityType: 'Pharmacy', entityId: pharmacyId, metadata: { from: expectedStatus, to: nextStatus } } });
            return tx.pharmacy.findUniqueOrThrow({
                where: {
                    id: pharmacyId,
                },
                select: {
                    id: true,
                    name: true,
                    approvalStatus: true,
                    operationalStatus: true,
                },
            });
        });
    }

    async submitApplication(
        userId: string,
        input: PharmacyApplicationInput,
    ) {
        return this.prisma.$transaction(async (tx) => {
            const claimed = await tx.user.updateMany({ where: { id: userId, role: 'CUSTOMER' }, data: { role: 'OWNER' } });
            if (claimed.count !== 1) throw new BadRequestException('Only customer accounts may apply for ownership');
            // A customer token must never inherit privileged OWNER access.
            await tx.authSession.updateMany({
                where: { userId, type: 'CUSTOMER', revokedAt: null },
                data: { revokedAt: new Date() },
            });
            const pharmacy = await tx.pharmacy.create({
                data: {
                    name: input.name.trim(),
                    phone: input.phone?.trim() || null,
                    address: input.address.trim(),
                    latitude: input.latitude,
                    longitude: input.longitude,
                    approvalStatus: 'PENDING_APPROVAL',
                    operationalStatus: 'CLOSED',

                    members: {
                        create: {
                            userId,
                            role: 'OWNER',
                            status: 'ACTIVE',
                        },
                    },
                },

                select: {
                    id: true,
                    name: true,
                    phone: true,
                    address: true,
                    latitude: true,
                    longitude: true,
                    approvalStatus: true,
                    operationalStatus: true,

                    members: {
                        where: {
                            userId,
                            status: 'ACTIVE',
                        },
                        select: {
                            role: true,
                            status: true,
                        },
                    },
                },
            });


            return pharmacy;
        });
    }

    private async assertActiveOwner(
        pharmacyId: string,
        userId: string,
    ) {
        const membership =
            await this.prisma.pharmacyMember.findFirst({
                where: {
                    pharmacyId,
                    userId,
                    role: 'OWNER',
                    status: 'ACTIVE',
                },
                select: {
                    id: true,
                },
            });

        if (!membership) {
            throw new NotFoundException(
                'Pharmacy not found',
            );
        }
    }

    private async assertManagementAccess(
        pharmacyId: string,
        actorUserId: string,
        actorRole: string,
    ) {
        if (actorRole === 'ADMIN') {
            await this.assertPharmacyExists(pharmacyId);
            return;
        }

        await this.assertActiveOwner(pharmacyId, actorUserId);
    }

    private async assertPharmacyExists(
        pharmacyId: string,
    ) {
        const pharmacy =
            await this.prisma.pharmacy.findUnique({
                where: {
                    id: pharmacyId,
                },
                select: {
                    id: true,
                },
            });

        if (!pharmacy) {
            throw new NotFoundException(
                'Pharmacy not found',
            );
        }
    }
}
