/**
 * @file e2e/two-tabs.spec.ts
 *
 * Risk covered (backend ADR-017, review finding #9): refresh tokens rotate and a reused one revokes
 * the whole session ("strict reuse detection"). Two tabs of one browser share the cookie jar; if
 * both reload at the same instant they both want to refresh. The web app coordinates the tabs
 * (api/refreshCoordinator.ts: Web Locks + BroadcastChannel), so this test ASSERTS that over several
 * rounds NO tab is logged out and the session is still alive after another reload.
 */
import { DEMO, expect, randomIp, staffLogin, test } from './support';

const ROUNDS = 6;

test('two tabs reloading at the same time: no tab is logged out', async ({ context, page }) => {
  for (let round = 1; round <= ROUNDS; round++) {
    // Each round uses its own client IP: a round does ~6 refreshes and the refresh route allows 20
    // per minute per IP, so six rounds on one IP hit the rate limit (429 -> logout). Rate
    // limiting is not what this test is about.
    await context.setExtraHTTPHeaders({ 'X-Forwarded-For': randomIp() });
    await staffLogin(page, DEMO.admin, DEMO.password);
    await expect(page).toHaveURL(/\/admin$/);
    const second = await context.newPage();
    await second.goto('/admin');
    await expect(second).toHaveURL(/\/admin$/);

    // Both tabs reload "at the same time".
    await Promise.all([page.reload(), second.reload()]);
    await Promise.all([
      page.waitForLoadState('networkidle'),
      second.waitForLoadState('networkidle'),
    ]);
    await page.waitForTimeout(1500);

    // Neither tab was sent to the login page (message names the round for a readable failure).
    expect(page.url(), `round ${round}: first tab`).toMatch(/\/admin/);
    expect(second.url(), `round ${round}: second tab`).toMatch(/\/admin/);

    // The SESSION itself is alive: one more reload of each tab still lands in the admin area.
    await page.reload();
    await page.waitForLoadState('networkidle');
    expect(page.url(), `round ${round}: first tab after another reload`).toMatch(/\/admin/);
    await second.reload();
    await second.waitForLoadState('networkidle');
    expect(second.url(), `round ${round}: second tab after another reload`).toMatch(/\/admin/);

    await second.close();
    await context.clearCookies();
    await page.goto('/login');
  }
});
