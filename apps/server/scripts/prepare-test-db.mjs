import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { verifyTestDatabaseUrl } from '../src/prisma/test-database-guard.ts';

try {
    // Only read-only identity checks happen before the migration command.
    await verifyTestDatabaseUrl();
    const env = { ...process.env, NODE_ENV: 'test', SHAFAQ_TEST_MIGRATION_PREFLIGHT: 'verified' };
    delete env.DATABASE_URL;
    const cli = fileURLToPath(new URL('../node_modules/prisma/build/index.js', import.meta.url));
    const child = spawn(process.execPath, [cli, 'migrate', 'deploy', '--schema', 'prisma/schema.prisma'], { env, stdio: 'inherit' });
    child.on('error', () => { console.error('Test migration could not start'); process.exitCode = 1; });
    child.on('exit', code => { process.exitCode = code ?? 1; });
} catch {
    console.error('Test migration refused: isolated TEST_DATABASE_URL and marker are required');
    process.exitCode = 1;
}
