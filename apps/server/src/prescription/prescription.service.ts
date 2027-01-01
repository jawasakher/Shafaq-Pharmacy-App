import {
    BadRequestException,
    ConflictException,
    ForbiddenException,
    Inject,
    Injectable,
    NotFoundException,
} from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { createHash } from 'node:crypto';
import { requireProfessionalVerification } from '../verification/verification-policy.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { ReviewPrescriptionDto } from './dto/review-prescription.dto.js';
import {
    PRIVATE_STORAGE,
    type PrivateStoragePort,
} from './storage/private-storage.port.js';

const ALLOWED_MIME_TYPES = new Set([
    'image/jpeg',
    'image/png',
    'image/webp',
]);

const MIME_EXTENSIONS: Record<string, string> = {
    'image/jpeg': '.jpg',
    'image/png': '.png',
    'image/webp': '.webp',
};

type UploadedFile = {
    buffer: Buffer;
    originalname: string;
    mimetype: string;
    size: number;
};

@Injectable()
export class PrescriptionService {
    constructor(
        private readonly prisma: PrismaService,
        @Inject(PRIVATE_STORAGE)
        private readonly storage: PrivateStoragePort,
    ) {}

    async upload(
        orderId: string,
        customerId: string,
        file: UploadedFile | undefined,
    ) {
        this.validateFile(file);

        const order = await this.prisma.order.findUnique({
            where: { id: orderId },
            select: {
                id: true,
                customerId: true,
                status: true,
                prescription: { select: { id: true } },
            },
        });

        if (!order) throw new NotFoundException('Order not found');
        if (order.customerId !== customerId) {
            throw new BadRequestException('Order does not belong to the customer');
        }
        let stored: { storageKey: string; sizeBytes: number } | undefined;
        try {
            return await this.prisma.$transaction(async (tx) => {
                await this.lockOrder(tx, orderId);
                const current = await tx.order.findUnique({
                    where: { id: orderId },
                    select: { customerId: true, status: true, prescription: { include: {
                        versions: { orderBy: { version: 'desc' }, take: 1 },
                    } } },
                });
                if (!current || current.customerId !== customerId) throw new NotFoundException('Order not found');
                if (current.prescription) {
                    const existing = current.prescription.versions[0];
                    // A retry after a lost response must not create another version or silently
                    // claim that a different image was attached. Compare bytes on the server.
                    if (existing?.version === 1 && existing.mimeType === file.mimetype &&
                        existing.sizeBytes === file.buffer.byteLength &&
                        (existing.contentSha256 === null || this.digest(file.buffer) === existing.contentSha256) &&
                        (await this.storage.read(existing.storageKey)).equals(file.buffer)) {
                        return this.toResponse(current.prescription);
                    }
                    throw new ConflictException('Prescription already exists for this order; use reupload after a reupload request');
                }
                this.assertOrderReviewable(current.status);
                stored = await this.storage.put({ bytes: file.buffer, extension: MIME_EXTENSIONS[file.mimetype] });
                const prescription = await tx.prescription.create({
                    data: {
                        orderId,
                        status: 'UPLOADED',
                        versions: {
                            create: {
                                version: 1,
                                storageKey: stored.storageKey,
                                originalFileName: this.safeOriginalFileName(file.originalname),
                                mimeType: file.mimetype,
                                sizeBytes: stored.sizeBytes,
                                contentSha256: this.digest(file.buffer),
                                uploadedByUserId: customerId,
                                status: 'UPLOADED',
                            },
                        },
                    },
                    include: { versions: { orderBy: { version: 'desc' }, take: 1 } },
                });
                return this.toResponse(prescription);
            });
        } catch (error) {
            if (stored) await this.cleanupUnreferencedUpload(stored.storageKey);
            throw error;
        }
    }

