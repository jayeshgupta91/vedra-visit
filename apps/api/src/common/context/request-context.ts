/**
 * @file request-context.ts
 * @module common/context
 *
 * Per-request (or per-job) context in an `AsyncLocalStorage` (SYSTEM_DESIGN §11.6): request id,
 * tenant, actor, IP, user agent, device and gate. Services and AuditService read it from here,
 * so nobody passes "who/where" through every method signature, and a service can never be
 * handed a tenant id from a request body (CONVENTIONS §3).
 *
 * Lifecycle of the store for an HTTP request:
 *   1. `requestContextMiddleware` creates it with an anonymous PUBLIC actor and the transport
 *      facts (request id, IP, UA, device id, requested gate id).
 *   2. `JwtAuthGuard` fills in tenant + USER actor (and the validated gate/site) for
 *      authenticated routes; the auth service does the same after a successful login.
 *   3. Everything that runs inside the request (including awaited promises) sees the same store.
 *
 * Jobs and boot code have no HTTP request: they wrap their work in {@link RequestContext.runAsSystem},
 * which gives them a SYSTEM actor and a fresh request id.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { ActorType } from '@entrygate/shared';
import { v7 as uuidv7 } from 'uuid';

/** Who is performing the current action, as recorded in the audit trail (§11.2). */
export interface Actor {
  /** USER (logged in), SYSTEM (jobs/boot), PUBLIC (not logged in), API (Phase 3). */
  type: ActorType;
  userId: string | null;
  /** Display name at the moment of the action (kept in the audit row even after renames). */
  name: string | null;
  /** Role code at the moment of the action. */
  roleCode: string | null;
}

/** The authenticated user of a request, as loaded by `JwtAuthGuard`. */
export interface Principal {
  userId: string;
  tenantId: string;
  name: string;
  roleCode: string;
  /** Effective permission codes from `role_permissions` (authoritative, loaded per request). */
  permissions: ReadonlySet<string>;
  /** Sites the user may act on (`users.site_ids`). */
  siteIds: readonly string[];
  /** Refresh-token family of this session (JWT `sid` claim). */
  sessionId: string;
}

/** Everything the context holds. Mutable: the auth guard fills it in after the middleware. */
export interface RequestContextStore {
  /** Correlates all audit rows and log lines of one action (`x-request-id` or generated). */
  requestId: string;
  /** Tenant of the current actor; null until authentication (or for system-wide work). */
  tenantId: string | null;
  actor: Actor;
  /** Set by `JwtAuthGuard` on authenticated requests. */
  principal: Principal | null;
  ip: string | null;
  userAgent: string | null;
  /** Installed-PWA device id from the `x-device-id` header (client-chosen, not trusted). */
  deviceId: string | null;
  /**
   * Raw `x-gate-id` header (format-checked only). It becomes {@link gateId} once
   * `JwtAuthGuard` has checked that the gate belongs to the user's tenant and sites.
   */
  requestedGateId: string | null;
  /** Validated gate of the request (guard devices), and its site. */
  gateId: string | null;
  siteId: string | null;
}

/** The anonymous actor of an unauthenticated request. */
export const PUBLIC_ACTOR: Readonly<Actor> = Object.freeze({
  type: ActorType.PUBLIC,
  userId: null,
  name: null,
  roleCode: null,
});

const storage = new AsyncLocalStorage<RequestContextStore>();

/**
 * Creates a store with default (empty) values; used by the middleware and by jobs.
 *
 * @param partial - Values to set.
 * @returns A new store.
 */
export function createContextStore(
  partial: Partial<RequestContextStore> = {},
): RequestContextStore {
  return {
    requestId: uuidv7(),
    tenantId: null,
    actor: { ...PUBLIC_ACTOR },
    principal: null,
    ip: null,
    userAgent: null,
    deviceId: null,
    requestedGateId: null,
    gateId: null,
    siteId: null,
    ...partial,
  };
}

