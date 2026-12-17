/**
 * @file api/mock/installMockApi.ts
 * @module web/api/mock
 *
 * DEV ONLY. Switches the API client to the in-app mock server and tells the login page to show
 * the demo hint. Called from main.tsx behind `import.meta.env.DEV && VITE_API_MOCK === 'true'`,
 * which is compiled away in production builds (see vite.config.ts), so neither this file nor
 * the demo credentials can reach a production bundle.
 */
import { setFetchImplementation } from '../client';
import { setMockHint } from '../mockHint';
import { MOCK_HINT } from './mockData';
import { createMockFetch } from './mockServer';

/** Installs the mock API for this page load. */
export function installMockApi(): void {
  setFetchImplementation(createMockFetch());
  setMockHint(MOCK_HINT);
  console.info(
    '[entry-gate] Mock API enabled (VITE_API_MOCK). No server is contacted for /api/v1.',
  );
}