    async reupload(
        prescriptionId: string,
        customerId: string,
        file: UploadedFile | undefined,
    ) {
        this.validateFile(file);

        const prescription = await this.prisma.prescription.findUnique({
            where: { id: prescriptionId },
            include: {
                order: { select: { customerId: true, status: true } },
                versions: {
                    orderBy: { version: 'desc' },
                    take: 1,
                },
            },
        });

        if (!prescription) throw new NotFoundException('Prescription not found');
        if (prescription.order.customerId !== customerId) {
            throw new BadRequestException('Prescription does not belong to the customer');
        }
        this.assertOrderReviewable(prescription.order.status);
        if (prescription.status !== 'REUPLOAD_REQUIRED') {
            throw new ConflictException('Prescription is not awaiting reupload');
        }

        const latest = prescription.versions[0];
        if (!latest) throw new ConflictException('Prescription has no previous version');

        const stored = await this.storage.put({
            bytes: file.buffer,
            extension: MIME_EXTENSIONS[file.mimetype],
        });

        try {
            return await this.prisma.$transaction(async (tx) => {
                await this.lockOrder(tx, prescription.orderId);
                const current = await tx.prescription.findUnique({ where: { id: prescriptionId }, include: {
                    order: { select: { customerId: true, status: true } },
                    versions: { orderBy: { version: 'desc' }, take: 1 },
                } });
                if (!current || current.order.customerId !== customerId) throw new NotFoundException('Prescription not found');
                this.assertOrderReviewable(current.order.status);
                if (current.status !== 'REUPLOAD_REQUIRED' || current.versions[0]?.id !== latest.id) {
                    throw new ConflictException('Prescription version has changed');
                }
                const updated = await tx.prescription.update({
                    where: { id: prescriptionId },
                    data: {
                        status: 'UPLOADED',
                        versions: {
                            create: {
                                version: latest.version + 1,
                                storageKey: stored.storageKey,
                                originalFileName: this.safeOriginalFileName(file.originalname),
                                mimeType: file.mimetype,
                                sizeBytes: stored.sizeBytes,
                                contentSha256: this.digest(file.buffer),
                                uploadedByUserId: customerId,
                                status: 'UPLOADED',
                            },
                        },
                    },
                    include: {
                        versions: {
                            orderBy: { version: 'desc' },
                            take: 1,
                        },
                    },
                });

                return this.toResponse(updated);
            });
        } catch (error) {
            await this.cleanupUnreferencedUpload(stored.storageKey);
            throw error;
        }
    }

    async getForOrder(
        orderId: string,
        actorUserId: string,
        actorRole: string,
        baseUrl: string,
    ) {
        const prescription = await this.prisma.prescription.findUnique({
            where: { orderId },
            include: {
                order: {
                    select: {
                        customerId: true,
                        assignments: {
                            where: { status: 'ACTIVE' },
                            select: { id: true, pharmacyId: true },
                            take: 1,
                        },
                    },
                },
                versions: {
                    orderBy: { version: 'desc' },
                    take: 1,
                },
            },
        });

        if (!prescription) throw new NotFoundException('Prescription not found');

        await this.assertReadAccess(
            prescription.order,
            actorUserId,
            actorRole,
        );

        const latest = prescription.versions[0];

        const currentAssignment = prescription.order.assignments[0]?.id;
        const requiresReassessment = prescription.status === 'ACCEPTED' && currentAssignment &&
            latest?.reviewedAssignmentId !== currentAssignment;
        return {
            ...this.toResponse(prescription),
            ...(requiresReassessment ? { status: 'UNDER_REVIEW' } : {}),
            downloadUrl: latest
                ? this.createSignedUrl(latest.storageKey, actorUserId, baseUrl)
                : null,
        };
    }

