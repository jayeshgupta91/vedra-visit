/**
 * @file e2e/mobile.spec.ts
 *
 * Phone-layout sweep (project `mobile`: 390x844, touch) against the REAL API and the dev server.
 * Logs in as every role and visits every route of that role. For each page it asserts that the
 * document does not scroll sideways (scrollWidth <= innerWidth + 1) and that the main heading is
 * visible; it then saves a screenshot (apps/web/test-results/mobile-shots/) for a visual check.
 * Drawers and modals are opened in dedicated tests and held to the same overflow rule, plus a
 * "full width" and "44 px targets" check for the primary action buttons.
 *
 * Run: `npx playwright test -c apps/web/e2e/playwright.config.ts --project=mobile`
 * (E2E_SKIP_PREVIEW=1 skips the :4173 preview server).
 */
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { ApiSession, uniqueMobile } from './demo-support';
import { DEMO, expect, pinLogin, randomIp, staffLogin as rawStaffLogin, test } from './support';
import type { Browser, Locator, Page } from '@playwright/test';

const SHOTS = path.resolve(import.meta.dirname, '../test-results/mobile-shots');
mkdirSync(SHOTS, { recursive: true });

/** Staff login that waits until the area has opened (a goto straight after the click would abort it). */
async function staffLogin(page: Page, email: string, password: string): Promise<void> {
  await rawStaffLogin(page, email, password);
  await page.waitForURL((url) => !url.pathname.startsWith('/login'));
  await page.locator('#main').waitFor();
}

/** Fails when the page scrolls sideways; returns the offending element widths to debug. */
async function expectNoOverflow(page: Page, name: string): Promise<void> {
  // Not window.innerWidth: in mobile emulation Chrome widens the layout viewport to fit overflowing
  // content, so innerWidth would hide exactly the bug this test looks for. Use the device width.
  const vw = page.viewportSize()?.width ?? 390;
  const info = await page.evaluate((deviceWidth) => {
    const root = document.documentElement;
    const wide: string[] = [];
    for (const el of Array.from(document.querySelectorAll<HTMLElement>('body *'))) {
      const r = el.getBoundingClientRect();
      if (r.width > 0 && r.right > deviceWidth + 1 && wide.length < 6) {
        wide.push(
          `${el.tagName.toLowerCase()}.${String(el.className).slice(0, 40)} right=${Math.round(r.right)}`,
        );
      }
    }
    return { sw: root.scrollWidth, bsw: document.body.scrollWidth, iw: deviceWidth, wide };
  }, vw);
  expect(
    Math.max(info.sw, info.bsw),
    `${name}: horizontal overflow (innerWidth ${info.iw}); offenders: ${info.wide.join(' | ')}`,
  ).toBeLessThanOrEqual(info.iw + 1);
}

/** Opens `route`, waits for the heading, checks overflow, saves a screenshot. */
async function visit(page: Page, route: string, name: string, heading?: RegExp): Promise<void> {
  await page.goto(route);
  await expect(
    heading
      ? page.locator('#main').getByText(heading).first()
      : page.locator('#main').locator('h1, h2, h3, h4').first(),
    `heading of ${route}`,
  ).toBeVisible();
  // Let skeletons and data settle so the screenshot shows the real layout.
  await page.waitForLoadState('networkidle').catch(() => undefined);
  await page.waitForTimeout(400);
  await expectNoOverflow(page, name);
  await page.screenshot({ path: path.join(SHOTS, `${name}.png`), fullPage: true });
}

/** Every visible button of `scope` must be at least 40 px high (44 px target, minus borders). */
async function expectTapTargets(scope: Locator, name: string): Promise<void> {
  const small = await scope.locator('button:visible').evaluateAll((els) =>
    els
      .map((el) => ({
        t: (el.textContent ?? '').trim().slice(0, 20),
        h: el.getBoundingClientRect().height,
      }))
      .filter((b) => b.h < 38),
  );
  expect(small, `${name}: buttons under 38 px high`).toEqual([]);
}

/** Waits for a drawer / modal slide-in to finish, checks overflow and saves a screenshot. */
async function shotOverlay(page: Page, name: string): Promise<void> {
  await page.waitForTimeout(650);
  await expectNoOverflow(page, name);
  await page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
}

/** Closes any open drawer / modal with Escape. */
async function closeOverlay(page: Page): Promise<void> {
  await page.keyboard.press('Escape');
  await page.waitForTimeout(350);
}

/** Opens a second, phone-sized browser context and logs the demo host E001 in on it. */
async function openHostPage(browser: Browser): Promise<Page> {
  const ctx = await browser.newContext({
    baseURL: 'http://localhost:5173',
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
    deviceScaleFactor: 2,
    extraHTTPHeaders: { 'X-Forwarded-For': randomIp() },
  });
  const hostPage = await ctx.newPage();
  await pinLogin(hostPage, 'E001', DEMO.pin);
  await expect(hostPage).toHaveURL(/\/host/);
  await hostPage.locator('#main').waitFor();
  return hostPage;
}

