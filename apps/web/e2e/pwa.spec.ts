/**
 * @file e2e/pwa.spec.ts
 *
 * Risk covered (SYSTEM_DESIGN §9.2, ROADMAP step 1): the installable PWA works in a PRODUCTION
 * build (served by `vite preview` on :4173): a valid manifest with icons is linked, and the
 * service worker registers and activates. The dev server never registers one by design.
 */
import { expect, test } from './support';

test('production build: manifest is linked and valid', async ({ page, request }) => {
  await page.goto('/login');
  const href = await page.locator('link[rel="manifest"]').getAttribute('href');
  if (!href) throw new Error('no <link rel="manifest"> in the page');
  const res = await request.get(new URL(href, page.url()).toString());
  expect(res.ok()).toBe(true);
  const manifest = (await res.json()) as {
    name: string;
    display: string;
    start_url: string;
    icons: { src: string; sizes: string }[];
  };
  expect(manifest.name).toBe('Vedra Visit');
  expect(manifest.display).toBe('standalone');
  expect(manifest.icons.map((i) => i.sizes)).toEqual(
    expect.arrayContaining(['192x192', '512x512']),
  );
  for (const icon of manifest.icons) {
    expect((await request.get(new URL(icon.src, page.url()).toString())).ok(), icon.src).toBe(true);
  }
});

test('production build: the service worker registers and activates', async ({ page }) => {
  await page.goto('/login');
  const state = await page.evaluate(async () => {
    const registration = await navigator.serviceWorker.ready;
    const worker = registration.active;
    // `ready` resolves while the worker may still be "activating": wait for the final state.
    if (worker && worker.state !== 'activated') {
      await new Promise<void>((resolve) =>
        worker.addEventListener('statechange', () => worker.state === 'activated' && resolve()),
      );
    }
    return { scope: registration.scope, state: worker?.state ?? null, script: worker?.scriptURL };
  });
  expect(state.state).toBe('activated');
  expect(state.script).toMatch(/\/sw\.js$/);
  expect(state.scope).toMatch(/:4173\/$/);
});

test('production build: the service worker never caches /api responses', async ({ page }) => {
  await page.goto('/login');
  await page.evaluate(async () => (await navigator.serviceWorker.ready).active?.state);
  await page.evaluate(() => fetch('/api/v1/health'));
  const cachedApi = await page.evaluate(async () => {
    const hits: string[] = [];
    for (const name of await caches.keys()) {
      for (const req of await (await caches.open(name)).keys()) {
        if (new URL(req.url).pathname.startsWith('/api')) hits.push(req.url);
      }
    }
    return hits;
  });
  expect(cachedApi).toEqual([]);
});