/** Thrown when code that needs a context (or a tenant) runs outside one: a programming error. */
export class MissingContextError extends Error {
  /** @param what - What was missing, for the log. */
  constructor(what: string) {
    super(`RequestContext: ${what}`);
    this.name = 'MissingContextError';
  }
}

/**
 * Static accessor for the current context. Static rather than an injectable so that plain
 * functions (Prisma extensions, helpers) can use it too.
 */
export class RequestContext {
  /**
   * Runs `fn` with `store` as the current context (and everything it awaits).
   *
   * @param store - The context.
   * @param fn    - Work to run.
   * @returns What `fn` returns.
   */
  static run<T>(store: RequestContextStore, fn: () => T): T {
    return storage.run(store, fn);
  }

  /**
   * Runs `fn` as the SYSTEM actor (scheduled jobs, boot tasks), with a fresh request id.
   *
   * @param fn      - Work to run.
   * @param options - `tenantId` when the job works on one tenant; `name` labels the actor
   *                  in the audit trail (e.g. the job name). Defaults to "system".
   * @returns What `fn` returns.
   */
  static runAsSystem<T>(fn: () => T, options: { tenantId?: string; name?: string } = {}): T {
    const store = createContextStore({
      tenantId: options.tenantId ?? null,
      actor: {
        type: ActorType.SYSTEM,
        userId: null,
        name: options.name ?? 'system',
        roleCode: null,
      },
    });
    return storage.run(store, fn);
  }

  /** @returns The current store, or undefined outside any context. */
  static current(): RequestContextStore | undefined {
    return storage.getStore();
  }

  /**
   * @returns The current store.
   * @throws MissingContextError outside a request or job context.
   */
  static get(): RequestContextStore {
    const store = storage.getStore();
    if (!store) throw new MissingContextError('no context (code ran outside a request or job)');
    return store;
  }

  /**
   * The tenant every query of this request must be scoped to.
   *
   * @returns The tenant id.
   * @throws MissingContextError when the context has no tenant yet (e.g. before login).
   */
  static requireTenantId(): string {
    const tenantId = RequestContext.get().tenantId;
    if (!tenantId) throw new MissingContextError('no tenant in context');
    return tenantId;
  }

  /**
   * Sets the tenant once it is known (after authentication or login). Changing an already set
   * tenant is refused: one request acts for exactly one tenant, so a second value means a bug
   * or a cross-tenant attempt.
   *
   * @param tenantId - The tenant id.
   * @throws MissingContextError outside a context; Error when a different tenant is already set.
   */
  static setTenant(tenantId: string): void {
    const store = RequestContext.get();
    if (store.tenantId && store.tenantId !== tenantId) {
      throw new Error('RequestContext: the tenant of a request cannot change');
    }
    store.tenantId = tenantId;
  }

  /**
   * Sets the actor (e.g. after a successful login, so the `AUTH.LOGGED_IN` row names the user).
   *
   * @param actor - The new actor.
   */
  static setActor(actor: Actor): void {
    RequestContext.get().actor = { ...actor };
  }

  /**
   * Sets the authenticated principal, and with it the tenant and USER actor.
   *
   * @param principal - Loaded by `JwtAuthGuard`.
   */
  static setPrincipal(principal: Principal): void {
    RequestContext.setTenant(principal.tenantId);
    const store = RequestContext.get();
    store.principal = principal;
    store.actor = {
      type: ActorType.USER,
      userId: principal.userId,
      name: principal.name,
      roleCode: principal.roleCode,
    };
  }

  /**
   * Sets the validated gate and its site.
   *
   * @param location - Gate and site ids (both null to clear).
   */
  static setLocation(location: { gateId: string | null; siteId: string | null }): void {
    const store = RequestContext.get();
    store.gateId = location.gateId;
    store.siteId = location.siteId;
  }
}
