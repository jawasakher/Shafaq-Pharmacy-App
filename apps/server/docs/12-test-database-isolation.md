# Isolated test database and readiness contract

Never run integration tests against a development or production database. Provision a **new disposable local PostgreSQL database** owned by a dedicated test user. Use a name such as `shafaq_p0_test` or `shafaq_test_<run>`. On that newly created database only, deliberately set the database comment to `SHAFQ_ISOLATED_TEST_DATABASE_V1` (for example `COMMENT ON DATABASE shafaq_p0_test IS 'SHAFQ_ISOLATED_TEST_DATABASE_V1';`). Never add this marker to an existing application database. The test URL must use a loopback host, the exact dedicated name, and no redirect options.

Set `TEST_DATABASE_URL` in the test shell, not a production `.env`. Run:

```sh
npm run test:db:prepare
npm run test:e2e
npm test
```

The prepare wrapper performs a read-only connection check of actual database name, host, port and marker before running forward migrations. The E2E global setup and Prisma adapter separately verify the same identity; under `NODE_ENV=test` neither falls back to `DATABASE_URL`. Direct test migration commands that bypass the wrapper are refused. Destructive Prisma operations (reset, db push, seed) are not part of this procedure. Delete test fixtures only by their recorded IDs, or discard the disposable database through the independent test environment owner; never reset an application database.

Production startup stops if `prisma migrate deploy` fails or the database cannot answer a query. `/health` is database readiness (503 when unavailable); `/health/live` is process liveness. Configure deployment readiness to `/health`, not the greeting or liveness route. A green readiness response is not a launch approval.

The forward-only domain migration `20261231150000_missing_domain_tables` adds the previously unmigrated payment, delivery, consultation, notification and audit models and the missing order state. Partial unique indexes enforce one active delivery per order/driver and one active consultation per customer; Prisma's schema diff does not express partial predicates, so they are additionally verified from PostgreSQL. Do not edit historical migrations or run generated destructive SQL. Any environment with untracked manual schema changes needs an independently reviewed migration plan before deployment.
