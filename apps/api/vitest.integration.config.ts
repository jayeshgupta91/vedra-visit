/**
 * @file apps/api/vitest.integration.config.ts
 *
 * Vitest project `api-int`: API integration tests (`test/**\/*.int-spec.ts`) against the
 * throwaway `entrygate_test` database (CONVENTIONS §8).
 * - globalSetup applies migrations to entrygate_test (`prisma migrate deploy` as the owner).
 * - setup-env points DATABASE_URL at TEST_DATABASE_URL (as `entrygate_app`, like production)
 *   before the app's env loader runs, and refuses any database not named `*_test`.
 * - Files run one at a time: they share one database and the audit chain of each test tenant
 *   is serialised anyway.
 * Re-runnable: audit rows can't be deleted (append-only), so every file creates fresh tenants
 * with unique slugs/emails (test/helpers.ts) instead of cleaning up.
 */
import { defineProject } from 'vitest/config';

// Same resolution as the unit-test project: @entrygate/shared from source (ADR-012).
const conditions = ['@entrygate/source', 'module', 'node', 'development|production'];

export default defineProject({
  resolve: { conditions },
  ssr: { resolve: { conditions } },
  test: {
    name: 'api-int',
    environment: 'node',
    include: ['test/**/*.int-spec.ts'],
    globalSetup: ['test/global-setup.ts'],
    setupFiles: ['test/setup-env.ts'],
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 60_000,
  },
});
