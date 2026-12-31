-- Consent was not previously persisted. Preserve all users and tokens, but
-- legacy tokens are not eligible for delivery until the account opts in.
ALTER TABLE "User" ADD COLUMN "notificationOptIn" BOOLEAN NOT NULL DEFAULT false;

-- Legacy device registrations cannot become active solely from account-level consent.
ALTER TABLE "DeviceToken" ADD COLUMN "consentGrantedAt" TIMESTAMP(3);
