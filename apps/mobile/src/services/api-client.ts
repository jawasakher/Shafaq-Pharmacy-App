import { expireSession, getAuthToken } from '../lib/auth';
import { API_BASE_URL } from './api';
import { ApiError, requestJson, type TransportOptions } from './api-transport';
export { ApiError } from './api-transport';

type ApiRequestOptions = TransportOptions & { anonymous?: boolean };

export async function apiRequest<T>(path: string, options: ApiRequestOptions = {}): Promise<T> {
  const { token: suppliedToken, anonymous, ...requestOptions } = options;
  const token = anonymous ? undefined : suppliedToken ?? (await getAuthToken()) ?? undefined;
  try {
    return await requestJson<T>(API_BASE_URL, path, { ...requestOptions, token });
  } catch (error) {
    // Only invalidate the same active session: an old request must not log out a newly signed in user.
    if (error instanceof ApiError && error.status === 401 && token && !suppliedToken) {
      await expireSession(token);
    }
    throw error;
  }
}
