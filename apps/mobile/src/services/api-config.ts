export const PRODUCTION_API_URL = 'https://shafaq-pharmacy-app-production.up.railway.app/api/v1';
export type AppEnvironment = 'development' | 'test' | 'preview' | 'production';

export function resolveApiConfig(mode: string | undefined, configuredUrl: string | undefined, development: boolean) {
  const environment = mode ?? (development ? 'development' : undefined);
  if (!environment || !['development', 'test', 'preview', 'production'].includes(environment)) {
    throw new Error('يجب تحديد بيئة التطبيق قبل تشغيله');
  }
  const rawUrl = configuredUrl || (environment === 'production' ? PRODUCTION_API_URL :
    environment === 'development' ? 'http://localhost:3000/api/v1' : '');
  if (!rawUrl) throw new Error('يجب تحديد عنوان خادم الاختبار');
  const url = new URL(rawUrl);
  if (url.username || url.password || url.search || url.hash || !['http:', 'https:'].includes(url.protocol) || url.pathname.replace(/\/$/, '') !== '/api/v1') {
    throw new Error('عنوان API غير صالح');
  }
  const knownProductionHost = new URL(PRODUCTION_API_URL).hostname;
  if (environment !== 'production' && url.hostname === knownProductionHost) {
    throw new Error('لا يمكن الاتصال بخادم الإنتاج من بيئة غير إنتاجية');
  }
  if ((environment === 'production' || environment === 'preview') && url.protocol !== 'https:') {
    throw new Error('الاتصال بهذه البيئة يتطلب HTTPS');
  }
  if (environment === 'test' && !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) {
    throw new Error('بيئة الاختبار تتصل بخادم محلي معزول فقط');
  }
  return { environment: environment as AppEnvironment, url: url.href.replace(/\/$/, '') };
}
