/**
 * @file apps/api/vitest.config.ts
 *
 * Vitest project for the API unit tests (`*.spec.ts` next to the code, CONVENTIONS §8).
 * - Resolves @entrygate/shared to its TypeScript source ("@entrygate/source" export condition),
 *   so tests never need a prior `npm run build` (ADR-012).
 * - Nest DI needs `emitDecoratorMetadata`; Vite 8's Oxc transformer emits it when the tsconfig
 *   enables it (verified by health.controller.spec.ts, which builds a real testing module).
 * Integration tests against entrygate_test (apps/api/test/) get their own project later.
 */
import { defineProject } from 'vitest/config';

// Vite's default SSR conditions, with our source condition first.
const conditions = ['@entrygate/source', 'module', 'node', 'development|production'];

export default defineProject({
  resolve: { conditions },
  ssr: { resolve: { conditions } },
  test: {
    name: 'api',
    environment: 'node',
    include: ['src/**/*.spec.ts'],
  },
});
