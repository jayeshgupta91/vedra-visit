/**
 * @file eslint.config.mjs
 *
 * Entry Gate: ESLint flat config for the whole monorepo (`npm run lint`).
 * - TypeScript files get type-aware rules (typescript-eslint `projectService`, which finds the
 *   nearest tsconfig.json of each workspace).
 * - Plain JS/MJS scripts get the same rules without type information.
 * - `apps/web` gets the React hooks / refresh rules (frontend-dev adds its tsconfig in wave 2).
 * - Prettier owns formatting, so stylistic rules are switched off (eslint-config-prettier).
 */
import js from '@eslint/js';
import prettier from 'eslint-config-prettier';
import reactHooks from 'eslint-plugin-react-hooks';
import reactRefresh from 'eslint-plugin-react-refresh';
import globals from 'globals';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  {
    ignores: [
      '**/node_modules/**',
      '**/dist/**',
      '**/coverage/**',
      '**/dev-dist/**',
      // Playwright output (HTML report, traces, screenshots) is generated.
      '**/playwright-report/**',
      '**/test-results/**',
      // Prisma output is generated code; it is regenerated on every `prisma generate`.
      'apps/api/src/generated/**',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommendedTypeChecked,
  {
    languageOptions: {
      globals: { ...globals.node },
      parserOptions: {
        projectService: {
          // Root-level TS config files are not part of any workspace tsconfig.
          allowDefaultProject: ['vitest.config.ts'],
        },
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      // CONVENTIONS §2: no `any`; use `unknown` + narrowing.
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/no-non-null-assertion': 'warn',
      '@typescript-eslint/consistent-type-imports': [
        'error',
        // Nest DI reads constructor parameter types at runtime (emitDecoratorMetadata), so an
        // injected class must stay a value import; only fix imports that are purely types.
        { prefer: 'type-imports', fixStyle: 'inline-type-imports', disallowTypeAnnotations: false },
      ],
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrorsIgnorePattern: '^_' },
      ],
    },
  },
  {
    // NestJS: decorators make "empty" classes (modules) and injected-only constructor params
    // normal; the type-only-import rule must not strip imports Nest needs at runtime.
    files: ['apps/api/src/**/*.ts'],
    rules: {
      '@typescript-eslint/no-extraneous-class': 'off',
      '@typescript-eslint/consistent-type-imports': 'off',
    },
  },
  {
    files: ['**/*.spec.ts', '**/*.int-spec.ts', '**/*.test.ts', '**/*.spec.tsx', '**/*.test.tsx'],
    rules: {
      // Test doubles are routinely partial objects cast to the real type.
      '@typescript-eslint/no-unsafe-assignment': 'off',
      '@typescript-eslint/unbound-method': 'off',
      // supertest types response bodies as `any`; assertions on them are the point of the test.
      '@typescript-eslint/no-unsafe-member-access': 'off',
    },
  },
  {
    files: ['apps/web/**/*.{ts,tsx}'],
    languageOptions: { globals: { ...globals.browser } },
    plugins: { 'react-hooks': reactHooks, 'react-refresh': reactRefresh },
    rules: {
      ...reactHooks.configs.recommended.rules,
      'react-refresh/only-export-components': ['warn', { allowConstantExport: true }],
    },
  },
  {
    files: ['**/*.{js,mjs,cjs}'],
    ...tseslint.configs.disableTypeChecked,
  },
  prettier,
);
