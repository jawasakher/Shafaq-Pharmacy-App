import { assertTestDatabaseIdentity, requireTestDatabaseUrl, TEST_DATABASE_MARKER } from './test-database-guard.js';

const safe = 'postgresql://test:synthetic@127.0.0.1:55439/shafaq_p0_test?schema=public';
describe('test database isolation', () => {
    it('never falls back to DATABASE_URL', () => {
        vi.stubEnv('DATABASE_URL', 'postgresql://x:x@127.0.0.1:5432/shafaq');
        vi.stubEnv('TEST_DATABASE_URL', undefined);
        try { expect(() => requireTestDatabaseUrl()).toThrow('TEST_DATABASE_URL is required'); }
        finally { vi.unstubAllEnvs(); }
    });
    it.each([
        'postgresql://x:x@example.com/shafaq_p0_test',
        'postgresql://x:x@127.0.0.1/shafaq',
        'postgresql://x:x@127.0.0.1/shafaq_p0_test?host=example.com',
        'postgresql://x:x@127.0.0.1/shafaq_p0_test?schema=other',
        'not-a-url',
    ])('refuses unsafe target %s', url => { expect(() => requireTestDatabaseUrl(url)).toThrow(); });
    it('requires the real database name, host, port and marker', () => {
        const target = requireTestDatabaseUrl(safe);
        const correct = { database: target.database, host: '127.0.0.1', port: 55439, marker: TEST_DATABASE_MARKER };
        expect(() => assertTestDatabaseIdentity(target, [correct])).not.toThrow();
        for (const wrong of [
            { ...correct, marker: null }, { ...correct, database: 'shafaq_other_test' },
            { ...correct, host: '192.0.2.1' }, { ...correct, port: 5432 },
        ]) expect(() => assertTestDatabaseIdentity(target, [wrong])).toThrow('refusing to run');
        expect(() => assertTestDatabaseIdentity(target, [])).toThrow();
    });
});
