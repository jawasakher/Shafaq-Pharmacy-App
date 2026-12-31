import { Client } from 'pg';

// A fresh test database must be deliberately marked by its creator. A name
// alone is insufficient to identify an isolated database (e.g. a local tunnel).
export const TEST_DATABASE_MARKER = 'SHAFQ_ISOLATED_TEST_DATABASE_V1';
export const TEST_DATABASE_IDENTITY_SQL = `SELECT current_database()::text AS database,
    host(inet_server_addr())::text AS host, inet_server_port() AS port,
    shobj_description(d.oid, 'pg_database') AS marker
    FROM pg_database d WHERE d.datname = current_database()`;

export type TestDatabaseTarget = { url: string; database: string; port: number };
export type DatabaseIdentity = { database: string; host: string | null; port: number | null; marker: string | null };

export function requireTestDatabaseUrl(raw: string | undefined = process.env.TEST_DATABASE_URL): TestDatabaseTarget {
    if (!raw) throw new Error('TEST_DATABASE_URL is required; DATABASE_URL is never a fallback for tests');
    let url: URL;
    try { url = new URL(raw); }
    catch { throw new Error('Invalid TEST_DATABASE_URL'); }
    if (!['postgresql:', 'postgres:'].includes(url.protocol) ||
        !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) ||
        !url.username || url.hash) {
        throw new Error('Test database must use an authenticated PostgreSQL loopback URL');
    }
    // Restrict connection modifiers: some libpq parameters can redirect connections.
    for (const [key, value] of url.searchParams) {
        if (key !== 'schema' || value !== 'public') throw new Error('Unsupported test database URL option');
    }
    const database = url.pathname.slice(1);
    if (!/^shafaq_(?:test(?:_[a-z0-9_]+)?|[a-z0-9_]+_test)$/.test(database)) {
        throw new Error('Test database must have a dedicated shafaq_test or shafaq_*_test name');
    }
    const port = Number(url.port || '5432');
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid test database port');
    return { url: raw, database, port };
}

export function assertTestDatabaseIdentity(target: TestDatabaseTarget, rows: DatabaseIdentity[]) {
    const identity = rows.length === 1 ? rows[0] : undefined;
    if (!identity || identity.database !== target.database ||
        !['127.0.0.1', '::1'].includes(identity.host ?? '') ||
        identity.port !== target.port || identity.marker !== TEST_DATABASE_MARKER) {
        throw new Error('Test database identity or isolation marker does not match; refusing to run');
    }
}

export async function verifyTestDatabaseUrl(raw?: string): Promise<TestDatabaseTarget> {
    const target = requireTestDatabaseUrl(raw);
    const client = new Client({ connectionString: target.url, connectionTimeoutMillis: 5000, query_timeout: 5000 });
    try {
        await client.connect();
        const result = await client.query<DatabaseIdentity>(TEST_DATABASE_IDENTITY_SQL);
        assertTestDatabaseIdentity(target, result.rows);
        return target;
    } catch {
        // Never leak connection strings, credentials or low-level database errors.
        throw new Error('Test database preflight failed: verify the disposable loopback database and isolation marker');
    } finally {
        await client.end().catch(() => undefined);
    }
}
