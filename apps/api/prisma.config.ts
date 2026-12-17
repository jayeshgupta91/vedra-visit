/**
 * @file prisma.config.ts
 * @module api/prisma
 *
 * Prisma CLI configuration (Prisma 7 no longer reads URLs from schema.prisma or loads .env).
 * The CLI (migrate, studio, db seed) always connects as the schema owner `entrygate_owner`
 * via MIGRATION_DATABASE_URL (ADR-009). The running API never uses this file; it connects as
 * the least-privilege `entrygate_app` role (see src/common/prisma/prisma.service.ts).
 *
 * Integration tests point the CLI at the test DB by setting MIGRATION_DATABASE_URL to
 * TEST_MIGRATION_DATABASE_URL in the child process environment; an already-set variable wins
 * over .env because `process.loadEnvFile` never overwrites existing variables.
 */
import { existsSync } from 'node:fs';
import path from 'node:path';
import { defineConfig } from 'prisma/config';

// The .env lives at the repo root, shared by every workspace (docs/SETUP.md §2).
const rootEnvFile = path.resolve(import.meta.dirname, '../../.env');
if (existsSync(rootEnvFile)) process.loadEnvFile(rootEnvFile);

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: {
    path: 'prisma/migrations',
    // tsx, not plain node: the seed imports the generated client, whose imports use `.js`
    // specifiers that Node's built-in type stripping cannot map back to `.ts` files.
    // `--conditions` makes @entrygate/shared resolve to its TypeScript source (ADR-012), so the
    // seed works without building the shared package first.
    seed: 'tsx --conditions=@entrygate/source prisma/seed.ts',
  },
  datasource: {
    // `prisma generate` needs no database, so a missing URL must not break `npm install` on a
    // machine without .env (CI). Commands that do connect fail with Prisma's own clear error.
    url: process.env.MIGRATION_DATABASE_URL ?? '',
  },
});
