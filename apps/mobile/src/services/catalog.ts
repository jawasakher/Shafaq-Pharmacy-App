import { apiRequest } from './api-client';
import type { Availability, CatalogPage, CatalogProduct, StockProduct } from './catalog-contract';

type Envelope<T> = { success: boolean; data: T };
const pageQuery = (q: string, page: number) => `q=${encodeURIComponent(q.trim())}&page=${page}&limit=20`;
async function extract<T>(request: Promise<Envelope<T>>): Promise<T> {
  const response = await request;
  if (!response.success || !response.data) throw new Error('Catalog unavailable');
  return response.data;
}
export function listCatalogProducts(q: string, page: number, pharmacyId?: string, signal?: AbortSignal) {
  return extract(apiRequest<Envelope<CatalogPage<CatalogProduct>>>(`/catalog/products?${pageQuery(q, page)}${pharmacyId ? `&pharmacyId=${encodeURIComponent(pharmacyId)}` : ''}`, { anonymous: true, signal }));
}
export function listStock(pharmacyId: string, q: string, page: number, signal?: AbortSignal) {
  return extract(apiRequest<Envelope<CatalogPage<StockProduct>>>(`/catalog/pharmacies/${encodeURIComponent(pharmacyId)}/stock?${pageQuery(q, page)}`, { signal }));
}
export function saveStock(pharmacyId: string, productId: string, update: { availability: Availability; quantity: number | null; expectedVersion: number }) {
  return extract(apiRequest<Envelope<unknown>>(`/catalog/pharmacies/${encodeURIComponent(pharmacyId)}/stock/${encodeURIComponent(productId)}`, { method: 'PUT', body: JSON.stringify(update) }));
}
