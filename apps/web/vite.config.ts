/**
 * @file apps/web/vite.config.ts
 *
 * Vite 8 config for the Vedra Visit PWA:
 * - React plugin, `@/` alias and the `@entrygate/source` resolve condition, so the shared
 *   package is consumed as TypeScript source with no prior build (ADR-012).
 * - `/api` is proxied to the API on :4100 (ROADMAP §3.1); the browser only ever talks to one
 *   origin, so the httpOnly refresh cookie works without CORS. The proxy sets `xfwd` (see `apiProxy`).
 * - `VITE_HTTPS=true` serves over HTTPS (self-signed) for phone testing: camera, push and
 *   install all need a secure context (SYSTEM_DESIGN §9.2).
 * - vite-plugin-pwa with `injectManifest`: `src/sw.ts` is our own Workbox service worker.
 * - Mock mode (`npm run dev:mock`, `--mode mock`) sets VITE_API_MOCK=true for the dev server only.
 *   On `vite build` it is forced to 'false', so the mock API can never reach a production bundle.
 */
import { fileURLToPath, URL } from 'node:url';
import react from '@vitejs/plugin-react';
import basicSsl from '@vitejs/plugin-basic-ssl';
import { defaultClientConditions, defineConfig, loadEnv } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';

// This static manifest is the default / fallback. Once the tenant is known, the page switches the
// manifest link to the API's per-tenant manifest (`/api/v1/pwa/manifest.webmanifest?tenant=<slug>`,
// built from branding config; src/pwa/tenantManifest.ts, ADR-036).
const BRAND_COLOR = '#1d4ed8';

/**
 * The `/api` proxy (dev server and `vite preview`). `xfwd: true` makes the proxy APPEND the real
 * client address to `X-Forwarded-For`, so a client-supplied value can only add entries on the
 * left. The API runs with `trust proxy = loopback` and reads the right-most untrusted entry, so
 * a spoofed header no longer chooses the rate-limit bucket or the audit IP, and LAN clients no
 * longer all appear as `::1`. In production nginx must do the same with
 * `proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for` (docs/SETUP.md).
 */
const apiProxy = { target: 'http://localhost:4100', changeOrigin: true, xfwd: true };

export default defineConfig(({ command, mode }) => {
  const env = loadEnv(mode, process.cwd(), 'VITE_');
  const useMock = command === 'serve' && (mode === 'mock' || env['VITE_API_MOCK'] === 'true');

  return {
    plugins: [
      react(),
      env['VITE_HTTPS'] === 'true' ? basicSsl() : null,
      VitePWA({
        strategies: 'injectManifest',
        srcDir: 'src',
        filename: 'sw.ts',
        // "prompt": a new service worker waits until the user taps "Reload", so we never
        // reload in the middle of a check-in form (SYSTEM_DESIGN §9.2). We register it
        // ourselves with workbox-window (src/pwa/serviceWorker.ts).
        registerType: 'prompt',
        injectRegister: false,
        injectManifest: {
          // Only the app shell. Photos/ID images are never in the build output, and the SW
          // never caches /api (see sw.ts).
          globPatterns: ['**/*.{js,css,html,svg,png,ico,woff2,webmanifest}'],
          globIgnores: ['**/node_modules/**'],
        },
        manifest: {
          name: 'Vedra Visit',
          short_name: 'Vedra Visit',
          description: 'Smart visits. Seamless check-ins. Visitor management by Vedra Tech.',
          theme_color: BRAND_COLOR,
          background_color: '#ffffff',
          display: 'standalone',
          orientation: 'any',
          start_url: '/',
          scope: '/',
          lang: 'en-IN',
          icons: [
            { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' },
            { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png' },
            {
              src: '/icons/icon-maskable-512.png',
              sizes: '512x512',
              type: 'image/png',
              purpose: 'maskable',
            },
          ],
          shortcuts: [
            {
              name: 'Check-in',
              url: '/guard/check-in',
              icons: [{ src: '/icons/icon-192.png', sizes: '192x192' }],
            },
            {
              name: 'Check-out',
              url: '/guard/check-out',
              icons: [{ src: '/icons/icon-192.png', sizes: '192x192' }],
            },
            {
              name: 'Inside now',
              url: '/guard/inside',
              icons: [{ src: '/icons/icon-192.png', sizes: '192x192' }],
            },
            {
              name: 'My approvals',
              url: '/host/approvals',
              icons: [{ src: '/icons/icon-192.png', sizes: '192x192' }],
            },
          ],
        },
        // The SW is only built for production; in dev, a SW would hide changes behind its cache.
        devOptions: { enabled: false },
      }),
    ],
    resolve: {
      alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) },
      // Vite's defaults plus our source condition (ADR-012).
      conditions: ['@entrygate/source', ...defaultClientConditions],
    },
    define: {
      // `build` forces mock off even if VITE_API_MOCK leaks into the environment: the dead
      // branch in main.tsx is then removed, mock code included.
      'import.meta.env.VITE_API_MOCK': JSON.stringify(useMock ? 'true' : 'false'),
    },
    server: {
      port: 5173,
      host: true,
      proxy: { '/api': apiProxy },
    },
    preview: {
      port: 4173,
      proxy: { '/api': apiProxy },
    },
    build: {
      sourcemap: false,
      rolldownOptions: {
        // @entrygate/shared has no `sideEffects` flag; its modules are pure declarations, so tell
        // the bundler an unused part (the Zod schemas) can be dropped from the main bundle.
        treeshake: {
          moduleSideEffects: [{ test: /packages[\\/]shared[\\/]/, sideEffects: false }],
        },
        output: {
          // Stable vendor chunks: an app-only change does not invalidate the cached React/antd
          // downloads (matters on guard tablets with slow gate Wi-Fi).
          codeSplitting: {
            groups: [
              {
                name: 'react',
                test: /node_modules[\\/](react|react-dom|scheduler)[\\/]/,
                priority: 30,
              },
              {
                // Small antd building blocks nearly every screen uses. Without this group each new
                // lazy antd component (e.g. the photo viewer) cuts them into more, worse
                // compressed files, which pushed the guard route over its 250 KB budget.
                name: 'antd-base',
                test: /@rc-component[\\/](motion|util)[\\/]|antd[\\/]es[\\/](theme|config-provider|_util[\\/]hooks)[\\/]/,
                priority: 20,
              },
            ],
          },
        },
      },
    },
  };
});
