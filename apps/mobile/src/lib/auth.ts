import AsyncStorage from '@react-native-async-storage/async-storage';
import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';
import { apiRequest, ApiError } from '../services/api-client';

const SESSION_KEY = 'shafaq.session.v2';
const LEGACY_KEYS = ['@shafaq_auth_token', '@shafaq_user_data', '@shafaq_personal_data', '@shafaq_address'];
export type AuthUser = { id: string; name: string; phone: string; role?: string };
type Session = { token: string; user: AuthUser };
type SessionChange = { user: AuthUser | null; reason: 'signin' | 'signout' | 'expired' | 'verified' };
const listeners = new Set<(change: SessionChange) => void>();
let cache: Session | null | undefined;
let queue: Promise<unknown> = Promise.resolve();
const serial = <T>(fn: () => Promise<T>): Promise<T> => {
  const work = queue.then(fn, fn);
  queue = work.catch(() => undefined);
  return work;
};

async function load(): Promise<Session | null> {
  if (cache !== undefined) return cache;
  // Invalidate legacy plaintext tokens instead of silently migrating them.
  await AsyncStorage.multiRemove(LEGACY_KEYS);
  if (Platform.OS === 'web') return (cache = null); // Browser preview does not persist bearer credentials.
  const value = await SecureStore.getItemAsync(SESSION_KEY);
  try {
    const parsed = value ? JSON.parse(value) as Session : null;
    if (!parsed || typeof parsed.token !== 'string' || !parsed.token || typeof parsed.user?.id !== 'string') return (cache = null);
    return (cache = parsed);
  } catch { return (cache = null); }
}

async function write(session: Session | null) {
  if (Platform.OS !== 'web') {
    if (session) await SecureStore.setItemAsync(SESSION_KEY, JSON.stringify(session), { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY });
    else await SecureStore.deleteItemAsync(SESSION_KEY);
  }
  cache = session;
}

function publish(change: SessionChange) {
  for (const listener of listeners) listener(change);
}
export function subscribeSession(listener: (change: SessionChange) => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export async function saveSession(token: string, user: AuthUser) {
  if (!token || !user.id || !user.role) throw new Error('بيانات الجلسة غير مكتملة');
  await serial(async () => {
    await load();
    await write({ token, user });
    publish({ user, reason: 'signin' });
  });
}
export async function getAuthToken() { return serial(async () => (await load())?.token ?? null); }
export async function getCurrentUser() { return serial(async () => (await load())?.user ?? null); }
export async function isLoggedIn() { return Boolean(await getAuthToken()); }

export async function expireSession(expectedToken: string) {
  await serial(async () => {
    const current = await load();
    if (current?.token !== expectedToken) return;
    await write(null);
    publish({ user: null, reason: 'expired' });
  });
}

export async function verifyServerSession(): Promise<{ valid: boolean; user?: AuthUser; offline?: boolean }> {
  const token = await getAuthToken();
  if (!token) return { valid: false };
  try {
    const res = await apiRequest<{success: boolean; data: {id: string; name: string; phone: string; role: string}}>('/me', { token });
    if (!res.success || !res.data) return { valid: false };
    const user = { id: res.data.id, name: res.data.name || res.data.phone, phone: res.data.phone, role: res.data.role };
    return serial(async () => {
      if ((await load())?.token !== token) return { valid: false };
      await write({ token, user });
      publish({ user, reason: 'verified' });
      return { valid: true, user };
    });
  } catch (error) {
    if (error instanceof ApiError && (error.status === 401 || error.status === 403)) {
      await expireSession(token);
      return { valid: false };
    }
    // Offline cached credentials are not proof of an authorized current session.
    return { valid: false, offline: true };
  }
}

/** User logout revokes the server session when reachable and always clears local credentials. */
export async function logout(): Promise<{ revoked: boolean }> {
  const token = await getAuthToken();
  let revoked = !token;
  try {
    if (token) {
      await apiRequest('/auth/logout', { method: 'POST', token });
      revoked = true;
    }
  } catch (error) {
    revoked = error instanceof ApiError && error.status === 401;
  } finally {
    await serial(async () => {
      if ((await load())?.token !== token && token) return;
      await write(null);
      publish({ user: null, reason: 'signout' });
    });
  }
  return { revoked };
}
