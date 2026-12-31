CREATE TABLE "OtpRateLimitBucket" (
  "key" TEXT NOT NULL,
  "count" INTEGER NOT NULL,
  "resetAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "OtpRateLimitBucket_pkey" PRIMARY KEY ("key"),
  CONSTRAINT "OtpRateLimitBucket_count_check" CHECK ("count" > 0)
);
CREATE INDEX "OtpRateLimitBucket_resetAt_idx" ON "OtpRateLimitBucket"("resetAt");
