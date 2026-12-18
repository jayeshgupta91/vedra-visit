/**
 * @file main.tsx
 * @module web
 *
 * Browser entry point. Order matters:
 *   1. In `npm run dev:mock` only, install the in-app mock API BEFORE anything fetches. The
 *      condition is `import.meta.env.DEV && VITE_API_MOCK === 'true'`; both are replaced by
 *      constants at build time (vite.config.ts forces the flag off for `vite build`), so in a
 *      production bundle this whole block, and the dynamic import of the mock module inside it,
 *      is dead code and is removed. The mock can therefore never ship.
 *   2. Start listening for the PWA install event (it can fire before React mounts), and point the
 *      manifest link at the tenant remembered from the last sign-in (per-tenant manifest).
 *   3. Render, then register the service worker (production builds only).
 */
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import 'antd/dist/reset.css';
import './styles.css';
import { App } from './app/App';
import { captureInstallPrompt } from './pwa/install';
import { applyStoredTenantManifest } from './pwa/tenantManifest';
import { registerServiceWorker } from './pwa/serviceWorker';

async function start(): Promise<void> {
  if (import.meta.env.DEV && import.meta.env.VITE_API_MOCK === 'true') {
    const { installMockApi } = await import('./api/mock/installMockApi');
    installMockApi();
  }

  captureInstallPrompt();
  applyStoredTenantManifest();

  const container = document.getElementById('root');
  if (!container) throw new Error('Missing #root element');
  createRoot(container).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );

  void registerServiceWorker();
}

void start();
