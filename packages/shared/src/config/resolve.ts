/**
 * @file config/resolve.ts
 * @module shared/config
 *
 * The pure scope-inheritance rule of the config engine (SYSTEM_DESIGN §5.2, ADR-032): given the
 * overrides stored for one key and the scope of a screen/request, pick the most specific value.
 * Order: GATE → SITE → VISITOR_TYPE → ROLE → TENANT → registry default; a scope only counts when
 * the key's registry entry allows it. Shared so the Config Studio can show "inherited from
 * Site HQ" with exactly the API's logic.
 */
import { CONFIG_SCOPE_PRECEDENCE, type ConfigScopeType } from './codes.js';

/** The scope ids of a resolution (only tenant is mandatory). */
export interface ConfigScope {
  tenantId: string;
  siteId?: string | null;
  gateId?: string | null;
  visitorTypeId?: string | null;
  roleId?: string | null;
}

/** One stored override (decoded). */
export interface ConfigOverride<T = unknown> {
  scopeType: ConfigScopeType;
  scopeId: string;
  value: T;
}

/** Where a resolved value comes from. */
export type ConfigSource = { scopeType: ConfigScopeType; scopeId: string } | 'DEFAULT';

/** Result of {@link resolveOverride}. */
export interface ResolvedConfig<T> {
  value: T;
  source: ConfigSource;
}

/**
 * The scope id a scope type takes in a given resolution scope.
 *
 * @param scope - Resolution scope.
 * @param type  - Scope type.
 * @returns The id, or null when the scope does not name one.
 */
export function scopeIdFor(scope: ConfigScope, type: ConfigScopeType): string | null {
  switch (type) {
    case 'TENANT':
      return scope.tenantId;
    case 'SITE':
      return scope.siteId ?? null;
    case 'GATE':
      return scope.gateId ?? null;
    case 'VISITOR_TYPE':
      return scope.visitorTypeId ?? null;
    case 'ROLE':
      return scope.roleId ?? null;
  }
}

/**
 * Picks the most specific override for a scope.
 *
 * @param overrides     - Every stored override of ONE key (any scopes, any order).
 * @param scope         - The resolution scope.
 * @param allowedScopes - The key's registry scopes (others are ignored, e.g. a stale row).
 * @param fallback      - The registry default.
 * @returns The value and where it came from.
 */
export function resolveOverride<T>(
  overrides: readonly ConfigOverride<T>[],
  scope: ConfigScope,
  allowedScopes: readonly ConfigScopeType[],
  fallback: T,
): ResolvedConfig<T> {
  for (const type of CONFIG_SCOPE_PRECEDENCE) {
    if (!allowedScopes.includes(type)) continue;
    const id = scopeIdFor(scope, type);
    if (!id) continue;
    const hit = overrides.find(
      (o) => o.scopeType === type && o.scopeId.toLowerCase() === id.toLowerCase(),
    );
    if (hit) return { value: hit.value, source: { scopeType: type, scopeId: hit.scopeId } };
  }
  return { value: fallback, source: 'DEFAULT' };
}
