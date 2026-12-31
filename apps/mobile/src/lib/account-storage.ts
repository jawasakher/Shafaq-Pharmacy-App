import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';
import { getCurrentUser } from './auth';

// Browser preview uses only process memory; native device stores per-account
// records in the OS secure store. Never read or migrate legacy plaintext data.
const webRecords = new Map<string, string>();
function keyFor(userId: string, area: 'address' | 'draft' | 'privacy') {
  if (!/^[A-Za-z0-9._-]+$/.test(userId)) throw new Error('معرف الحساب غير صالح');
  return `shafaq.${area}.${userId}`;
}
export async function readAccountRecord<T>(area: 'address' | 'draft' | 'privacy', expectedId?: string): Promise<T | null> {
  const user = await getCurrentUser();
  if (!user || (expectedId && user.id !== expectedId)) return null;
  const key = keyFor(user.id, area);
  const raw = Platform.OS === 'web' ? webRecords.get(key) : await SecureStore.getItemAsync(key);
  if (!raw || (await getCurrentUser())?.id !== user.id) return null;
  try { return JSON.parse(raw) as T; } catch {
    if (area === 'draft') throw new Error('Stored draft is invalid; reconcile orders before creating another');
    return null;
  }
}
export async function writeAccountRecord<T>(area: 'address' | 'draft' | 'privacy', value: T | null, expectedId?: string) {
  const user = await getCurrentUser();
  if (!user || (expectedId && user.id !== expectedId)) throw new Error('انتهت صلاحية الجلسة');
  const key = keyFor(user.id, area);
  if (value === null) {
    if (Platform.OS === 'web') webRecords.delete(key);
    else await SecureStore.deleteItemAsync(key);
    return;
  }
  const text = JSON.stringify(value);
  if (Platform.OS === 'web') webRecords.set(key, text);
  else await SecureStore.setItemAsync(key, text, { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY });
}
export type SavedAddress = { address: string; details: string };
