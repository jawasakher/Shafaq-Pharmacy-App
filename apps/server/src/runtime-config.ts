import { isIP } from 'node:net';

// Only exact browser origins are allowed. Native clients have no Origin header.
export function readRuntimeConfig(env: NodeJS.ProcessEnv) {
  const mode = env.NODE_ENV ?? 'development';
  if (!['development', 'test', 'production'].includes(mode)) throw new Error('Unsupported runtime environment');
  const port = Number(env.PORT ?? '3000');
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid API port');
  const allowedOrigins = new Set<string>();
  for (const raw of (env.SHAFAQ_CORS_ORIGINS ?? '').split(',').map(s => s.trim()).filter(Boolean)) {
    const url = new URL(raw);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || raw !== url.origin ||
        (mode === 'production' && url.protocol !== 'https:')) throw new Error('CORS requires exact, valid origins');
    allowedOrigins.add(url.origin);
  }
  const proxyList = (env.SHAFAQ_TRUSTED_PROXIES ?? '').split(',').map(s => s.trim()).filter(Boolean);
  for (const entry of proxyList) {
    const [address, bits, ...remaining] = entry.split('/');
    const version = isIP(address);
    const prefix = bits === undefined ? undefined : Number(bits);
    if (!version || remaining.length || (prefix !== undefined &&
      (!/^\d+$/.test(bits) || !Number.isInteger(prefix) || prefix < 1 || prefix > (version === 4 ? 32 : 128)))) {
      throw new Error('Trusted proxies must be explicit IP literals or non-global CIDRs');
    }
  }
  function originAllowed(origin: string | undefined) {
    if (!origin) return true;
    if (allowedOrigins.has(origin)) return true;
    if (mode === 'production') return false;
    try {
      const url = new URL(origin);
      return ['http:', 'https:'].includes(url.protocol) && origin === url.origin &&
        ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
    } catch { return false; }
  }
  return { mode, port, proxyList, originAllowed };
}
