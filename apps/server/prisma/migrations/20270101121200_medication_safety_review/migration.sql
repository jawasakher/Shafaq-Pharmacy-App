-- The absence of a review is intentionally UNVERIFIED. No historical
-- item or prescription is automatically classified or deemed accepted.
CREATE TYPE "MedicationSafetyDecision" AS ENUM ('UNVERIFIED', 'NON_PRESCRIPTION', 'PRESCRIPTION_REQUIRED', 'NOT_PERMITTED');
ALTER TABLE "PrescriptionVersion" ADD COLUMN "reviewedAssignmentId" TEXT;
CREATE TABLE "OrderItemSafetyReview" (
    "id" TEXT NOT NULL,
    "orderItemId" TEXT NOT NULL,
    "assignmentId" TEXT NOT NULL,
    "reviewerId" TEXT NOT NULL,
    "decision" "MedicationSafetyDecision" NOT NULL,
    "revision" INTEGER NOT NULL,
    "productName" VARCHAR(200),
    "strength" VARCHAR(100),
    "dosageForm" VARCHAR(100),
    "packageDescription" VARCHAR(100),
    "evidenceReference" VARCHAR(500),
    "reviewedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "OrderItemSafetyReview_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "OrderItemSafetyReview_revision_positive" CHECK ("revision" > 0),
    CONSTRAINT "OrderItemSafetyReview_verified_fields" CHECK (
      "decision" IN ('UNVERIFIED','NOT_PERMITTED') OR
      ("productName" IS NOT NULL AND length(trim("productName")) > 0
      AND "strength" IS NOT NULL AND length(trim("strength")) > 0
      AND "dosageForm" IS NOT NULL AND length(trim("dosageForm")) > 0
      AND "packageDescription" IS NOT NULL AND length(trim("packageDescription")) > 0
      AND "evidenceReference" IS NOT NULL AND length(trim("evidenceReference")) > 0)
    )
);
CREATE UNIQUE INDEX "OrderItemSafetyReview_orderItemId_assignmentId_revision_key"
 ON "OrderItemSafetyReview"("orderItemId","assignmentId","revision");
CREATE INDEX "OrderItemSafetyReview_assignmentId_orderItemId_idx"
 ON "OrderItemSafetyReview"("assignmentId","orderItemId");
ALTER TABLE "OrderItemSafetyReview" ADD CONSTRAINT "OrderItemSafetyReview_orderItemId_fkey"
 FOREIGN KEY ("orderItemId") REFERENCES "OrderItem"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "OrderItemSafetyReview" ADD CONSTRAINT "OrderItemSafetyReview_assignmentId_fkey"
 FOREIGN KEY ("assignmentId") REFERENCES "PharmacyAssignment"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "OrderItemSafetyReview" ADD CONSTRAINT "OrderItemSafetyReview_reviewerId_fkey"
 FOREIGN KEY ("reviewerId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
