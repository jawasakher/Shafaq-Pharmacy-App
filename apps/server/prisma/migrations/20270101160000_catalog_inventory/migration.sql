-- CreateEnum
CREATE TYPE "CatalogState" AS ENUM ('DRAFT', 'REVIEWED', 'APPROVED', 'RETIRED');

-- CreateEnum
CREATE TYPE "StockAvailability" AS ENUM ('AVAILABLE', 'OUT_OF_STOCK', 'UNKNOWN');

-- AlterTable
ALTER TABLE "OrderItem" ADD COLUMN     "catalogProductId" TEXT,
ADD COLUMN     "catalogSnapshot" JSONB;

-- CreateTable
CREATE TABLE "CatalogProduct" (
    "id" TEXT NOT NULL,
    "genericName" VARCHAR(200) NOT NULL,
    "tradeName" VARCHAR(200) NOT NULL,
    "strength" VARCHAR(100) NOT NULL,
    "dosageForm" VARCHAR(100) NOT NULL,
    "packageDescription" VARCHAR(100) NOT NULL,
    "barcode" VARCHAR(32),
    "searchText" TEXT NOT NULL,
    "identityKey" VARCHAR(64) NOT NULL,
    "sourceReference" VARCHAR(500) NOT NULL,
    "sourceVersion" VARCHAR(100) NOT NULL,
    "state" "CatalogState" NOT NULL DEFAULT 'DRAFT',
    "createdById" TEXT NOT NULL,
    "reviewedById" TEXT,
    "reviewedPharmacyId" TEXT,
    "reviewedAt" TIMESTAMP(3),
    "approvedById" TEXT,
    "approvedAt" TIMESTAMP(3),
    "retiredById" TEXT,
    "retiredAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CatalogProduct_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PharmacyCatalogStock" (
    "pharmacyId" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "availability" "StockAvailability" NOT NULL DEFAULT 'UNKNOWN',
    "quantity" INTEGER,
    "version" INTEGER NOT NULL,
    "updatedById" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PharmacyCatalogStock_pkey" PRIMARY KEY ("pharmacyId","productId")
);

-- CreateIndex
CREATE UNIQUE INDEX "CatalogProduct_barcode_key" ON "CatalogProduct"("barcode");

-- CreateIndex
CREATE UNIQUE INDEX "CatalogProduct_identityKey_key" ON "CatalogProduct"("identityKey");

-- CreateIndex
CREATE INDEX "CatalogProduct_state_tradeName_id_idx" ON "CatalogProduct"("state", "tradeName", "id");

-- CreateIndex
CREATE INDEX "PharmacyCatalogStock_productId_availability_updatedAt_idx" ON "PharmacyCatalogStock"("productId", "availability", "updatedAt");

-- AddForeignKey
ALTER TABLE "OrderItem" ADD CONSTRAINT "OrderItem_catalogProductId_fkey" FOREIGN KEY ("catalogProductId") REFERENCES "CatalogProduct"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PharmacyCatalogStock" ADD CONSTRAINT "PharmacyCatalogStock_pharmacyId_fkey" FOREIGN KEY ("pharmacyId") REFERENCES "Pharmacy"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PharmacyCatalogStock" ADD CONSTRAINT "PharmacyCatalogStock_productId_fkey" FOREIGN KEY ("productId") REFERENCES "CatalogProduct"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Preserve the absence of catalog data for historical manual requests; new snapshots are paired.
ALTER TABLE "OrderItem" ADD CONSTRAINT "OrderItem_catalog_snapshot_pair"
CHECK (("catalogProductId" IS NULL AND "catalogSnapshot" IS NULL) OR
("catalogProductId" IS NOT NULL AND "catalogSnapshot" IS NOT NULL AND jsonb_typeof("catalogSnapshot") = 'object'
 AND "catalogSnapshot"->>'id' IS NOT DISTINCT FROM "catalogProductId"));

ALTER TABLE "PharmacyCatalogStock" ADD CONSTRAINT "PharmacyCatalogStock_valid_report"
CHECK ("version" > 0 AND (
  ("availability" = 'UNKNOWN' AND "quantity" IS NULL) OR
  ("availability" = 'AVAILABLE' AND ("quantity" IS NULL OR "quantity" > 0)) OR
  ("availability" = 'OUT_OF_STOCK' AND "quantity" = 0 AND "quantity" IS NOT NULL)
));
