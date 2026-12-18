/**
 * @file api/mock/mockServer.ts
 * @module web/api/mock
 *
 * DEV ONLY. A fetch-compatible implementation of the Step 1 API contract (ROADMAP §3.1):
 * login, PIN login, refresh, logout, /me, /health, with the contract error codes
 * (INVALID_CREDENTIALS 401, ACCOUNT_AMBIGUOUS 409, ACCOUNT_LOCKED 423, RATE_LIMITED 429, VALIDATION_FAILED 400).
 * It lets the whole UI be clicked through before the real auth module exists (wave 3).
 *
 * How it stands in for the real server:
 *   - the "refresh cookie" is a value in sessionStorage (dev-only demo data, no real secrets);
 *   - access tokens are `mock.<userId>.<issuedAtMs>` and expire after `expiresIn` seconds, so the
 *     401 → refresh → retry path is exercised;
 *   - 5 wrong attempts for the same login lock it (423) until the page is reloaded;
 *   - every response body is validated with the shared Zod schemas, so the mock cannot drift
 *     from the contract.
 * Created with `createMockFetch()` so each test gets isolated state.
 */
import {
  AuthTokenResponseSchema,
  DEFAULT_ROLE_PERMISSIONS,
  ErrorCode,
  LoginRequestSchema,
  PinLoginRequestSchema,
  type AuthUser,
  type Permission,
  type RoleCode,
} from '@entrygate/shared';
import { API_BASE } from '../client';
import { handleAdmin7Api } from './mockAdmin7';
import { handleAdminUsersApi } from './mockAdminUsers';
import { handleConfigApi } from './mockConfig';
import { handleInvitesApi } from './mockInvites';
import { afterMockRequest, handleLiveApi } from './mockLive';
import { emitMockEvent } from './mockEvents';
import { handleOrgAdminApi } from './mockOrgAdmin';
import { handleSecurityApi } from './mockSecurity';
import { handleVisitsApi } from './mockVisits';
import { MOCK_ACCOUNTS, MOCK_SITES, MOCK_TENANT, SHARED_EMAIL, type MockAccount } from './mockData';

const SESSION_KEY = 'eg.mock.session';
const ACCESS_TOKEN_SECONDS = 900;
const MAX_FAILURES = 5;

