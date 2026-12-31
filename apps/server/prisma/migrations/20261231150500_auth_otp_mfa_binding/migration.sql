ALTER TABLE "OtpChallenge" ADD COLUMN "deliveryTargetHash" TEXT;
ALTER TABLE "User" ADD COLUMN "mfaLastCounter" INTEGER;
ALTER TABLE "AuthSession" ADD COLUMN "mfaVerifiedAt" TIMESTAMP(3);
ALTER TABLE "AuthSession" ADD COLUMN "mfaAttempts" INTEGER NOT NULL DEFAULT 0;
-- Legacy OTP hashes/destinations were not securely bound; expire active rows without deleting records.
UPDATE "OtpChallenge" SET "activeKey" = NULL, "consumedAt" = COALESCE("consumedAt", CURRENT_TIMESTAMP) WHERE "activeKey" IS NOT NULL;
