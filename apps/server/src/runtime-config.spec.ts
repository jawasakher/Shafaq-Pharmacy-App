import { describe, expect, it } from 'vitest';
import { readRuntimeConfig } from './runtime-config.js';

describe('runtime environment boundaries', () => {
  it('defaults development CORS to loopback only', () => {
    const config = readRuntimeConfig({ NODE_ENV: 'development' });
    expect(config.originAllowed('http://localhost:8081')).toBe(true);
    expect(config.originAllowed('http://localhost.evil.invalid:8081')).toBe(false);
    expect(config.originAllowed('null')).toBe(false);
    expect(config.originAllowed(undefined)).toBe(true);
  });
  it('requires explicit exact HTTPS origins for production browser access', () => {
    const config = readRuntimeConfig({ NODE_ENV: 'production', SHAFAQ_CORS_ORIGINS: 'https://app.example.invalid' });
    expect(config.originAllowed('https://app.example.invalid')).toBe(true);
    expect(config.originAllowed('https://app.example.invalid.evil.invalid')).toBe(false);
    expect(config.originAllowed('http://localhost:8081')).toBe(false);
    expect(config.originAllowed(undefined)).toBe(true);
    expect(() => readRuntimeConfig({ NODE_ENV: 'production', SHAFAQ_CORS_ORIGINS: '*' })).toThrow();
    expect(() => readRuntimeConfig({ NODE_ENV: 'production', SHAFAQ_CORS_ORIGINS: 'http://localhost:8081' })).toThrow();
    expect(() => readRuntimeConfig({ NODE_ENV: 'production', SHAFAQ_CORS_ORIGINS: 'https://app.example.invalid/path' })).toThrow();
  });
  it('rejects unsafe trusted proxy and port configuration', () => {
    for (const value of ['true', '1', '0.0.0.0/0', '::/0', '192.0.2.1/99', '127.0.0.1/']) {
      expect(() => readRuntimeConfig({ SHAFAQ_TRUSTED_PROXIES: value })).toThrow();
    }
    expect(readRuntimeConfig({ SHAFAQ_TRUSTED_PROXIES: '127.0.0.1,192.0.2.0/24' }).proxyList).toEqual(['127.0.0.1', '192.0.2.0/24']);
    expect(() => readRuntimeConfig({ PORT: '0' })).toThrow();
    expect(() => readRuntimeConfig({ PORT: '3000foo' })).toThrow();
  });
});
