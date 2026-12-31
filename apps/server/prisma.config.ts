import { config } from 'dotenv';
import { defineConfig, env } from 'prisma/config';
import { requireTestDatabaseUrl } from './src/prisma/test-database-guard.js';

const test = process.env.NODE_ENV === 'test';
if (!test) config();

if (test) {
    // Do not load .env or accept DATABASE_URL in test mode. Migrations must
    // enter through the wrapper that checks the actual database marker.
    const args = process.argv.slice(2);
    if (args[0] === 'migrate' && args[1] !== 'diff' && args[1] !== 'status') {
        if (args[1] !== 'deploy' || process.env.SHAFAQ_TEST_MIGRATION_PREFLIGHT !== 'verified') {
            throw new Error('Test migrations must use npm run test:db:prepare; destructive commands are forbidden');
        }
    }
    if (args[0] === 'db' || args[0] === 'studio') {
        throw new Error('Direct database mutation/introspection commands are disabled in test mode');
    }
}

export default defineConfig({
    schema: 'prisma/schema.prisma',
    migrations: { path: 'prisma/migrations' },
    datasource: { url: test ? requireTestDatabaseUrl().url : env('DATABASE_URL') },
});
