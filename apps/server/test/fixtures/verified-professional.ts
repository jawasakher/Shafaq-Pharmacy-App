import { randomUUID } from 'node:crypto';
import { PrismaService } from '../../src/prisma/prisma.service.js';
import { assertTestDatabaseIdentity, requireTestDatabaseUrl, TEST_DATABASE_IDENTITY_SQL, type DatabaseIdentity } from '../../src/prisma/test-database-guard.js';

// Independent fixture-only provenance. IDs intentionally do not confer an actual
// user session, membership, official credential, or production authorization.
const fixtureReviewer = randomUUID();
const fixtureFacilityApplicant = randomUUID();

async function seed(prisma: PrismaService, pharmacyId: string, kind: 'FACILITY' | 'PROFESSIONAL', applicantId: string, subjectUserId: string | null) {
  if (process.env.NODE_ENV !== 'test') throw new Error('Synthetic verification fixture is test-only');
  return prisma.$transaction(async tx => {
    const target = requireTestDatabaseUrl();
    assertTestDatabaseIdentity(target, await tx.$queryRawUnsafe<DatabaseIdentity[]>(TEST_DATABASE_IDENTITY_SQL));
    const pharmacy = await tx.pharmacy.findUniqueOrThrow({ where: { id: pharmacyId }, select: { approvalStatus: true } });
    if (pharmacy.approvalStatus !== 'APPROVED') throw new Error('Do not seed approval for an unapproved pharmacy fixture');
    if (kind === 'PROFESSIONAL' && !await tx.pharmacyMember.findFirst({ where: { pharmacyId, userId: subjectUserId!, role: 'PHARMACIST', status: 'ACTIVE', user: { role: 'PHARMACIST' } }, select: { id: true } })) {
      throw new Error('Synthetic professional fixture requires an active pharmacist membership');
    }
    return tx.professionalVerification.create({ data: {
      kind, pharmacyId, subjectUserId, applicantId, reviewedById: fixtureReviewer,
      sourceReference: `SYNTHETIC: isolated E2E evidence ${randomUUID()}`, sourceVersion: 'TEST-v1',
      expiresAt: new Date(Date.now() + 86_400_000), status: 'APPROVED', reviewedAt: new Date(), version: 2,
    } });
  });
}

export function verifyFixtureFacility(prisma: PrismaService, pharmacyId: string, ownerId?: string) {
  return seed(prisma, pharmacyId, 'FACILITY', ownerId ?? fixtureFacilityApplicant, null);
}
export function verifyFixtureProfessional(prisma: PrismaService, pharmacyId: string, pharmacistId: string) {
  return seed(prisma, pharmacyId, 'PROFESSIONAL', pharmacistId, pharmacistId);
}