/** Options of {@link createMockFetch}. */
export interface MockFetchOptions {
  /** Artificial network delay in ms (default 250) so loading states are visible. */
  latencyMs?: number;
  /** Access token lifetime in seconds (tests use a tiny value to force a refresh). */
  expiresIn?: number;
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function error(status: number, code: string, message: string, details?: unknown): Response {
  return json(status, { code, message, ...(details === undefined ? {} : { details }) });
}

function toUser(account: MockAccount): AuthUser {
  const permissions: readonly Permission[] =
    DEFAULT_ROLE_PERMISSIONS[account.roleCode as RoleCode] ?? [];
  return {
    id: account.id,
    name: account.name,
    role: { code: account.roleCode, name: account.roleName },
    permissions: [...permissions],
    tenant: { ...MOCK_TENANT },
    sites: MOCK_SITES.map((s) => ({ ...s })),
    ...(account.employeeId ? { employeeId: account.employeeId } : {}),
  };
}

function readSession(): string | null {
  try {
    return sessionStorage.getItem(SESSION_KEY);
  } catch {
    return null;
  }
}

function writeSession(id: string | null): void {
  try {
    if (id) sessionStorage.setItem(SESSION_KEY, id);
    else sessionStorage.removeItem(SESSION_KEY);
  } catch {
    // sessionStorage unavailable: the session just won't survive a reload.
  }
}

/**
 * Tells the other tabs what changed, like the real server's event stream (live/LiveSync.tsx): a
 * successful write to configuration sends `config.changed`, one to a visit or approval sends
 * `visit.updated`. Payloads carry ids only; the placeholder ids are enough for the screens, which
 * refetch what they show.
 */
function broadcastChange(method: string, path: string, status: number): void {
  if (method === 'GET' || status >= 300) return;
  const site = MOCK_SITES[0]?.id ?? null;
  if (
    /^\/admin\/(config|forms|checkin-flows|badge-templates|lookups|labels|visitor-types|approval-policies|notification-rules|notification-templates|channels|presets)/.test(
      path,
    )
  ) {
    emitMockEvent('config.changed', { version: Date.now(), siteId: null });
  } else if (path.startsWith('/invites')) {
    emitMockEvent('invite.updated', {
      inviteId: '00000000-0000-4000-8000-000000000000',
      siteId: site,
    });
  } else if (path.startsWith('/visits') || path.startsWith('/approvals')) {
    emitMockEvent('visit.updated', {
      visitId: '00000000-0000-4000-8000-000000000000',
      siteId: site,
      status: 'UPDATED',
    });
  }
}

/**
 * Creates a mock `fetch`. Requests outside `/api/v1` fall through to the real `fetch`.
 *
 * @param options - Latency and token lifetime.
 * @returns A function usable with `setFetchImplementation`.
 */
export function createMockFetch(options: MockFetchOptions = {}) {
  const latencyMs = options.latencyMs ?? 250;
  const expiresIn = options.expiresIn ?? ACCESS_TOKEN_SECONDS;
  const failures = new Map<string, number>();

  const issue = (account: MockAccount): Response => {
    writeSession(account.id);
    const body = AuthTokenResponseSchema.parse({
      accessToken: `mock.${account.id}.${Date.now()}`,
      expiresIn,
      user: toUser(account),
    });
    return json(200, body);
  };

  /** Shared wrong-credentials / lockout bookkeeping for both login methods. */
  const checkAttempt = (identity: string, ok: boolean): Response | null => {
    const count = failures.get(identity) ?? 0;
    if (count >= MAX_FAILURES) {
      return error(423, ErrorCode.ACCOUNT_LOCKED, 'Too many failed attempts. Try again later.');
    }
    if (!ok) {
      failures.set(identity, count + 1);
      return error(401, ErrorCode.INVALID_CREDENTIALS, 'Invalid credentials');
    }
    failures.delete(identity);
    return null;
  };

  const accountForToken = (header: string | null): MockAccount | null => {
    const match = /^Bearer mock\.([\w-]+)\.(\d+)$/.exec(header ?? '');
    if (!match) return null;
    const issuedAt = Number(match[2]);
    if (Date.now() - issuedAt > expiresIn * 1000) return null;
    return MOCK_ACCOUNTS.find((a) => a.id === match[1]) ?? null;
  };

  const handle = (
    method: string,
    path: string,
    headers: Headers,
    body: unknown,
    query: URLSearchParams,
  ): Response => {
    if (method === 'GET' && path === '/health') return json(200, { status: 'ok', db: 'ok' });

    if (method === 'POST' && path === '/auth/login') {
      const parsed = LoginRequestSchema.safeParse(body);
      if (!parsed.success) {
        return error(
          400,
          ErrorCode.VALIDATION_FAILED,
          'Validation failed',
          parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
        );
      }
      const { email, password, tenantSlug } = parsed.data;
      if (email === 'ratelimit@demo.local') {
        return error(429, ErrorCode.RATE_LIMITED, 'Too many requests');
      }
      if (email === 'locked@demo.local') {
        return error(423, ErrorCode.ACCOUNT_LOCKED, 'Account locked');
      }
      const account = MOCK_ACCOUNTS.find((a) => a.email === email);
      // Like the real API (ADR-015): a shared email with the right password but no organisation
      // code is 409; with a code, the lookup is restricted to that organisation.
      if (email === SHARED_EMAIL && !tenantSlug && account?.password === password) {
        return error(409, ErrorCode.ACCOUNT_AMBIGUOUS, 'Enter your organisation code');
      }
      const inScope = !tenantSlug || tenantSlug === MOCK_TENANT.slug;
      const blocked = checkAttempt(`email:${email}`, inScope && account?.password === password);
      return blocked ?? issue(account as MockAccount);
    }

    if (method === 'POST' && path === '/auth/pin-login') {
      const parsed = PinLoginRequestSchema.safeParse(body);
      if (!parsed.success) {
        return error(
          400,
          ErrorCode.VALIDATION_FAILED,
          'Validation failed',
          parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
        );
      }
      const { tenantSlug, employeeCode, pin } = parsed.data;
      const account =
        tenantSlug === MOCK_TENANT.slug
          ? MOCK_ACCOUNTS.find((a) => a.employeeCode?.toLowerCase() === employeeCode.toLowerCase())
          : undefined;
      const blocked = checkAttempt(
        `pin:${tenantSlug}:${employeeCode.toLowerCase()}`,
        account?.pin === pin,
      );
      return blocked ?? issue(account as MockAccount);
    }

    if (method === 'POST' && path === '/auth/refresh') {
      const id = readSession();
      const account = MOCK_ACCOUNTS.find((a) => a.id === id);
      return account ? issue(account) : error(401, ErrorCode.UNAUTHENTICATED, 'No valid session');
    }

    if (method === 'POST' && path === '/auth/logout') {
      writeSession(null);
      return new Response(null, { status: 204 });
    }

    if (method === 'GET' && path === '/me') {
      const account = accountForToken(headers.get('Authorization'));
      return account
        ? json(200, toUser(account))
        : error(401, ErrorCode.UNAUTHENTICATED, 'Not logged in');
    }

    // Demo-track endpoints (visits, approvals, reports, audit...): need a logged-in account.
    const account = accountForToken(headers.get('Authorization'));
    if (account) {
      const request = { method, path, query, headers, body, account };
      // Org set-up first (sites, roles, import, the gate list), then people admin (it also answers
      // the host picker from the same employee state).
      // Invites first: `/visits/expected` and the invited arrival must not fall into the visit-id routes.
      const response =
        handleInvitesApi(request) ??
        handleAdmin7Api(request) ??
        handleConfigApi(request) ??
        handleOrgAdminApi(request) ??
        handleAdminUsersApi(request) ??
        handleSecurityApi(request) ??
        handleLiveApi(request) ??
        handleVisitsApi(request);
      if (response) {
        // Notifications a real server's router would create (host asked, guards told).
        afterMockRequest(request, response.status);
        return response;
      }
    } else if (path !== '/me' && !path.startsWith('/auth/')) {
      return error(401, ErrorCode.UNAUTHENTICATED, 'Not logged in');
    }

    return error(404, ErrorCode.NOT_FOUND, `No mock for ${method} ${path}`);
  };

  return async function mockFetch(input: string, init?: RequestInit): Promise<Response> {
    if (!input.startsWith(API_BASE)) return fetch(input, init);
    if (latencyMs > 0) await new Promise((resolve) => setTimeout(resolve, latencyMs));
    const [path = '', queryString = ''] = input.slice(API_BASE.length).split('?');
    const headers = new Headers(init?.headers);
    const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined;
    const method = (init?.method ?? 'GET').toUpperCase();
    const response = handle(method, path, headers, body, new URLSearchParams(queryString));
    broadcastChange(method, path, response.status);
    return response;
  };
}
