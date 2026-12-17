/**
 * @file test/route-audit-coverage.int-spec.ts
 * @module api/test
 *
 * Risk covered (SYSTEM_DESIGN §15 audit list, CLAUDE.md rule 3): "every write route produces an
 * audit row". The test enumerates every route the real Nest app registers and fails when a
 * non-GET route is not listed in WRITE_ROUTE_AUDIT below. A developer who adds a write
 * endpoint is therefore forced to state its audit action (or the reason it has none) here.
 * Entries are checked in both directions: a stale entry (route removed) also fails, and every
 * named action must exist in the shared AUDIT_ACTIONS list.
 *
 * What this does NOT prove: that the route really writes the row. The behavioural proof lives in
 * auth.int-spec.ts / audit.int-spec.ts (login, pin-login, logout, integrity/verify) and
 * visits.int-spec.ts (visitor types, files, visits, approvals), admin-users.int-spec.ts (people
 * administration), security-features.int-spec.ts (watchlist, visit edit, audit export),
 * org-admin.int-spec.ts (sites, gates, roles, employee import); this file is the safety net
 * that stops a new route from slipping through. A dry-run import writes nothing and records
 * nothing; only an applied import records ADMIN.EMPLOYEES_IMPORTED.
 */
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { RequestMethod } from '@nestjs/common';
import { DiscoveryService, ModulesContainer } from '@nestjs/core';
import { AUDIT_ACTIONS } from '@entrygate/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { IS_PUBLIC_KEY } from '../src/common/auth/auth.decorators.js';
import { type TestApp, createTestApp } from './helpers.js';

/** Audit expectation of one write route: an action, or a documented reason for none. */
type Expectation = { actions: string[] } | { none: string };

/** Every non-GET route of the API and what it records. Keep in sync with new modules. */
const WRITE_ROUTE_AUDIT: Record<string, Expectation> = {
  'POST /auth/login': { actions: ['AUTH.LOGGED_IN', 'AUTH.LOGIN_FAILED', 'AUTH.ACCOUNT_LOCKED'] },
  'POST /auth/pin-login': {
    actions: ['AUTH.LOGGED_IN', 'AUTH.LOGIN_FAILED', 'AUTH.ACCOUNT_LOCKED'],
  },
  'POST /auth/logout': { actions: ['AUTH.LOGGED_OUT'] },
  'POST /auth/refresh': {
    none: 'token rotation is deliberately not audited (ADR-017); reuse is: SECURITY.REFRESH_TOKEN_REUSED',
  },
  'POST /audit/integrity/verify': { actions: ['SYSTEM.AUDIT_CHAIN_VERIFIED'] },
  // Demo track (DEMO_PLAN §3); behaviour proven in visits.int-spec.ts.
  'POST /admin/visitor-types': {
    actions: ['CONFIG.VISITOR_TYPE_CREATED', 'CONFIG.FORM_PUBLISHED'],
  },
  'PUT /admin/visitor-types/:id': { actions: ['CONFIG.VISITOR_TYPE_UPDATED'] },
  'PUT /admin/visitor-types/:id/form': { actions: ['CONFIG.FORM_PUBLISHED'] },
  'POST /files': { actions: ['VISIT.PHOTO_UPLOADED'] },
  'POST /visits': {
    actions: ['VISIT.CHECKED_IN', 'VISIT.APPROVAL_REQUESTED', 'VISIT.BLOCKED', 'WATCHLIST.MATCHED'],
  },
  'POST /visits/checkout': { actions: ['VISIT.CHECKED_OUT'] },
  'PUT /admin/settings/visitor-identifier': { actions: ['CONFIG.VISITOR_IDENTIFIER_CHANGED'] },
  'POST /visits/:id/override': { actions: ['VISIT.OVERRIDDEN', 'VISIT.CHECKED_IN'] },
  'POST /approvals/:visitId/decision': {
    actions: ['APPROVAL.APPROVED', 'APPROVAL.REJECTED', 'VISIT.CHECKED_IN'],
  },
  // People administration (ADR-025); behaviour proven in admin-users.int-spec.ts.
  'POST /admin/users': { actions: ['ADMIN.USER_CREATED'] },
  'PUT /admin/users/:id': { actions: ['ADMIN.USER_UPDATED', 'AUTH.SESSION_REVOKED'] },
  'POST /admin/users/:id/password': {
    actions: ['ADMIN.USER_PASSWORD_RESET', 'AUTH.SESSION_REVOKED'],
  },
  'POST /admin/users/:id/pin': { actions: ['ADMIN.USER_PIN_RESET', 'AUTH.SESSION_REVOKED'] },
  'POST /admin/users/:id/status': {
    actions: ['ADMIN.USER_DEACTIVATED', 'ADMIN.USER_REACTIVATED', 'AUTH.SESSION_REVOKED'],
  },
  'POST /admin/users/:id/unlock': { actions: ['ADMIN.USER_UNLOCKED'] },
  'POST /admin/employees': { actions: ['ADMIN.EMPLOYEE_CREATED', 'ADMIN.USER_CREATED'] },
  'PUT /admin/employees/:id': { actions: ['ADMIN.EMPLOYEE_UPDATED', 'ADMIN.USER_UPDATED'] },
  'POST /admin/employees/:id/pin': {
    actions: ['ADMIN.USER_CREATED', 'ADMIN.USER_PIN_RESET', 'AUTH.SESSION_REVOKED'],
  },
  'POST /admin/employees/:id/status': {
    actions: [
      'ADMIN.EMPLOYEE_DEACTIVATED',
      'ADMIN.EMPLOYEE_REACTIVATED',
      'ADMIN.USER_DEACTIVATED',
      'ADMIN.USER_REACTIVATED',
      'AUTH.SESSION_REVOKED',
    ],
  },
  // Security supervisor features (ADR-026); behaviour proven in security-features.int-spec.ts.
  'POST /watchlist': { actions: ['WATCHLIST.ENTRY_ADDED'] },
  'PUT /watchlist/:id': { actions: ['WATCHLIST.ENTRY_UPDATED'] },
  'POST /watchlist/:id/status': {
    actions: ['WATCHLIST.ENTRY_DEACTIVATED', 'WATCHLIST.ENTRY_REACTIVATED'],
  },
  'PATCH /visits/:id': { actions: ['VISIT.EDITED'] },
  // Organisation set-up (ADR-027); behaviour proven in org-admin.int-spec.ts.
  'POST /admin/sites': { actions: ['ADMIN.SITE_CREATED'] },
  'PUT /admin/sites/:id': { actions: ['ADMIN.SITE_UPDATED'] },
  'POST /admin/sites/:id/status': {
    actions: ['ADMIN.SITE_DEACTIVATED', 'ADMIN.SITE_REACTIVATED'],
  },
  'POST /admin/sites/:siteId/gates': { actions: ['ADMIN.GATE_CREATED'] },
  'PUT /admin/gates/:id': { actions: ['ADMIN.GATE_UPDATED'] },
  'POST /admin/gates/:id/status': {
    actions: ['ADMIN.GATE_DEACTIVATED', 'ADMIN.GATE_REACTIVATED'],
  },
  'POST /admin/roles': { actions: ['ADMIN.ROLE_CREATED', 'SECURITY.PERMISSION_DENIED'] },
  'PUT /admin/roles/:id': { actions: ['ADMIN.ROLE_UPDATED', 'SECURITY.PERMISSION_DENIED'] },
  'DELETE /admin/roles/:id': { actions: ['ADMIN.ROLE_DELETED'] },
  'POST /admin/employees/import': {
    actions: ['ADMIN.EMPLOYEES_IMPORTED'],
  },
};

