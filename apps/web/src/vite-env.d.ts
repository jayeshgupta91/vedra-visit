/**
 * @file vite-env.d.ts
 *
 * Ambient types for Vite's `import.meta.env`, including the Entry Gate variables.
 */
/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** 'true' only in `npm run dev:mock`: use the in-app mock API (dev server only). */
  readonly VITE_API_MOCK?: string;
  /** 'true' to serve the dev server over HTTPS (phone testing). */
  readonly VITE_HTTPS?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
