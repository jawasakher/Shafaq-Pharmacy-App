import { ConflictException } from '@nestjs/common';
import { requireFacilityVerification,requireProfessionalVerification } from '../verification/verification-policy.js';
import { requireApprovedCatalogProduct, reviewMatchesSnapshot } from '../catalog/catalog-policy.js';
import type { Prisma } from '@prisma/client';

type Assignment = { id: string; pharmacyId: string };

// No medical catalog or rule about individual drugs is inferred here.
// This is a conservative manual attestation gate; deployment still requires
// independently verified licensure and an authoritative product catalog.
export const safetyReviewSelect = {
    assignmentId: true,
    revision: true,
    decision: true,
    productName: true,
    strength: true,
    dosageForm: true,
    packageDescription: true,
} as const;

export function publicSafetyReview<T extends { assignmentId: string; revision: number }>(
    reviews: T[], assignmentId?: string,
) {
    const current = assignmentId ? reviews.find(review => review.assignmentId === assignmentId) : undefined;
    if (!current) return { revision: 0, decision: 'UNVERIFIED' as const };
    const { assignmentId: _assignmentId, ...safe } = current;
    return safe;
}

// Invoke inside a transaction after acquiring the same order row lock as
// medication review, quotation, transfer and prescription review.
export async function requireMedicationSafety(
    tx: Prisma.TransactionClient,
    orderId: string,
    assignment: Assignment,
    availableItemIds?: string[],
) {
    const order = await tx.order.findUniqueOrThrow({
        where: { id: orderId },
        select: {
            requiresPrescription: true,
            items: { select: { id: true, catalogProductId:true,catalogSnapshot:true } },
            prescription: { select: { status: true, versions: {
                orderBy: { version: 'desc' }, take: 1,
                select: { status: true, reviewedAssignmentId: true, reviewedByUserId: true, contentSha256: true },
            } } },
        },
    });
    const active = await tx.pharmacyAssignment.findFirst({ where: { ...assignment, orderId, status: 'ACTIVE' }, select: { id: true } });
    if (!active) throw new ConflictException('Order has no valid active pharmacy assignment');
    const ids = availableItemIds ?? order.items.map(item => item.id);
    if (availableItemIds === undefined && ids.length === 0) throw new ConflictException('Order has no reviewed medication items');
    await requireFacilityVerification(tx,assignment.pharmacyId);
    const reviewerIds = new Set<string>();
    let needsPrescription = order.requiresPrescription || !!order.prescription;
    for (const id of ids) {
        if (!order.items.some(item => item.id === id)) throw new ConflictException('Medication review does not belong to this order');
        const review = await tx.orderItemSafetyReview.findFirst({
            where: { orderItemId: id, assignmentId: assignment.id },
            orderBy: { revision: 'desc' },
        });
        if (!review || !['NON_PRESCRIPTION', 'PRESCRIPTION_REQUIRED'].includes(review.decision) ||
            !review.productName?.trim() || !review.strength?.trim() || !review.dosageForm?.trim() ||
            !review.packageDescription?.trim() || !review.evidenceReference?.trim()) {
            throw new ConflictException({ code: 'MEDICATION_REVIEW_REQUIRED', message: 'Medication identity and prescription status must be verified by the assigned pharmacist' });
        }
        const item=order.items.find(item=>item.id===id);
        if(item?.catalogProductId && !reviewMatchesSnapshot(item.catalogSnapshot,review)) throw new ConflictException('Selected catalog identity cannot be substituted');
        reviewerIds.add(review.reviewerId);
        if (review.decision === 'PRESCRIPTION_REQUIRED') needsPrescription = true;
    }
    if (needsPrescription) {
        const version = order.prescription?.versions[0];
        if (order.prescription?.status !== 'ACCEPTED' || version?.status !== 'ACCEPTED' ||
            version.reviewedAssignmentId !== assignment.id || !version.reviewedByUserId ||
            !version.contentSha256 || !/^[a-f0-9]{64}$/.test(version.contentSha256)) {
            throw new ConflictException({ code: 'PRESCRIPTION_REVIEW_REQUIRED', message: 'Current assignment must approve the latest verified prescription image' });
        }
        reviewerIds.add(version.reviewedByUserId);
    }
    // Prevent accepting a stale review after pharmacy or pharmacist eligibility
    // changes. Locks serialize with suspension and membership changes.
    for (const reviewerId of [...reviewerIds].sort()) {
        const member = await tx.$queryRaw<Array<{ id: string }>>`
            SELECT m.id FROM "PharmacyMember" m
            JOIN "User" u ON u.id = m."userId"
            JOIN "Pharmacy" p ON p.id = m."pharmacyId"
            WHERE m."pharmacyId" = ${assignment.pharmacyId} AND m."userId" = ${reviewerId}
              AND m.status = 'ACTIVE' AND m.role = 'PHARMACIST' AND u.role = 'PHARMACIST'
              AND p."approvalStatus" = 'APPROVED'
            FOR SHARE OF m, p, u`;
        if (member.length !== 1) throw new ConflictException('Medication reviewer is no longer eligible');
        await requireProfessionalVerification(tx,assignment.pharmacyId,reviewerId);
    }
    // Product locks in sorted order to prevent retirement racing fulfillment.
    for (const productId of [...new Set(order.items.filter(item=>ids.includes(item.id)&&item.catalogProductId).map(item=>item.catalogProductId!))].sort()) {
        await requireApprovedCatalogProduct(tx,productId);
    }
}
