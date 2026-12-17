/**
 * @file test/renderApp.tsx
 * @module web/test
 *
 * Test helper: renders the real route table inside the real provider stack (labels, theme, query
 * client, auth) against the in-app mock API, starting at a given URL. Tests therefore exercise
 * exactly what the browser runs, minus the network.
 */
import { render } from '@testing-library/react';
import { RouterProvider } from 'react-router/dom';
import { Providers } from '@/app/Providers';
import { createTestRouter } from '@/app/routes';
import { createQueryClient } from '@/api/queryClient';
import { setFetchImplementation, tokenStore } from '@/api/client';
import { createMockFetch } from '@/api/mock/mockServer';

/** Resets module state between tests (token, transport). */
export function resetApiState(): void {
  tokenStore.clear();
  setFetchImplementation(null);
}

/**
 * Renders the app at `url` with the mock API (no latency).
 *
 * @param url - Initial URL, e.g. `/login`.
 * @returns The Testing Library result plus the router (for location assertions).
 */
export function renderApp(url: string) {
  setFetchImplementation(createMockFetch({ latencyMs: 0 }));
  const router = createTestRouter([url]);
  const result = render(
    <Providers queryClient={createQueryClient()}>
      <RouterProvider router={router} />
    </Providers>,
  );
  return { ...result, router };
}
