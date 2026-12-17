/**
 * @file tenant-scope.ts
 * @module common/prisma
 *
 * The tenant-scoped data-access helper (CLAUDE.md rule 4, SYSTEM_DESIGN §7): a Prisma client
 * extension that forces `tenant_id` = the RequestContext tenant onto every model query, so a
 * forgotten `where: { tenantId }` cannot leak another tenant's rows.
 *
 * What it does per operation (pure function {@link scopeArgs}, unit-tested):
 *   - reads/updates/deletes/counts: adds `tenantId` to `where` (for `Tenant` itself: `id`);
 *   - creates (`create`, `createMany*`, `upsert.create`): sets `data.tenantId`. Prisma's types
 *     still require `tenantId` in create data, so callers pass the context tenant; the helper
 *     then only verifies it is the same;
 *   - a caller-supplied `tenantId` that differs from the context's, a relation-style
 *     `tenant: {…}` in `data`, or creating/deleting tenants → TenantScopeViolationError.
 *
 * Limits (documented for later modules): nested writes (`data: { gates: { create: … } }`) and
 * relation filters are not rewritten; they follow foreign keys of a row that is already
 * tenant-checked, but nested *creates* must set `tenantId` themselves. Raw SQL is never
 * scoped: raw queries must carry `tenant_id = $n` explicitly and be commented (CONVENTIONS §4).
 *
 * Usage in a service:
 *   constructor(private readonly db: TenantPrismaService) {}
 *   this.db.client.user.findFirst({ where: { id } })          // tenant added automatically
 *   this.db.client.$transaction(async (tx) => { … audit.record(tx, …) })
 */
import type { PrismaClient } from '../../generated/prisma/client.js';

/** Thrown when a query would read or write outside the context's tenant. */
export class TenantScopeViolationError extends Error {
  /** @param message - What was attempted (model and operation; never data values). */
  constructor(message: string) {
    super(`Tenant scope violation: ${message}`);
    this.name = 'TenantScopeViolationError';
  }
}

/** Model whose primary key *is* the tenant id (no tenant_id column). */
const TENANT_MODEL = 'Tenant';

/** Operations that take a `where` filter. */
const WHERE_OPERATIONS = new Set([
  'findUnique',
  'findUniqueOrThrow',
  'findFirst',
  'findFirstOrThrow',
  'findMany',
  'count',
  'aggregate',
  'groupBy',
  'update',
  'updateMany',
  'updateManyAndReturn',
  'delete',
  'deleteMany',
  'upsert',
]);

/** Operations whose `data` creates rows (one object or an array). */
const CREATE_OPERATIONS = new Set(['create', 'createMany', 'createManyAndReturn']);

/** Operations whose `data` updates rows. */
const UPDATE_OPERATIONS = new Set(['update', 'updateMany', 'updateManyAndReturn']);

type Obj = Record<string, unknown>;

function isObj(value: unknown): value is Obj {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Adds the tenant condition to a `where` object.
 * Spread (not `AND: […]`) so unique-key shapes of findUnique/update/delete stay valid; Prisma
 * accepts extra non-unique filters next to the unique key.
 */
function scopeWhere(where: unknown, key: 'tenantId' | 'id', tenantId: string, op: string): Obj {
  const base = isObj(where) ? where : {};
  const given = base[key];
  if (given !== undefined && given !== tenantId) {
    throw new TenantScopeViolationError(`${op} filtered on a different ${key}`);
  }
  return { ...base, [key]: tenantId };
}

/** Sets (or checks) `tenantId` in one create-data object. */
function scopeCreateData(data: unknown, tenantId: string, op: string): Obj {
  if (!isObj(data)) throw new TenantScopeViolationError(`${op} without a data object`);
  if ('tenant' in data) {
    // `tenant: { connect }` would bypass the check below; the scoped client sets tenantId itself.
    throw new TenantScopeViolationError(`${op} must not set the tenant relation`);
  }
  if (data.tenantId !== undefined && data.tenantId !== tenantId) {
    throw new TenantScopeViolationError(`${op} for a different tenantId`);
  }
  return { ...data, tenantId };
}

/** Refuses updates that would move a row to another tenant. */
function checkUpdateData(data: unknown, tenantId: string, op: string): void {
  if (!isObj(data)) return;
  if ('tenant' in data) throw new TenantScopeViolationError(`${op} must not change the tenant`);
  if (data.tenantId !== undefined && data.tenantId !== tenantId) {
    throw new TenantScopeViolationError(`${op} would move a row to another tenant`);
  }
}

/**
 * Rewrites the arguments of one Prisma model operation so it only touches `tenantId`'s rows.
 * Pure function; exported for unit tests.
 *
 * @param model     - Prisma model name (e.g. `User`).
 * @param operation - Prisma operation (e.g. `findMany`).
 * @param args      - The caller's arguments (may be undefined, e.g. `findMany()`).
 * @param tenantId  - The tenant from the RequestContext.
 * @returns New arguments (the caller's object is not mutated).
 * @throws TenantScopeViolationError for cross-tenant or unsupported operations.
 */
export function scopeArgs(model: string, operation: string, args: unknown, tenantId: string): Obj {
  const out: Obj = isObj(args) ? { ...args } : {};
  const op = `${model}.${operation}`;

  if (model === TENANT_MODEL) {
    // Tenants are created/removed by platform tooling with the unscoped client, never per request.
    if (
      CREATE_OPERATIONS.has(operation) ||
      operation === 'upsert' ||
      operation.startsWith('delete')
    ) {
      throw new TenantScopeViolationError(`${op} is not allowed through the tenant-scoped client`);
    }
    if (WHERE_OPERATIONS.has(operation)) out.where = scopeWhere(out.where, 'id', tenantId, op);
    if (UPDATE_OPERATIONS.has(operation) && isObj(out.data) && out.data.id !== undefined) {
      throw new TenantScopeViolationError(`${op} must not change the tenant id`);
    }
    return out;
  }

  if (WHERE_OPERATIONS.has(operation)) {
    out.where = scopeWhere(out.where, 'tenantId', tenantId, op);
  }
  if (CREATE_OPERATIONS.has(operation)) {
    out.data = Array.isArray(out.data)
      ? out.data.map((d) => scopeCreateData(d, tenantId, op))
      : scopeCreateData(out.data, tenantId, op);
  }
  if (UPDATE_OPERATIONS.has(operation)) checkUpdateData(out.data, tenantId, op);
  if (operation === 'upsert') {
    out.create = scopeCreateData(out.create, tenantId, op);
    checkUpdateData(out.update, tenantId, op);
  }
  return out;
}

/**
 * Wraps a Prisma client so every model query is scoped to the tenant `getTenantId()` returns
 * at query time (normally `RequestContext.requireTenantId`).
 *
 * @param prisma      - The base client.
 * @param getTenantId - Called for every query; must throw when there is no tenant.
 * @returns An extended client with the same API.
 */
export function createTenantScopedClient(prisma: PrismaClient, getTenantId: () => string) {
  return prisma.$extends({
    name: 'tenantScope',
    query: {
      $allModels: {
        $allOperations({ model, operation, args, query }) {
          return query(scopeArgs(model, operation, args, getTenantId()));
        },
      },
    },
  });
}

/** The tenant-scoped client type (same API as PrismaClient). */
export type TenantScopedClient = ReturnType<typeof createTenantScopedClient>;
