-- Existing orders have no submission key; preserve them unchanged.
ALTER TABLE "Order"
    ADD COLUMN "idempotencyKey" VARCHAR(128),
    ADD COLUMN "requestFingerprint" CHAR(64),
    ADD COLUMN "requiresPrescription" BOOLEAN NOT NULL DEFAULT false;
CREATE UNIQUE INDEX "Order_customerId_idempotencyKey_key" ON "Order"("customerId", "idempotencyKey");
ALTER TABLE "Order" ADD CONSTRAINT "Order_idempotency_pair_check"
    CHECK (("idempotencyKey" IS NULL) = ("requestFingerprint" IS NULL));