    async review(
        prescriptionId: string,
        actorUserId: string,
        actorRole: string,
        dto: ReviewPrescriptionDto,
    ) {
        if (actorRole !== 'PHARMACIST') {
            throw new ForbiddenException('Only the responsible pharmacist may review prescriptions');
        }
        if (!['ACCEPT', 'REUPLOAD'].includes(dto.decision)) {
            throw new BadRequestException('Invalid review decision');
        }
        if (dto.decision === 'REUPLOAD' && !dto.rejectionReason?.trim()) {
            throw new BadRequestException('Rejection reason is required when reupload is requested');
        }
        const initial = await this.prisma.prescription.findUnique({ where: { id: prescriptionId }, select: { orderId: true } });
        if (!initial) throw new NotFoundException('Prescription not found');
        return this.prisma.$transaction(async (tx) => {
            await this.lockOrder(tx, initial.orderId);
            const prescription = await tx.prescription.findUnique({
                where: { id: prescriptionId },
                include: {
                    order: {
                        select: {
                            customerId: true, status: true,
                            assignments: {
                                where: { status: 'ACTIVE' }, select: { id: true, pharmacyId: true }, take: 1,
                            },
                        },
                    },
                    versions: { orderBy: { version: 'desc' }, take: 1 },
                },
            });
            if (!prescription) throw new NotFoundException('Prescription not found');
            this.assertOrderReviewable(prescription.order.status);
            await this.assertReadAccess(prescription.order, actorUserId, actorRole, tx);
            const version = prescription.versions[0];
            const assignmentId = prescription.order.assignments[0]?.id;
            const staleAcceptance = prescription.status === 'ACCEPTED' && version?.reviewedAssignmentId !== assignmentId;
            if (!assignmentId || !version || (!['UPLOADED', 'UNDER_REVIEW'].includes(prescription.status) && !staleAcceptance)) {
                throw new ConflictException('Prescription is not available for review');
            }
            // Client sends the version it displayed; never approve a different image by accident.
            if (version.version !== dto.version) throw new ConflictException('Prescription version has changed');
            const nextStatus = dto.decision === 'ACCEPT' ? 'ACCEPTED' : 'REUPLOAD_REQUIRED';
            const updatedVersion = await tx.prescriptionVersion.update({
                where: { id: version.id },
                data: {
                    status: nextStatus,
                    rejectionReason: dto.decision === 'REUPLOAD' ? dto.rejectionReason?.trim() : null,
                    reviewNotes: dto.reviewNotes?.trim() || null,
                    reviewedByUserId: actorUserId,
                    reviewedAssignmentId: assignmentId,
                    reviewedAt: new Date(),
                },
            });
            await tx.prescription.update({ where: { id: prescriptionId }, data: { status: nextStatus } });
            await tx.auditLog.create({ data: { actorId: actorUserId, action: 'PRESCRIPTION_VERSION_REVIEWED',
                entityType: 'PrescriptionVersion', entityId: version.id,
                metadata: { version: version.version, decision: dto.decision, assignmentId } } });
            return {
                prescriptionId,
                status: nextStatus,
                version: updatedVersion.version,
                rejectionReason: updatedVersion.rejectionReason,
                reviewNotes: updatedVersion.reviewNotes,
                reviewedAt: updatedVersion.reviewedAt,
            };
        });
    }

    async getSignedFile(token: string, actorUserId: string, actorRole: string) {
        const signed = this.storage.verifySignedToken(token);
        if (signed.actorUserId !== actorUserId) throw new ForbiddenException('Signed URL belongs to another user');
        const initial = await this.prisma.prescriptionVersion.findFirst({
            where: { storageKey: signed.storageKey },
            select: { prescription: { select: { orderId: true } } },
        });
        if (!initial) throw new NotFoundException('Prescription file is unavailable');
        return this.prisma.$transaction(async (tx) => {
            await this.lockOrder(tx, initial.prescription.orderId);
            const prescription = await tx.prescription.findUnique({
                where: { orderId: initial.prescription.orderId },
                include: {
                    order: { select: { customerId: true, assignments: { where: { status: 'ACTIVE' }, select: { id: true, pharmacyId: true }, take: 1 } } },
                    versions: { orderBy: { version: 'desc' }, take: 1 },
                },
            });
            if (!prescription || prescription.versions[0]?.storageKey !== signed.storageKey) {
                throw new NotFoundException('Prescription file is unavailable');
            }
            await this.assertReadAccess(prescription.order, actorUserId, actorRole, tx);
            try {
                const version = prescription.versions[0];
                const bytes = await this.storage.read(signed.storageKey);
                if (bytes.length !== version.sizeBytes || (version.contentSha256 !== null && this.digest(bytes) !== version.contentSha256) ||
                    !this.hasValidImageSignature(bytes, version.mimeType)) {
                    throw new Error('Stored prescription integrity check failed');
                }
                return { bytes, storageKey: signed.storageKey };
            } catch {
                throw new NotFoundException('Prescription file is unavailable');
            }
        });
    }

