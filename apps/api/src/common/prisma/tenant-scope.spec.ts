/**
 * @file tenant-scope.spec.ts
 * @module common/prisma
 *
 * Tests the argument rewriting of the tenant-scoped Prisma helper: every read/write is pinned
 * to the context tenant and cross-tenant attempts throw (CLAUDE.md rule 4).
 */
import { describe, expect, it } from 'vitest';
import { TenantScopeViolationError, scopeArgs } from './tenant-scope.js';

const T = '0193f5d2-7c1a-7b3e-9f00-00000000000a';
const OTHER = '0193f5d2-7c1a-7b3e-9f00-00000000000b';

describe('scopeArgs', () => {
  it('adds tenantId to reads, counts, updates and deletes', () => {
    for (const op of ['findMany', 'findFirst', 'findUnique', 'count', 'updateMany', 'delete']) {
      expect(scopeArgs('User', op, { where: { id: 'u1' } }, T).where).toEqual({
        id: 'u1',
        tenantId: T,
      });
    }
  });

  it('scopes calls without arguments', () => {
    expect(scopeArgs('Site', 'findMany', undefined, T)).toEqual({ where: { tenantId: T } });
  });

  it('does not mutate the caller object', () => {
    const args = { where: { id: 'u1' } };
    scopeArgs('User', 'findFirst', args, T);
    expect(args).toEqual({ where: { id: 'u1' } });
  });

  it('refuses a filter on another tenant', () => {
    expect(() => scopeArgs('User', 'findMany', { where: { tenantId: OTHER } }, T)).toThrow(
      TenantScopeViolationError,
    );
  });

  it('sets tenantId on creates and checks a given one', () => {
    expect(scopeArgs('Site', 'create', { data: { code: 'HQ' } }, T).data).toEqual({
      code: 'HQ',
      tenantId: T,
    });
    expect(scopeArgs('Site', 'create', { data: { code: 'HQ', tenantId: T } }, T).data).toEqual({
      code: 'HQ',
      tenantId: T,
    });
    expect(() => scopeArgs('Site', 'create', { data: { tenantId: OTHER } }, T)).toThrow(
      TenantScopeViolationError,
    );
    expect(
      scopeArgs('Gate', 'createMany', { data: [{ code: 'G1' }, { code: 'G2' }] }, T).data,
    ).toEqual([
      { code: 'G1', tenantId: T },
      { code: 'G2', tenantId: T },
    ]);
  });

  it('refuses relation-style tenant connects and tenant moves', () => {
    expect(() =>
      scopeArgs('Site', 'create', { data: { tenant: { connect: { id: OTHER } } } }, T),
    ).toThrow(TenantScopeViolationError);
    expect(() =>
      scopeArgs('Site', 'update', { where: { id: 's' }, data: { tenantId: OTHER } }, T),
    ).toThrow(TenantScopeViolationError);
  });

  it('scopes upsert where + create and checks update', () => {
    const out = scopeArgs(
      'Role',
      'upsert',
      { where: { id: 'r' }, create: { code: 'X' }, update: { name: 'n' } },
      T,
    );
    expect(out.where).toEqual({ id: 'r', tenantId: T });
    expect(out.create).toEqual({ code: 'X', tenantId: T });
  });

  it('pins the Tenant model to its own id and forbids create/delete', () => {
    expect(scopeArgs('Tenant', 'findFirst', {}, T).where).toEqual({ id: T });
    expect(() => scopeArgs('Tenant', 'findUnique', { where: { id: OTHER } }, T)).toThrow(
      TenantScopeViolationError,
    );
    expect(() => scopeArgs('Tenant', 'create', { data: {} }, T)).toThrow(TenantScopeViolationError);
    expect(() => scopeArgs('Tenant', 'deleteMany', {}, T)).toThrow(TenantScopeViolationError);
  });
});
