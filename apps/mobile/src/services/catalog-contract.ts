export type Availability = 'AVAILABLE' | 'OUT_OF_STOCK' | 'UNKNOWN';
export type CatalogIdentity = {
  id: string;
  genericName: string;
  tradeName: string;
  strength: string;
  dosageForm: string;
  packageDescription: string;
  barcode?: string | null;
};
export type CatalogSnapshot = CatalogIdentity & {sourceReference: string; sourceVersion: string};
export type CatalogProduct = CatalogIdentity & {availability: Availability; availabilityUpdatedAt?: string | null};
export type StockProduct = CatalogProduct & { quantity: number | null; version: number; updatedAt: string | null; stale?: boolean };
export type CatalogPage<T> = { items: T[]; page: number; limit: number; total: number };
export type DraftCatalogSelection = { id: string; name: string; orderName: string };
export const availabilityLabels: Record<Availability, string> = {
  AVAILABLE: 'متاح بحسب آخر إفادة من الصيدلية',
  OUT_OF_STOCK: 'غير متاح بحسب آخر إفادة من الصيدلية',
  UNKNOWN: 'التوفر غير مؤكد أو أن الإفادة قديمة',
};
export function productLabel(product: CatalogIdentity) {
  const names = [product.tradeName, product.genericName].filter((value, index, all) => value && all.indexOf(value) === index);
  return [...names, product.strength, product.dosageForm, product.packageDescription].filter(Boolean).join(' · ');
}
export function selectedCatalogProduct(product: CatalogProduct): DraftCatalogSelection {
  return { id: product.id, name: productLabel(product), orderName: product.tradeName };
}
export function validateCatalogSelections(names: string[], selections: unknown): selections is (DraftCatalogSelection | null)[] | undefined {
  if (selections === undefined) return true; // older drafts contain manual names only
  return Array.isArray(selections) && names.length === selections.length && selections.every((entry, index) =>
    entry === null || (typeof entry === 'object' && entry !== null && typeof entry.id === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(entry.id) && typeof entry.name === 'string' && entry.name === names[index] && typeof entry.orderName === 'string' && entry.orderName.trim().length > 0));
}
export function buildOrderItems(names: string[], selections?: (DraftCatalogSelection | null)[]) {
  if (!validateCatalogSelections(names, selections)) throw new Error('Invalid saved catalog identity');
  return names.map((medicineName, index) => {
    const selected = selections?.[index];
    return { medicineName: selected?.orderName ?? medicineName, quantity: 1, ...(selected ? { catalogProductId: selected.id } : {}) };
  });
}
export function parseStockUpdate(availability: Availability, raw: string, expectedVersion: number) {
  if (!Object.hasOwn(availabilityLabels, availability) || !Number.isSafeInteger(expectedVersion) || expectedVersion < 0 || expectedVersion > 2147483646) throw new Error('Invalid stock update');
  const normalized = raw.trim().replace(/[٠-٩]/g, c => String('٠١٢٣٤٥٦٧٨٩'.indexOf(c)));
  if (normalized && (!/^\d+$/.test(normalized) || normalized.length > 10 || Number(normalized) > 2147483647)) throw new Error('Invalid stock quantity');
  const quantity = normalized === '' ? null : Number(normalized);
  if ((availability === 'AVAILABLE' && quantity === 0) || (availability === 'OUT_OF_STOCK' && quantity !== 0) || (availability === 'UNKNOWN' && quantity !== null)) throw new Error('Quantity conflicts with availability');
  return { availability, quantity, expectedVersion };
}
