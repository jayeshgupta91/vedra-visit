/**
 * @file test/test-db.ts
 * @module api/test
 *
 * Loads the repo-root `.env` and returns the TEST_* database URLs, refusing anything whose
 * database name doesn't end in `_test`. Shared by the global setup (migrations) and the
 * per-file setup (runtime URL), so an integration run can never touch the dev database.
 */
import { existsSync } from 'node:fs';
import path from 'node:path';

/** The two connection strings of the integration test database. */
export interface TestDbUrls {
  /** Runtime role `entrygate_app` (what the API uses). */
  app: string;
  /** Owner role `entrygate_owner` (migrations). */
  owner: string;
}

function checked(name: string): string {
  const raw = process.env[name];
  if (!raw) throw new Error(`${name} is not set (see .env.example)`);
  const database = decodeURIComponent(new URL(raw).pathname.replace(/^\//, ''));
  if (!database.endsWith('_test')) {
    throw new Error(`${name} must point at a *_test database, got "${database}"`);
  }
  return raw;
}

/**
 * @returns The TEST_* URLs.
 * @throws Error when a URL is missing or not a `_test` database.
 */
export function testDbUrls(): TestDbUrls {
  const envFile = path.resolve(import.meta.dirname, '../../../.env');
  if (existsSync(envFile)) process.loadEnvFile(envFile);
  return { app: checked('TEST_DATABASE_URL'), owner: checked('TEST_MIGRATION_DATABASE_URL') };
}