    private digest(bytes: Buffer) { return createHash('sha256').update(bytes).digest('hex'); }

    private async cleanupUnreferencedUpload(storageKey: string) {
        // Transaction errors can be ambiguous (e.g. connection lost while the
        // database committed). Never remove a file merely because an exception
        // was raised. If the database cannot confirm no reference, retain the
        // private orphan for an explicitly approved reconciliation procedure.
        try {
            if (!(await this.prisma.prescriptionVersion.findFirst({ where: { storageKey }, select: { id: true } }))) {
                await this.storage.delete(storageKey);
            }
        } catch { /* No destructive fallback and never mask the original failure. */ }
    }

    private async lockOrder(tx: Prisma.TransactionClient, orderId: string) {
        await tx.$queryRaw`SELECT id FROM "Order" WHERE id = ${orderId} FOR UPDATE`;
    }

    private assertOrderReviewable(status: string) {
        if (status !== 'PENDING' && status !== 'PHARMACY_REVIEWING') {
            throw new ConflictException('Order is no longer available for prescription changes');
        }
    }

    private createSignedUrl(storageKey: string, actorUserId: string, baseUrl: string) {
        const ttlSeconds = Number(process.env.SHAFAQ_PRESCRIPTION_SIGNED_URL_TTL_SECONDS ?? '300');
        if (!Number.isSafeInteger(ttlSeconds) || ttlSeconds <= 0 || ttlSeconds > 300) {
            throw new BadRequestException('Invalid prescription signed URL TTL configuration');
        }
        const token = this.storage.createSignedToken(storageKey, actorUserId, Date.now() + ttlSeconds * 1000);
        return baseUrl + '/api/v1/prescriptions/file?token=' + encodeURIComponent(token);
    }

    private validateFile(file: UploadedFile | undefined): asserts file is UploadedFile {
        if (!file) throw new BadRequestException('Prescription file is required');

        if (!ALLOWED_MIME_TYPES.has(file.mimetype)) {
            throw new BadRequestException(
                'Prescription file must be JPEG, PNG, or WebP',
            );
        }

        if (!this.hasValidImageSignature(file.buffer, file.mimetype)) {
            throw new BadRequestException(
                'Prescription file content does not match its declared image type',
            );
        }

        const maxBytes = Number(
            process.env.SHAFAQ_PRESCRIPTION_MAX_BYTES ??
                String(10 * 1024 * 1024),
        );

        if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0) {
            throw new BadRequestException(
                'Invalid prescription file size configuration',
            );
        }

