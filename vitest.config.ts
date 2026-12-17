/**
 * @file vitest.config.ts
 *
 * Entry Gate: root Vitest config (`npm run test`). It only lists the workspace projects;
 * each workspace owns its own `vitest.config.ts` (environment, setup files, plugins).
 * apps/web is picked up automatically as soon as frontend-dev adds its vitest.config.ts.
 * `npm run test` runs everything, including the API integration tests (`api-int`), which need
 * the local entrygate_test database; `npm run test:unit` / `test:int` run one side only.
 */
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    projects: [
      'packages/*/vitest.config.ts',
      'apps/*/vitest.config.ts',
      // API integration tests against entrygate_test (needs the local Postgres, SETUP §4).
      'apps/api/vitest.integration.config.ts',
    ],
  },
});
