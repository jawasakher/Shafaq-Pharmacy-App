import { ConflictException, ServiceUnavailableException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { assertTestDatabaseIdentity, requireTestDatabaseUrl, TEST_DATABASE_IDENTITY_SQL, type DatabaseIdentity } from '../prisma/test-database-guard.js';

// Hard-block until official reference, professional licensing and release policy are verified.
// A synthetic record is never eligible in production even if copied into its database.
export async function requireSyntheticCatalog(tx: Prisma.TransactionClient) {
  if (process.env.NODE_ENV !== 'test') throw new ServiceUnavailableException('Catalog publication is disabled pending official verification');
  const target = requireTestDatabaseUrl();
  const rows = await tx.$queryRawUnsafe<DatabaseIdentity[]>(TEST_DATABASE_IDENTITY_SQL);
  assertTestDatabaseIdentity(target, rows);
}

export const catalogIdentitySelect = { id:true, genericName:true, tradeName:true, strength:true, dosageForm:true,
  packageDescription:true, barcode:true, sourceReference:true, sourceVersion:true, state:true } as const;

export async function lockCatalogProduct(tx: Prisma.TransactionClient, id:string) {
  await tx.$queryRaw`SELECT "id" FROM "CatalogProduct" WHERE "id" = ${id} FOR UPDATE`;
  return tx.catalogProduct.findUnique({where:{id},select:catalogIdentitySelect});
}
export async function requireApprovedCatalogProduct(tx: Prisma.TransactionClient,id:string) {
  await requireSyntheticCatalog(tx);
  const product = await lockCatalogProduct(tx,id);
  if (!product || product.state !== 'APPROVED' || !product.sourceReference.startsWith('SYNTHETIC:'))
    throw new ConflictException('Catalog product is unavailable or unverified');
  const {state:_state,...snapshot}=product;
  return snapshot;
}
export function reviewMatchesSnapshot(snapshot: Prisma.JsonValue | null, review:{productName?:string|null;strength?:string|null;dosageForm?:string|null;packageDescription?:string|null}) {
  if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) return false;
  return snapshot.tradeName === review.productName && snapshot.strength === review.strength &&
    snapshot.dosageForm === review.dosageForm && snapshot.packageDescription === review.packageDescription;
}
