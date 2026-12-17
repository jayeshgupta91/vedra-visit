/**
 * @file test/global-setup.ts
 * @module api/test
 *
 * Runs once before the integration tests: applies all migrations to `entrygate_test` as the
 * schema owner (`prisma migrate deploy`; idempotent). The database itself is created by
 * `npm run db:setup`. Nothing is dropped: audit tables are append-only, and tests use fresh
 * tenants instead (see helpers.ts).
 */
import { execSync } from 'node:child_process';
import path from 'node:path';
import { testDbUrls } from './test-db.js';

/** Vitest global setup entry point. */
export default function setup(): void {
  const { owner } = testDbUrls();
  execSync('npx prisma migrate deploy', {
    cwd: path.resolve(import.meta.dirname, '..'),
    // prisma.config.ts reads MIGRATION_DATABASE_URL; an already-set variable wins over .env.
    env: { ...process.env, MIGRATION_DATABASE_URL: owner },
    stdio: 'inherit',
  });
}
