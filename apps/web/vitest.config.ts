/**
 * @file apps/web/vitest.config.ts
 *
 * Vitest project for the web app: jsdom + Testing Library. Mirrors the Vite resolve settings
 * (`@/` alias, `@entrygate/source` condition) so tests import the same modules as the app.
 * The root `npm run test` picks this file up through the root vitest projects list.
 */
import { fileURLToPath, URL } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineProject } from 'vitest/config';

export default defineProject({
  plugins: [react()],
  resolve: {
    alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) },
    conditions: ['@entrygate/source', 'module', 'browser', 'development|production'],
  },
  test: {
    name: 'web',
    environment: 'jsdom',
    include: ['src/**/*.spec.{ts,tsx}'],
    setupFiles: ['./src/test/setup.ts'],
    css: false,
    // antd is large; the first import in a worker is slow on a cold cache.
    testTimeout: 20_000,
  },
});
