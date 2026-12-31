export class ApiError extends Error {
  readonly status: number;
  readonly code?: string;
  constructor(message: string, status: number, code?: string) {
    super(message);
    this.status = status;
    this.code = code;
    this.name = 'ApiError';
  }
}

const errors: Record<number, string> = {
  400: 'تحقق من البيانات المدخلة',
  401: 'انتهت صلاحية التحقق يرجى تسجيل الدخول مجدداً',
  403: 'لا تملك صلاحية تنفيذ هذا الإجراء',
  404: 'المحتوى المطلوب غير متاح',
  409: 'تغيرت حالة الطلب يرجى تحديث الصفحة ثم المحاولة',
  413: 'حجم الملف يتجاوز الحد المسموح',
  415: 'نوع الملف غير مدعوم',
  422: 'البيانات غير صالحة لهذا الإجراء',
  429: 'محاولات كثيرة يرجى الانتظار قليلاً',
  503: 'الخدمة غير متاحة حالياً حاول مجدداً لاحقاً',
};

export type TransportOptions = RequestInit & { token?: string; timeoutMs?: number };

/** No automatic retries: writes require explicit user action and idempotency. */
export async function requestJson<T>(baseUrl: string, path: string, options: TransportOptions = {}, fetcher: typeof fetch = fetch): Promise<T> {
  // Refuse absolute URLs and traversal; callers cannot redirect bearer tokens to external hosts.
  if (!path.startsWith('/') || path.startsWith('//') || path.includes('\\') || /[\r\n]/.test(path)) throw new ApiError('مسار الخدمة غير صالح', 0);
  const base = new URL(baseUrl);
  const target = new URL(baseUrl + path);
  if (target.origin !== base.origin || !target.pathname.startsWith(base.pathname.replace(/\/$/, '') + '/')) throw new ApiError('مسار الخدمة غير صالح', 0);
  const { token, timeoutMs = 20000, signal, headers, ...init } = options;
  const controller = new AbortController();
  const abort = () => controller.abort();
  if (signal?.aborted) abort();
  signal?.addEventListener('abort', abort, { once: true });
  const timer = setTimeout(abort, timeoutMs);
  const requestHeaders = new Headers(headers);
  if (token) requestHeaders.set('Authorization', `Bearer ${token}`);
  else requestHeaders.delete('Authorization');
  if (typeof init.body === 'string' && !requestHeaders.has('Content-Type')) requestHeaders.set('Content-Type', 'application/json');
  // Fetch sets the correct boundary for FormData. Do not set headers ourselves.
  if (typeof FormData !== 'undefined' && init.body instanceof FormData) requestHeaders.delete('Content-Type');
  try {
    const response = await fetcher(target.href, { ...init, headers: requestHeaders, signal: controller.signal, redirect: 'error' });
    if (!response.ok) {
      let code: string | undefined;
      try {
        const body = await response.json() as { code?: unknown };
        if (typeof body.code === 'string' && /^[A-Z0-9_]{1,80}$/.test(body.code)) code = body.code;
      } catch { /* do not expose raw backend errors or HTML */ }
      throw new ApiError(errors[response.status] || 'تعذر تنفيذ الطلب حاول لاحقاً', response.status, code);
    }
    if (response.status === 204) return undefined as T;
    try { return await response.json() as T; }
    catch { throw new ApiError('تعذر قراءة استجابة الخادم', response.status); }
  } catch (error) {
    if (error instanceof ApiError) throw error;
    if (controller.signal.aborted) throw new ApiError('انتهت مهلة الاتصال تحقق من الشبكة وأعد المحاولة', 0, 'TIMEOUT_OR_CANCELLED');
    throw new ApiError('لا يوجد اتصال بالخادم تحقق من الشبكة وأعد المحاولة', 0, 'NETWORK_ERROR');
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
  }
}
