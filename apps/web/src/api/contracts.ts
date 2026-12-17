/**
 * @file api/contracts.ts
 * @module web/api
 *
 * Lazy access to the Zod schemas of `@entrygate/shared`. Zod is about 25 KB gzipped, which the
 * guard tablet must not download just to show a screen (CONVENTIONS §7 budget), so the schemas
 * are loaded on demand:
 *   - the login forms load them when the user submits (they parse the request with the same
 *     schema the API uses);
 *   - response validation is a development/test safety net only (`validateResponse`): production
 *     trusts the typed contract and the server's own validation.
 * The compile-time types (`import type`) cost nothing and are used everywhere.
 */

/** Loads the shared contracts module (Zod schemas) on first use. */
export const loadContracts = () => import('@entrygate/shared');

type SchemaName = 'AuthTokenResponseSchema' | 'AuthUserSchema';

/**
 * Validates an API response against the shared schema in dev and tests; a no-op in production
 * builds (the branch is compiled away together with the dynamic import).
 *
 * @param name - Which schema to use.
 * @param json - The parsed JSON body.
 * @returns The same value (typed by the caller).
 * @throws ZodError in dev/test when the server or the mock drifts from the contract.
 */
export async function validateResponse<T>(name: SchemaName, json: T): Promise<T> {
  if (import.meta.env.DEV) {
    const contracts = await loadContracts();
    contracts[name].parse(json);
  }
  return json;
}