/** A discovered route. */
interface Route {
  method: string;
  path: string;
  isPublic: boolean;
}

let t: TestApp;

beforeAll(async () => {
  t = await createTestApp();
});

afterAll(async () => {
  await t.app.close();
});

/** Reads method + path of every controller handler through Nest's own metadata. */
function discoverRoutes(app: TestApp): Route[] {
  // DiscoveryModule is not imported by the app, so build the service from the module graph.
  const discovery = new DiscoveryService(app.app.get(ModulesContainer, { strict: false }));
  const routes: Route[] = [];
  for (const wrapper of discovery.getControllers()) {
    const instance = wrapper.instance as object | null;
    const type = wrapper.metatype;
    if (!instance || !type) continue;
    const prefix = String(Reflect.getMetadata(PATH_METADATA, type) ?? '');
    const classPublic = Reflect.getMetadata(IS_PUBLIC_KEY, type) === true;
    const proto = Object.getPrototypeOf(instance) as Record<string, unknown>;
    for (const name of Object.getOwnPropertyNames(proto)) {
      const handler = proto[name];
      if (typeof handler !== 'function') continue;
      const method = Reflect.getMetadata(METHOD_METADATA, handler) as RequestMethod | undefined;
      if (method === undefined) continue;
      const sub = String(Reflect.getMetadata(PATH_METADATA, handler) ?? '');
      routes.push({
        method: RequestMethod[method] ?? String(method),
        path: `/${[prefix, sub].filter((p) => p && p !== '/').join('/')}`,
        isPublic: classPublic || Reflect.getMetadata(IS_PUBLIC_KEY, handler) === true,
      });
    }
  }
  return routes;
}

describe('every write route has an audit expectation', () => {
  it('finds the known routes (guards against a broken discovery)', () => {
    const keys = discoverRoutes(t).map((r) => `${r.method} ${r.path}`);
    expect(keys).toContain('POST /auth/login');
    expect(keys).toContain('GET /health');
    expect(keys.length).toBeGreaterThanOrEqual(8);
  });

  it('every non-GET route is registered in WRITE_ROUTE_AUDIT', () => {
    const writes = discoverRoutes(t)
      .filter((r) => r.method !== 'GET')
      .map((r) => `${r.method} ${r.path}`);
    const missing = writes.filter((key) => !(key in WRITE_ROUTE_AUDIT));
    expect(missing, `write routes without an audit expectation: ${missing.join(', ')}`).toEqual([]);
  });

  it('has no stale entries for routes that no longer exist', () => {
    const all = new Set(discoverRoutes(t).map((r) => `${r.method} ${r.path}`));
    const stale = Object.keys(WRITE_ROUTE_AUDIT).filter((key) => !all.has(key));
    expect(stale).toEqual([]);
  });

  it('names only real audit actions and gives a reason when there is none', () => {
    const known = new Set<string>(AUDIT_ACTIONS);
    for (const [key, expectation] of Object.entries(WRITE_ROUTE_AUDIT)) {
      if ('actions' in expectation) {
        expect(expectation.actions.length, key).toBeGreaterThan(0);
        for (const action of expectation.actions) expect(known.has(action), action).toBe(true);
      } else {
        expect(expectation.none.length, key).toBeGreaterThan(10);
      }
    }
  });

  it('only auth routes and health are public: every other route needs a token', () => {
    const publicRoutes = discoverRoutes(t)
      .filter((r) => r.isPublic)
      .map((r) => r.path)
      .sort();
    expect(publicRoutes).toEqual(
      ['/auth/login', '/auth/logout', '/auth/pin-login', '/auth/refresh', '/health'].sort(),
    );
  });
});
