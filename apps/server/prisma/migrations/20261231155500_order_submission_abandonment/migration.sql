-- Record reserved submission keys that the owning customer has safely abandoned.
CREATE TABLE "OrderSubmissionAbandonment" (
  "customerId" TEXT NOT NULL,
  "idempotencyKey" VARCHAR(128) NOT NULL,
  "abandonedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "OrderSubmissionAbandonment_pkey" PRIMARY KEY ("customerId", "idempotencyKey"),
  CONSTRAINT "OrderSubmissionAbandonment_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
