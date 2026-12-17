/**
 * @file e2e/playwright.config.ts
 *
 * Playwright E2E for Entry Gate against the REAL API and the real DEV database (`entrygate`,
 * seeded with the demo tenant). Nothing is mocked. Run from the repo root: `npm run test:e2e`.
 *
 * Servers (reused when already running, otherwise started and stopped by Playwright; the
 * dev API/Vite of a running demo stack are never restarted or killed):
 *   - API       http://localhost:4100  (`npm start -w @entrygate/api`: the built `dist/`)
 *   - Web dev   http://localhost:5173  (Vite dev server, `/api` proxied to :4100)
 *   - Web prod  http://localhost:4173  (production build + `vite preview`; service worker only
 *                                       runs here, so the PWA test uses it)
 * Projects run in order: `app` (dev server) and `pwa` (preview), then `audit`, which reads the
 * audit trail the other two produced. Single worker: every test shares one database, and the
 * lockout test must not interleave with the others.
 *
 * Preconditions: `npm run db:reset && npm run db:migrate && npm run db:seed`, API built
 * (`npm run build`). `global-setup.ts` re-creates the dedicated lock-test accounts so the suite
 * can be re-run within the 15-minute lock window.
 */
import { fileURLToPath } from 'node:url';
import { defineConfig, devices } from '@playwright/test';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));

export default defineConfig({
  testDir: '.',
  testMatch: '**/*.spec.ts',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: [['list'], ['html', { open: 'never', outputFolder: '../playwright-report' }]],
  outputDir: '../test-results',
  globalSetup: './global-setup.ts',
  use: { trace: 'retain-on-failure', screenshot: 'only-on-failure' },
  projects: [
    {
      name: 'app',
      testIgnore: ['**/pwa.spec.ts', '**/zz-audit.spec.ts', '**/mobile.spec.ts'],
      use: {
        ...devices['Desktop Chrome'],
        baseURL: 'http://localhost:5173',
        // Fake camera for the check-in photo step: auto-accept the prompt, synthetic video feed.
        launchOptions: {
          args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'],
        },
        permissions: ['camera'],
      },
    },
    {
      // Phone layout sweep (mobile.spec.ts): 390x844 touch viewport on the dev server.
      name: 'mobile',
      testMatch: '**/mobile.spec.ts',
      use: {
        ...devices['Desktop Chrome'],
        baseURL: 'http://localhost:5173',
        viewport: { width: 390, height: 844 },
        isMobile: true,
        hasTouch: true,
        deviceScaleFactor: 2,
        launchOptions: {
          args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'],
        },
        permissions: ['camera'],
      },
    },
    {
      name: 'pwa',
      testMatch: '**/pwa.spec.ts',
      use: { ...devices['Desktop Chrome'], baseURL: 'http://localhost:4173' },
    },
    {
      name: 'audit',
      testMatch: '**/zz-audit.spec.ts',
      dependencies: ['app', 'pwa'],
      use: { baseURL: 'http://localhost:4100' },
    },
  ],
  webServer: [
    {
      command: 'npm start -w @entrygate/api',
      cwd: ROOT,
      url: 'http://localhost:4100/api/v1/health',
      reuseExistingServer: true,
      timeout: 60_000,
    },
    {
      command: 'npm run dev -w @entrygate/web -- --strictPort',
      cwd: ROOT,
      url: 'http://localhost:5173/',
      reuseExistingServer: true,
      timeout: 60_000,
    },
    // The production preview (PWA project) needs a full web build. `E2E_SKIP_PREVIEW=1` leaves it
    // out when only the dev-server projects are run (e.g. while the web source is mid-edit).
    ...(process.env['E2E_SKIP_PREVIEW']
      ? []
      : [
          {
            command:
              'npm run build -w @entrygate/web && npm run preview -w @entrygate/web -- --strictPort',
            cwd: ROOT,
            url: 'http://localhost:4173/',
            reuseExistingServer: true,
            timeout: 240_000,
          },
        ]),
  ],
});
