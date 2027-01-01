-- CreateEnum
CREATE TYPE "VerificationKind" AS ENUM ('FACILITY', 'PROFESSIONAL');

-- CreateEnum
CREATE TYPE "VerificationStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED', 'REVOKED');

-- CreateTable
CREATE TABLE "ProfessionalVerification" (
    "id" TEXT NOT NULL,
    "kind" "VerificationKind" NOT NULL,
    "pharmacyId" TEXT NOT NULL,
    "subjectUserId" TEXT,
    "applicantId" TEXT NOT NULL,
    "sourceReference" VARCHAR(200) NOT NULL,
    "sourceVersion" VARCHAR(100) NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "status" "VerificationStatus" NOT NULL DEFAULT 'PENDING',
    "reviewedById" TEXT,
    "reviewedAt" TIMESTAMP(3),
    "revokedById" TEXT,
    "revokedAt" TIMESTAMP(3),
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ProfessionalVerification_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ProfessionalVerification_pharmacyId_kind_subjectUserId_stat_idx" ON "ProfessionalVerification"("pharmacyId", "kind", "subjectUserId", "status", "expiresAt");

-- CreateIndex
CREATE INDEX "ProfessionalVerification_status_createdAt_id_idx" ON "ProfessionalVerification"("status", "createdAt", "id");

-- CreateIndex
CREATE UNIQUE INDEX "ProfessionalVerification_kind_pharmacyId_sourceReference_so_key" ON "ProfessionalVerification"("kind", "pharmacyId", "sourceReference", "sourceVersion");

-- AddForeignKey
ALTER TABLE "ProfessionalVerification" ADD CONSTRAINT "ProfessionalVerification_pharmacyId_fkey" FOREIGN KEY ("pharmacyId") REFERENCES "Pharmacy"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- No historical approval or credential is inferred or backfilled.
ALTER TABLE "ProfessionalVerification" ADD CONSTRAINT "ProfessionalVerification_subject_kind"
CHECK (("kind"='FACILITY' AND "subjectUserId" IS NULL) OR ("kind"='PROFESSIONAL' AND "subjectUserId" IS NOT NULL AND "subjectUserId"="applicantId"));
ALTER TABLE "ProfessionalVerification" ADD CONSTRAINT "ProfessionalVerification_independent_review"
CHECK ("version">0 AND (
  ("status"='PENDING' AND "reviewedById" IS NULL AND "reviewedAt" IS NULL) OR
  ("status" IN ('APPROVED','REJECTED','REVOKED') AND "reviewedById" IS NOT NULL AND "reviewedAt" IS NOT NULL
    AND "reviewedById"<>"applicantId" AND ("subjectUserId" IS NULL OR "reviewedById"<>"subjectUserId"))
));
ALTER TABLE "ProfessionalVerification" ADD CONSTRAINT "ProfessionalVerification_revocation_record"
CHECK (("status"='REVOKED' AND "revokedById" IS NOT NULL AND "revokedAt" IS NOT NULL AND "revokedById"<>"applicantId") OR
 ("status"<>'REVOKED' AND "revokedById" IS NULL AND "revokedAt" IS NULL));
