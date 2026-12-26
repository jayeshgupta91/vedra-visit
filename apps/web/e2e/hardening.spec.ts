/**
 * @file e2e/hardening.spec.ts
 *
 * Risks covered:
 *  - STRICT two-tab refresh (review #9, ADR-017): two tabs of ONE browser context share the refresh
 *    cookie. When the access token is rejected (401) in both tabs at the SAME instant, both tabs
 *    must refresh through the cross-tab coordinator and neither may be logged out. The 401 is
 *    injected for the host's 3-second approvals poll (a real authenticated call), held until BOTH
 *    tabs have sent it, then released together, so the race is forced instead of hoped for.
 *    Run with `--repeat-each=5` (it was flaky before the fix).
 *  - n15 (step-1 review): a client-sent `X-Forwarded-For` must not choose the rate-limit bucket or
 *    the audit IP. Reached through the Vite proxy from this machine's LAN address (a non-loopback
 *    peer, as a tablet on the office network would be): the proxy appends the real peer, the API
 *    reads the right-most untrusted entry, so the spoofed value is ignored. From 127.0.0.1 the
 *    peer is itself trusted loopback and the header is honoured by design (that is what lets the
 *    rest of this suite use one bucket per test), so that case is not asserted here.
 */
import { networkInterfaces } from 'node:os';
import { type Page, type Response } from '@playwright/test';
import { DEMO, HOST_LOGIN, expect, staffLogin, test, withDb } from './support';

const POLL = /\/api\/v1\/approvals\/mine/;

/** Holds each tab's next poll until `count` tabs are waiting, then answers all with 401 at once. */
function install401Barrier(pages: Page[]): Promise<void> {
  let waiting = 0;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  return Promise.all(
    pages.map(async (page) => {
      let done = false;
      await page.route(POLL, async (route) => {
        if (done) return route.fallback();
        done = true;
        if (++waiting === pages.length) release();
        await gate;
        await route.fulfill({
          status: 401,
          contentType: 'application/json',
          body: JSON.stringify({ error: { code: 'UNAUTHENTICATED', message: 'expired' } }),
        });
      });
    }),
  ).then(() => undefined);
}

test('STRICT two tabs: both refresh at the same instant, neither is logged out', async ({
  context,
  page,
}) => {
  // While the live stream works the list is polled only once a minute: without it, every few seconds.
  await context.route(/\/api\/v1\/events(\/|\?|$)/, (route) => route.abort());
  await staffLogin(page, HOST_LOGIN['E003']!, DEMO.password);
  await expect(page).toHaveURL(/\/host$/);
  const second = await context.newPage();
  await second.goto('/host');
  await expect(second).toHaveURL(/\/host$/);

  const refreshes: number[] = [];
  const track = (r: Response) => {
    if (/\/api\/v1\/auth\/refresh/.test(r.url())) refreshes.push(r.status());
  };
  page.on('response', track);
  second.on('response', track);

  for (let round = 1; round <= 3; round++) {
    refreshes.length = 0;
    await install401Barrier([page, second]);
    // Both polls are answered 401 together; wait until each tab has gone on to a successful poll.
    const okPoll = (p: Page) =>
      p.waitForResponse((r) => POLL.test(r.url()) && r.status() === 200, { timeout: 20_000 });
    await Promise.all([okPoll(page), okPoll(second)]);

    expect(refreshes.length, `round ${round}: refresh happened`).toBeGreaterThan(0);
    expect(
      refreshes.every((s) => s === 200),
      `round ${round}: refresh statuses ${refreshes.join(',')}`,
    ).toBe(true);
    expect(page.url(), `round ${round}: first tab`).toMatch(/\/host/);
    expect(second.url(), `round ${round}: second tab`).toMatch(/\/host/);
    await page.unrouteAll({ behavior: 'ignoreErrors' });
    await second.unrouteAll({ behavior: 'ignoreErrors' });
  }

  // The session is really alive: a reload of each tab still lands in the host area.
  await page.reload();
  await expect(page).toHaveURL(/\/host$/);
  await second.reload();
  await expect(second).toHaveURL(/\/host$/);
});

/** This machine's first non-loopback IPv4 address, or undefined. */
function lanIp(): string | undefined {
  for (const list of Object.values(networkInterfaces()))
    for (const i of list ?? []) if (i.family === 'IPv4' && !i.internal) return i.address;
  return undefined;
}

test('n15: a spoofed X-Forwarded-For does not choose the audit IP or the rate-limit bucket', async ({
  playwright,
}) => {
  test.setTimeout(150_000);
  const ip = lanIp();
  test.skip(!ip, 'no LAN address on this machine');
  const base = `http://${ip}:5173/api/v1`;
  const api = await playwright.request.newContext();
  const SPOOF = '203.0.113.77';
  try {
    // 1) Audit IP: a login through the proxy from the LAN address, claiming to be 203.0.113.77.
    // A previous run (or repeat) exhausted this LAN address' bucket on purpose: wait it out.
    const attempt = () =>
      api.post(`${base}/auth/login`, {
        data: { email: 'guard@demo.local', password: DEMO.password },
        headers: { 'X-Forwarded-For': SPOOF },
      });
    let login = await attempt();
    for (let i = 0; i < 8 && login.status() === 429; i++) {
      await new Promise((r) => setTimeout(r, 10_000));
      login = await attempt();
    }
    test.skip(
      login.status() === 404 || login.status() >= 500,
      `LAN proxy unreachable: ${login.status()}`,
    );
    expect(login.status()).toBe(200);
    const row = await withDb(async (db) => {
      const { rows } = await db.query<{ ip: string | null }>(
        `SELECT ip FROM audit_logs
         WHERE action = 'AUTH.LOGGED_IN'
           AND actor_user_id = (SELECT id FROM users WHERE email = 'guard@demo.local')
         ORDER BY seq DESC LIMIT 1`,
      );
      return rows[0];
    });
    expect(row?.ip, 'audit row has an IP').toBeTruthy();
    expect(row?.ip).not.toContain(SPOOF);
    expect(row?.ip).toContain(ip!);

    // 2) Rate limit: 25 attempts, each with a DIFFERENT spoofed address. If the header chose the
    // bucket none would be limited; with the real peer as the key the 20/min limit trips.
    const statuses: number[] = [];
    for (let i = 0; i < 25; i++) {
      const res = await api.post(`${base}/auth/login`, {
        data: { email: `nobody-${i}@demo.invalid`, password: 'not-a-password-1' },
        headers: { 'X-Forwarded-For': `198.51.100.${i + 1}` },
      });
      statuses.push(res.status());
    }
    expect(statuses, `statuses ${statuses.join(',')}`).toContain(429);
  } finally {
    await api.dispose();
  }
});
