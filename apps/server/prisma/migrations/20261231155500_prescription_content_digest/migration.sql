-- Historical files are preserved. A digest is populated for newly received bytes only.
ALTER TABLE "PrescriptionVersion" ADD COLUMN "contentSha256" VARCHAR(64);
ALTER TABLE "PrescriptionVersion" ADD CONSTRAINT "PrescriptionVersion_contentSha256_format"
  CHECK ("contentSha256" IS NULL OR "contentSha256" ~ '^[0-9a-f]{64}$');
