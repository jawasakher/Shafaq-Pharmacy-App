import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { assertTestDatabaseIdentity, requireTestDatabaseUrl, type DatabaseIdentity, type TestDatabaseTarget } from './test-database-guard.js';

@Injectable()
export class PrismaService extends PrismaClient implements OnModuleInit, OnModuleDestroy {
    private readonly testTarget?: TestDatabaseTarget;

    constructor() {
        const testTarget = process.env.NODE_ENV === 'test' ? requireTestDatabaseUrl() : undefined;
        const connectionString = testTarget ? testTarget.url : process.env.DATABASE_URL;
        if (!connectionString) throw new Error('Database connection is required');
        super({ adapter: new PrismaPg({ connectionString, connectionTimeoutMillis: 5000 }) });
        this.testTarget = testTarget;
    }

    async onModuleInit() {
        try {
            await this.$connect();
            // Prisma can connect lazily; prove the actual adapter can query the DB.
            if (this.testTarget) {
                const rows = await this.$queryRaw<DatabaseIdentity[]>`SELECT current_database()::text AS database,
                    host(inet_server_addr())::text AS host, inet_server_port() AS port,
                    shobj_description(d.oid, 'pg_database') AS marker
                    FROM pg_database d WHERE d.datname = current_database()`;
                assertTestDatabaseIdentity(this.testTarget, rows);
            } else {
                await this.$queryRaw`SELECT 1`;
            }
        } catch {
            await this.$disconnect().catch(() => undefined);
            throw new Error('Database startup preflight failed; refusing to start the API');
        }
    }

    async onModuleDestroy() {
        await this.$disconnect();
    }
}
