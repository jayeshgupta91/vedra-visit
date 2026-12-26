/**
 * @file test/renderWithUser.tsx
 * @module web/test
 *
 * Test helper: renders one component with a query client, a fixed logged-in user (a given role,
 * with the default permissions of that role, or an explicit permission list) and a memory router,
 * against the in-app mock API. The lighter sibling of `renderApp` for tests of a single screen or
 * component rather than the whole route table.
 */
import { QueryClientProvider } from '@tanstack/react-query';
import { render } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router';
import { DEFAULT_ROLE_PERMISSIONS, type AuthUser, type RoleCode } from '@entrygate/shared';
import { setFetchImplementation, tokenStore } from '@/api/client';
import { createQueryClient } from '@/api/queryClient';
import { MOCK_SITES, MOCK_TENANT } from '@/api/mock/mockData';
import { createMockFetch } from '@/api/mock/mockServer';
import { AuthContext, type AuthContextValue } from '@/auth/authContext';

/** Ids of the mock demo accounts (`api/mock/mockData.ts`). */
export const MOCK_IDS = {
  admin: '00000000-0000-4000-8000-000000000101',
  security: '00000000-0000-4000-8000-000000000102',
  guard: '00000000-0000-4000-8000-000000000103',
  auditor: '00000000-0000-4000-8000-000000000104',
  director: '00000000-0000-4000-8000-000000000106',
} as const;

/**
 * A user of the given role.
 *
 * @param roleCode - System role whose default permissions the user gets.
 * @param id - User id (use {@link MOCK_IDS}).
 * @param permissions - Overrides the role's default permission list.
 */
export function userOf(
  roleCode: RoleCode,
  id: string,
  permissions?: AuthUser['permissions'],
): AuthUser {
  return {
    id,
    name: 'Test User',
    role: { code: roleCode, name: roleCode },
    permissions: permissions ?? [...DEFAULT_ROLE_PERMISSIONS[roleCode]],
    tenant: { ...MOCK_TENANT },
    sites: MOCK_SITES.map((s) => ({ ...s })),
  };
}

/** Shows the current router location, so tests can assert where a click navigated. */
export function LocationProbe() {
  const location = useLocation();
  return <output data-testid="location">{location.pathname + location.search}</output>;
}

/**
 * Renders `ui` signed in as `user`, with the mock API and a valid mock access token.
 *
 * @param ui - The component under test.
 * @param user - The logged-in user.
 * @param url - Initial router URL.
 * @param wrapFetch - Optional: wraps the mock transport, to force one answer (e.g. a BROKEN checkpoint).
 * @param client - Optional: the query client, for a test that refetches by hand.
 */
export function renderWithUser(
  ui: React.ReactNode,
  user: AuthUser,
  url = '/',
  wrapFetch?: (mock: ReturnType<typeof createMockFetch>) => ReturnType<typeof createMockFetch>,
  client = createQueryClient(),
) {
  const mock = createMockFetch({ latencyMs: 0 });
  setFetchImplementation(wrapFetch ? wrapFetch(mock) : mock);
  tokenStore.set(`mock.${user.id}.${Date.now()}`);
  const value: AuthContextValue = {
    status: 'authenticated',
    user,
    login: () => Promise.reject(new Error('unused')),
    logout: () => Promise.resolve(),
  };
  return render(
    <QueryClientProvider client={client}>
      <AuthContext value={value}>
        <MemoryRouter initialEntries={[url]}>
          {ui}
          <LocationProbe />
        </MemoryRouter>
      </AuthContext>
    </QueryClientProvider>,
  );
}

/** Resets the mock transport and token between tests. */
export function resetTestApi(): void {
  tokenStore.clear();
  setFetchImplementation(null);
}
