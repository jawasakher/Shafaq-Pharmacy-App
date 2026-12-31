import { apiRequest } from './api-client';
export type AddressType = 'HOME' | 'WORK' | 'OTHER';
export type AddressInput = { type: AddressType; label?: string; address: string; latitude: number; longitude: number; isDefault?: boolean };
export type Address = Omit<AddressInput,'label'|'isDefault'> & { id: string; label?: string | null; userId: string; createdAt: string; updatedAt:string; isDefault:boolean };
export async function listAddresses() {
  const result = await apiRequest<{success:boolean; data:{items:Address[]}} >('/addresses');
  return result.data.items;
}
export async function saveAddress(input: AddressInput, addressId?: string) {
  const result = await apiRequest<{success:boolean;data:Address}>(addressId ? `/addresses/${encodeURIComponent(addressId)}` : '/addresses', {
    method: addressId ? 'PATCH' : 'POST', body: JSON.stringify(input),
  });
  return result.data;
}
export async function deleteAddress(id:string) {
  await apiRequest<void>(`/addresses/${encodeURIComponent(id)}`,{method:'DELETE'});
}
export const addressTypeLabels: Record<AddressType,string> = { HOME:'المنزل', WORK:'العمل', OTHER:'عنوان آخر' };
