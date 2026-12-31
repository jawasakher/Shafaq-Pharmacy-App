import { verifyTestDatabaseUrl } from '../src/prisma/test-database-guard.js';

export async function setup() {
    if (process.env.NODE_ENV !== 'test') throw new Error('E2E requires NODE_ENV=test');
    // Read-only preflight before Nest or any test cleanup can begin.
    await verifyTestDatabaseUrl();
}