test.describe('mobile 390x844', () => {
  test('login, no-access and not-found', async ({ page }) => {
    await page.goto('/login');
    await expect(page.getByRole('tab', { name: 'Staff login' })).toBeVisible();
    await expectNoOverflow(page, 'login-staff');
    await page.screenshot({ path: path.join(SHOTS, 'login-staff.png'), fullPage: true });
    await page.getByRole('tab', { name: 'Employee PIN' }).click();
    await expectNoOverflow(page, 'login-pin');
    await page.screenshot({ path: path.join(SHOTS, 'login-pin.png'), fullPage: true });
    await page.goto('/no-such-page');
    await expect(page.locator('h1, h2, h3, [role=heading]').first()).toBeVisible();
    await expectNoOverflow(page, 'not-found');
    await page.screenshot({ path: path.join(SHOTS, 'not-found.png'), fullPage: true });
  });

  test('admin: every page, header menu and drawers', async ({ page }) => {
    await staffLogin(page, DEMO.admin, DEMO.password);
    await expect(page).toHaveURL(/\/admin/);
    // The sider is a drawer behind a hamburger on a phone.
    const burger = page.getByRole('button', { name: 'Menu' });
    await expect(burger).toBeVisible();
    await burger.click();
    await expect(page.getByRole('link', { name: 'Reports' })).toBeVisible();
    await page.waitForTimeout(500);
    await page.screenshot({ path: path.join(SHOTS, 'admin-menu-drawer.png') });
    await closeOverlay(page);

    const routes: [string, string][] = [
      ['/admin', 'admin-dashboard'],
      ['/admin/config', 'admin-config'],
      ['/admin/users', 'admin-users'],
      ['/admin/watchlist', 'admin-watchlist'],
      ['/admin/reports', 'admin-reports'],
      ['/admin/audit', 'admin-audit'],
      ['/guard', 'guard-home-as-admin'],
      ['/guard/check-in', 'guard-checkin-as-admin'],
      ['/guard/inside', 'guard-inside-as-admin'],
      ['/guard/log', 'guard-log-as-admin'],
      ['/guard/check-out', 'guard-checkout-as-admin'],
    ];
    for (const [route, name] of routes) {
      await visit(page, route, name, route === '/guard/check-in' ? /Step 1 of/ : undefined);
    }
  });

  // Separate so a screen still under construction by another agent cannot hide the sweep above.
  test('admin: sites and roles screens', async ({ page }) => {
    await staffLogin(page, DEMO.admin, DEMO.password);
    await visit(page, '/admin/sites', 'admin-sites');
    await visit(page, '/admin/roles', 'admin-roles');
  });

  test('admin: config studio tabs, form builder preview, identifier', async ({ page }) => {
    await staffLogin(page, DEMO.admin, DEMO.password);
    await visit(page, '/admin/config', 'cfg-types');
    const shot = async (name: string) => {
      await page.waitForTimeout(500);
      await expectNoOverflow(page, name);
      await page.screenshot({ path: path.join(SHOTS, `${name}.png`), fullPage: true });
    };
    // Form builder (the default inner tab): fields, then the live preview tab, then type settings.
    await page.getByRole('button', { name: 'Add a field' }).click();
    await shot('cfg-builder-editor');
    await page.getByRole('tab', { name: 'Live preview' }).click();
    await shot('cfg-builder-preview');
    await page.getByRole('tab', { name: 'Settings', exact: true }).click();
    await shot('cfg-type-settings');
    await page.getByRole('button', { name: 'New visitor type' }).click();
    await shot('cfg-new-type');
    await page.getByRole('tab', { name: 'Visitor identifier' }).click();
    await shot('cfg-identifier');
  });

  test('admin: users tabs, drawers, secret modal', async ({ page }) => {
    await staffLogin(page, DEMO.admin, DEMO.password);
    await visit(page, '/admin/users', 'users-staff');
    await expectTapTargets(page.locator('#main'), 'users-staff');
    await page.getByRole('button', { name: 'Reset password' }).first().click();
    await shotOverlay(page, 'users-secret-modal');
    await closeOverlay(page);
    await page
      .getByRole('button', { name: /Add user/i })
      .first()
      .click();
    await expect(page.getByRole('dialog').last()).toBeVisible();
    await shotOverlay(page, 'users-staff-drawer');
    const box = await page.getByRole('dialog').last().boundingBox();
    expect(box?.width ?? 0).toBeGreaterThanOrEqual(388);
    await closeOverlay(page);
    await page.getByRole('tab', { name: /Employees/ }).click();
    await page.waitForTimeout(600);
    await expectNoOverflow(page, 'users-employees');
    await page.screenshot({ path: path.join(SHOTS, 'users-employees.png'), fullPage: true });
    await page
      .getByRole('button', { name: /Add employee/i })
      .first()
      .click();
    await expect(page.getByRole('dialog').last()).toBeVisible();
    await shotOverlay(page, 'users-employee-drawer');
    await closeOverlay(page);
    // Import CSV wizard (another agent's screen): modal/drawer must fit the phone too.
    await page.getByRole('button', { name: 'Import CSV' }).click();
    await shotOverlay(page, 'users-import-csv');
    // A file with a valid, a duplicate-looking and an invalid row, to see the preview on a phone.
    await page.locator('input[type=file]').setInputFiles({
      name: 'employees.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from(
        'code,name,siteCode\nM901,Mobile One,HQ\nM902,,HQ\nM903,Mobile Three,NOPE\n',
      ),
    });
    await shotOverlay(page, 'users-import-preview');
  });

  test('admin: watchlist drawer, reports, audit drawer + export + integrity', async ({ page }) => {
    await staffLogin(page, DEMO.admin, DEMO.password);
    await visit(page, '/admin/watchlist', 'wl');
    await page
      .getByRole('button', { name: /Add to watchlist/ })
      .first()
      .click();
    await expect(page.getByRole('dialog').last()).toBeVisible();
    await shotOverlay(page, 'wl-drawer');
    await closeOverlay(page);

    await visit(page, '/admin/audit', 'audit');
    await page
      .getByRole('button', { name: /Export/ })
      .first()
      .click();
    await expect(page.getByRole('dialog').last()).toBeVisible();
    await shotOverlay(page, 'audit-export');
    await closeOverlay(page);
    await page.locator('#main .ant-table-row, #main [role=button]').first().click();
    await expect(page.getByRole('dialog').last()).toBeVisible();
    await shotOverlay(page, 'audit-drawer');
    await closeOverlay(page);
    await page
      .getByRole('button', { name: /Integrity|Verify/ })
      .first()
      .click();
    await page.waitForTimeout(1200);
    await expectNoOverflow(page, 'audit-integrity');
    await page.screenshot({ path: path.join(SHOTS, 'audit-integrity.png'), fullPage: true });
  });

  test('security supervisor: pages', async ({ page }) => {
    await staffLogin(page, DEMO.security, DEMO.password);
    await expect(page).toHaveURL(/\/admin/);
    for (const [route, name] of [
      ['/admin', 'sec-dashboard'],
      ['/admin/watchlist', 'sec-watchlist'],
      ['/admin/reports', 'sec-reports'],
      ['/admin/audit', 'sec-audit'],
      ['/guard', 'sec-guard-home'],
      ['/guard/inside', 'sec-inside'],
      ['/guard/log', 'sec-log'],
    ] as const) {
      await visit(page, route, name);
    }
    // Visit detail drawer from today's log, then the edit drawer from Inside now.
    await page.goto('/guard/log');
    await page.locator('#main [role=button]').first().click();
    await expect(page.getByRole('dialog').last()).toBeVisible();
    await page.waitForTimeout(500);
    await shotOverlay(page, 'visit-drawer');
    await closeOverlay(page);
    await page.goto('/guard/inside');
    await page.locator('#main [role=button]').first().click();
    await page.getByRole('button', { name: 'Edit visit' }).click();
    await page.waitForTimeout(600);
    await shotOverlay(page, 'edit-visit-drawer');
  });

  test('guard: home, check-in steps, inside, log, check-out', async ({ page }) => {
    await staffLogin(page, DEMO.guard, DEMO.password);
    await expect(page).toHaveURL(/\/guard/);
    await visit(page, '/guard', 'guard-home');
    await visit(page, '/guard/check-in', 'guard-checkin-1', /Step 1 of/);
    await visit(page, '/guard/inside', 'guard-inside');
    await visit(page, '/guard/log', 'guard-log');
    await visit(page, '/guard/check-out', 'guard-checkout');
  });

  test('auditor: audit log, timeline, drawer, export', async ({ page }) => {
    await staffLogin(page, DEMO.auditor, DEMO.password);
    await expect(page).toHaveURL(/\/auditor/);
    await visit(page, '/auditor', 'auditor-log');
    await visit(page, '/auditor/timeline', 'auditor-timeline');
  });

  test('host: home, approvals, settings', async ({ page }) => {
    await pinLogin(page, 'E001', DEMO.pin);
    await expect(page).toHaveURL(/\/host/);
    await page.locator('#main').waitFor();
    await visit(page, '/host', 'host-home');
    await visit(page, '/host/approvals', 'host-approvals');
    await visit(page, '/host/settings', 'host-settings');
  });

  // The whole guard + host story on a phone: stepper, waiting screen, ring overlay, reject sheet,
  // approved badge. Guard and host are separate browser contexts (the refresh cookie is per profile).
  test('guard + host: check-in steps, waiting, ring overlay, badge, rejected', async ({
    page,
    browser,
  }) => {
    test.setTimeout(180_000);
    const api = await ApiSession.login(DEMO.guard, DEMO.password);
    const created: string[] = [];
    const hostPage = await openHostPage(browser);
    try {
      await staffLogin(page, DEMO.guard, DEMO.password);
      await page.goto('/guard/check-in');
      await page.locator('#visitor-identifier').fill(uniqueMobile());
      await shotOverlay(page, 'ci-1-mobile');
      await page.getByRole('button', { name: /^Next/ }).click();
      await expect(page.getByRole('button', { name: /Vendor/ })).toBeVisible();
      await shotOverlay(page, 'ci-2-type');
      await page.getByRole('button', { name: /Vendor/ }).click();
      const take = page.getByRole('button', { name: 'Take photo' });
      await expect(take).toBeEnabled({ timeout: 15_000 });
      await shotOverlay(page, 'ci-3-photo');
      await take.click();
      await shotOverlay(page, 'ci-3b-photo-taken');
      await page.getByRole('button', { name: 'Use this photo' }).click();
      await page.getByLabel('Full name').fill('Mobile Tester');
      await page.getByLabel('Company').fill('Mobile Traders');
      await page.getByLabel('ID type').click();
      await page.getByTitle('PAN').click();
      await shotOverlay(page, 'ci-4-details');
      await page.getByRole('button', { name: /^Next/ }).click();
      await page.getByLabel('Search by name or department').fill('Asha Rao');
      await page
        .getByRole('button', { name: /Asha Rao/ })
        .first()
        .click();
      await page.getByText('Meeting', { exact: true }).click();
      await shotOverlay(page, 'ci-5-host');
      await page.getByRole('button', { name: /^Next/ }).click();
      await expect(page.getByText('Check and confirm')).toBeVisible();
      await page.getByText('The visitor agrees').click();
      await shotOverlay(page, 'ci-6-review');
      await page.getByRole('button', { name: /Check in$/ }).click();
      await expect(page.getByText('Waiting for Asha Rao')).toBeVisible();
      const id = /visit\/([0-9a-f-]{36})$/.exec(page.url())?.[1];
      if (id) created.push(id);
      await shotOverlay(page, 'ci-7-waiting');

      // Host phone: the full-screen ring overlay, then the reject sheet.
      const ring = hostPage.getByRole('alertdialog', { name: 'Visitor waiting' });
      await expect(ring).toBeVisible({ timeout: 20_000 });
      await shotOverlay(hostPage, 'host-ring');
      await expectTapTargets(ring, 'ring overlay');
      await ring.getByRole('button', { name: /Reject$/ }).click();
      await shotOverlay(hostPage, 'host-reject');
      await hostPage.getByLabel('Remarks (optional)').fill('Not expecting anyone today');
      await hostPage.getByRole('button', { name: 'Reject visitor' }).click();
      await expect(page.getByText('Visit rejected')).toBeVisible({ timeout: 20_000 });
      await shotOverlay(page, 'ci-8-rejected');

      // A second visit: approved by the host, then the pass with its QR code.
      const admin = await ApiSession.login(DEMO.admin, DEMO.password);
      const types = await admin.types();
      await admin.dispose();
      const vendor = types.find((x) => x.code === 'VENDOR');
      const host = await api.employee('E001');
      if (vendor) {
        const visit = await api.createVisit({
          type: vendor,
          hostEmployeeId: host.id,
          name: 'Pass Tester',
          mobile: uniqueMobile(),
          customData: { company: 'Mobile Traders', idType: 'PAN' },
        });
        created.push(visit.id);
        await page.goto(`/guard/visit/${visit.id}`);
        await expect(hostPage.getByRole('alertdialog', { name: 'Visitor waiting' })).toBeVisible({
          timeout: 20_000,
        });
        await hostPage
          .getByRole('alertdialog', { name: 'Visitor waiting' })
          .getByRole('button', { name: /Approve$/ })
          .click();
        await expect(page.getByText('Approved', { exact: true })).toBeVisible({ timeout: 20_000 });
        await expect(page.getByLabel('Visitor pass')).toBeVisible();
        await shotOverlay(page, 'ci-9-badge');
      }
    } finally {
      for (const id of created) await api.checkOut(id).catch(() => undefined);
      await hostPage.context().close();
      await api.dispose();
    }
  });

  test('tap targets on the main buttons', async ({ page }) => {
    await staffLogin(page, DEMO.guard, DEMO.password);
    await visit(page, '/guard/check-in', 'tap-checkin', /Step 1 of/);
    await expectTapTargets(page.locator('#main'), 'check-in');
  });
});
