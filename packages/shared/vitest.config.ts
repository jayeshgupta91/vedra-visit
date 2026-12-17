/**
 * @file packages/shared/vitest.config.ts
 *
 * Vitest project for @entrygate/shared: pure functions and Zod schemas, so a plain Node
 * environment is enough.
 */
import { defineProject } from 'vitest/config';

export default defineProject({
  test: {
    name: 'shared',
    environment: 'node',
    include: ['src/**/*.spec.ts'],
  },
});
