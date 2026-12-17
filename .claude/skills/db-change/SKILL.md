---
name: db-change
description: Change the Entry Gate database schema safely: Prisma schema edit, commented migration, raw SQL for triggers/grants/indexes, role grants for entrygate_app, seed update, fresh-DB verification and docs. Use for any new table, column, index or constraint.
---

# Changing the database schema

Local PostgreSQL 18 (Windows service). **Only touch the `entrygate` / `entrygate_test` databases and the `entrygate_*` roles**: the same server holds the user's other projects.

## Steps

1. Edit `apps/api/prisma/schema.prisma`:
   - `snake_case` table/column names via `@@map`/`@map`
   - `tenantId` on tenant-owned tables, with an `@@index([tenantId, ...])`
   - a `///` doc comment on each model and on any non-obvious field
2. Create the migration (runs as `entrygate_owner`): in `apps/api` run `npx prisma migrate dev --name <short_snake_name> --create-only`, edit the SQL (step 3), then `npm run db:migrate` (applies it and runs `prisma generate`). The root `npm run db:migrate -- --name …` does **not** forward the name; Prisma then waits forever for an interactive prompt.
3. Open the generated `migration.sql`. Add a header comment saying why the migration exists. Append raw SQL Prisma can't express:
   - triggers (e.g. append-only protection on `audit_logs`)
   - partial/GIN indexes
   - **grants for `entrygate_app`**: ordinary tables need nothing, because `npm run db:setup` set default privileges so every table and sequence `entrygate_owner` creates is automatically DML-accessible to `entrygate_app`. **Append-only tables** (e.g. `audit_logs`) must explicitly `REVOKE UPDATE, DELETE, TRUNCATE ON <table> FROM entrygate_app` and add the blocking trigger.
4. Update `apps/api/prisma/seed.ts` if the new table needs demo data.
5. Verify on a fresh DB: `npm run db:reset` (dev DB only) → `npm run db:migrate` → `npm run db:seed` → `npm run test`.
6. Update SYSTEM_DESIGN §7 (data model) to match. Add an ADR for design-level changes.
7. Run the `progress-update` skill.

## Never
- Edit an already-applied migration; create a new one instead.
- Grant `UPDATE`/`DELETE` on `audit_logs`, or drop its trigger.
- Run destructive SQL against any database other than `entrygate*`.