        if (file.size !== file.buffer.byteLength || file.buffer.byteLength > maxBytes) {
            throw new BadRequestException(
                'Prescription file exceeds the configured maximum size',
            );
        }
    }

    private hasValidImageSignature(
        bytes: Buffer,
        mimeType: string,
    ) {
        if (mimeType === 'image/png') {
            return (
                bytes.length >= 8 &&
                bytes.subarray(0, 8).equals(
                    Buffer.from([
                        0x89, 0x50, 0x4e, 0x47,
                        0x0d, 0x0a, 0x1a, 0x0a,
                    ]),
                )
            );
        }

        if (mimeType === 'image/jpeg') {
            return (
                bytes.length >= 3 &&
                bytes[0] === 0xff &&
                bytes[1] === 0xd8 &&
                bytes[2] === 0xff
            );
        }

        if (mimeType === 'image/webp') {
            return (
                bytes.length >= 12 &&
                bytes.subarray(0, 4).toString('ascii') === 'RIFF' &&
                bytes.subarray(8, 12).toString('ascii') === 'WEBP'
            );
        }

        return false;
    }

    private safeOriginalFileName(name: string) {
        return (
            name
                .replace(/[\\/]/g, '_')
                .replaceAll(String.fromCharCode(0), '_')
                .trim()
                .slice(0, 255) ||
            'prescription'
        );
    }

    private async assertReadAccess(
        order: {
            customerId: string;
            assignments: Array<{ pharmacyId: string }>;
        },
        actorUserId: string,
        actorRole: string,
        tx?: Prisma.TransactionClient,
    ) {
        if (actorRole === 'CUSTOMER') {
            if (order.customerId !== actorUserId) {
                throw new BadRequestException('Order does not belong to the customer');
            }
            return;
        }

        if (actorRole !== 'PHARMACIST') {
            throw new ForbiddenException(
                'Only the customer and responsible pharmacy staff can access prescriptions',
            );
        }

        const pharmacyId = order.assignments[0]?.pharmacyId;
        if (!pharmacyId) {
            throw new ConflictException('Order has no active pharmacy assignment');
        }

        const membership = await (tx ?? this.prisma).pharmacyMember.findFirst({
            where: {
                pharmacyId,
                userId: actorUserId,
                status: 'ACTIVE',
                role: actorRole,
                pharmacy: { approvalStatus: 'APPROVED' },
            },
            select: { id: true },
        });

        // The lock prevents membership revocation from racing a review or file read.
        if (membership && tx) {
            const valid = await tx.$queryRaw<Array<{ id: string }>>`SELECT m.id FROM "PharmacyMember" m
                JOIN "Pharmacy" p ON p.id = m."pharmacyId"
                WHERE m.id = ${membership.id} AND m.status = 'ACTIVE' AND m.role = 'PHARMACIST'
                    AND p."approvalStatus" = 'APPROVED' FOR SHARE OF m, p`;
            if (!valid.length) throw new ForbiddenException('Not authorized to access this prescription');
            await requireProfessionalVerification(tx,pharmacyId,actorUserId);
        }
        if (membership && !tx) await this.prisma.$transaction(inner=>requireProfessionalVerification(inner,pharmacyId,actorUserId));
        if (!membership) {
            throw new ForbiddenException(
                'User is not an active member of the responsible pharmacy',
            );
        }
    }

    private toResponse(prescription: {
        id: string;
        orderId: string;
        status: string;
        createdAt: Date;
        updatedAt: Date;
        versions: Array<{
            id: string;
            version: number;
            originalFileName: string;
            mimeType: string;
            sizeBytes: number;
            uploadedAt: Date;
            status: string;
            rejectionReason: string | null;
            reviewNotes: string | null;
            reviewedByUserId: string | null;
            reviewedAt: Date | null;
        }>;
    }) {
        const latest = prescription.versions[0];

        return {
            id: prescription.id,
            orderId: prescription.orderId,
            status: prescription.status,
            latestVersion: latest
                ? {
                    id: latest.id,
                    version: latest.version,
                    originalFileName: latest.originalFileName,
                    mimeType: latest.mimeType,
                    sizeBytes: latest.sizeBytes,
                    uploadedAt: latest.uploadedAt,
                    status: latest.status,
                    rejectionReason: latest.rejectionReason,
                    reviewNotes: latest.reviewNotes,
                    reviewedByUserId: latest.reviewedByUserId,
                    reviewedAt: latest.reviewedAt,
                }
                : null,
            createdAt: prescription.createdAt,
            updatedAt: prescription.updatedAt,
        };
    }
}
