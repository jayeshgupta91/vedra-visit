/**
 * @file e2e/reports-and-fixes.spec.ts
 *
 * Risk covered (review of 2026-12-26, ADR-067, ADR-071), on the REAL API and dev DB:
 *   1 the Reports screen: list, search, filters, chart click, visit details, and an Excel file
 *     with exactly the visits of the screen (desktop and phone)
 *   2 an unanswered request of an earlier day expires and the guard sees it
 *   3 a check-out made without a connection survives leaving the page and is sent later
 *   4 correcting the number to somebody else drops the first visitor's details
 *   5 stopping a camera that could not start does not crash the check-out page
 *
 * Every visit it creates is closed again. Test 2 moves the request time of its own visit back by
 * a day straight in the dev DB (no API can do that).
 */
import ExcelJS from 'exceljs';
import type { Page } from '@playwright/test';
import { ApiSession, REPEAT, runTag, uniqueMobile, type ApiType } from './demo-support';
import { DEMO, expect, staffLogin, test, withDb } from './support';

const TAG = runTag();
const created: string[] = [];
let admin: ApiSession;
let guard: ApiSession;
let types: ApiType[];
let hostId: string;

/** The number in "Export Excel (n visits)" = the visits the filters match. */
async function exportCount(page: Page): Promise<number> {
  const button = page.getByRole('button', { name: /Export Excel \(/ });
  await expect(button).toBeVisible();
  return Number(/\(([\d,]+)/.exec((await button.textContent()) ?? '')?.[1]?.replace(/,/g, ''));
}

/** Checks a new visitor in through the API (VENDOR waits for approval, GUEST enters directly). */
async function newVisit(code: string, name: string) {
  const type = types.find((t) => t.code === code)!;
  const visit = await guard.createVisit({
    type,
    hostEmployeeId: hostId,
    name,
    mobile: uniqueMobile(),
    customData: code === 'VENDOR' ? { company: 'E2E Traders', idType: 'PAN' } : {},
  });
  created.push(visit.id);
  return visit;
}

test.beforeAll(async () => {
  admin = await ApiSession.login(DEMO.admin, DEMO.password);
  guard = await ApiSession.login(DEMO.guard, DEMO.password);
  types = await admin.types();
  hostId = (await admin.employee('E001')).id;
});

test.afterAll(async () => {
  for (const id of created) await guard.checkOut(id);
  await admin.dispose();
  await guard.dispose();
});

test('reports: list, search, filters, chart click, details and a matching Excel', async ({
  page,
}) => {
  const name = `E2E Report ${TAG}`;
  await newVisit('GUEST', name);
  await staffLogin(page, DEMO.admin, DEMO.password);
  await expect(page).toHaveURL(/\/admin/);
  await page.goto('/admin/reports');
  const rows = page.locator('.ant-table-tbody tr.ant-table-row');
  await expect(rows.first()).toBeVisible();
  const all = await exportCount(page);
  expect(all).toBeGreaterThan(1);

  // Search: exactly the new visitor, and the text stays out of the address bar.
  await page.getByLabel('Search name, mobile or badge no.').fill(name);
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText(name);
  expect(page.url()).not.toContain(TAG);
  await rows.first().click();
  await expect(page.locator('.ant-drawer').getByText(name).first()).toBeVisible();
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Clear filters' }).click();
  await expect.poll(() => exportCount(page)).toBe(all);

  // A click on a visitor type narrows the list; the Excel holds the same number of visits.
  await page
    .getByRole('button', { name: /^Show visits: / })
    .first()
    .click();
  await expect(page).toHaveURL(/(type|visitorTypeCode)=/);
  await expect.poll(() => exportCount(page)).toBeLessThan(all);
  const filtered = await exportCount(page);
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: /Export Excel/ }).click(),
  ]);
  const book = new ExcelJS.Workbook();
  await book.xlsx.readFile(await download.path());
  const sheet = book.worksheets[0]!;
  const kinds = new Set<string>();
  sheet.eachRow((row, n) => n > 1 && kinds.add(row.getCell(8).text));
  expect(sheet.rowCount - 1).toBe(filtered);
  expect(kinds.size, 'one visitor type in the file').toBe(1);
  await page.reload();
  await expect.poll(() => exportCount(page)).toBe(filtered);
});

test('reports on a phone: cards, no sideways scroll', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await staffLogin(page, DEMO.admin, DEMO.password);
  await expect(page).toHaveURL(/\/admin/);
  await page.goto('/admin/reports');
  await expect(page.getByRole('button', { name: 'Filters' })).toBeVisible();
  await expect(page.getByRole('button', { name: /^Open the visit of/ }).first()).toBeVisible();
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
});

test('a request nobody answered yesterday expires', async ({ page }) => {
  const visit = await newVisit('VENDOR', `E2E Expire ${TAG}`);
  expect(visit.status).toBe('PENDING_APPROVAL');
  await withDb((db) =>
    db.query(
      `UPDATE visits SET approval_requested_at = approval_requested_at - interval '1 day' WHERE id = $1`,
      [visit.id],
    ),
  );
  const run = await admin.call('POST', '/admin/jobs/PENDING_EXPIRY/run');
  expect(run.status).toBeLessThan(300);
  await expect.poll(async () => (await guard.visit(visit.id)).status).toBe('EXPIRED');
  await staffLogin(page, DEMO.guard, DEMO.password);
  await expect(page).toHaveURL(/\/guard/);
  await page.goto(`/guard/visit/${visit.id}`);
  await expect(page.getByRole('heading', { name: 'Request expired' })).toBeVisible();
  await expect(page.getByLabel('Visitor pass')).toHaveCount(0);
});

test('an offline check-out survives leaving the page and is sent later', async ({ page }) => {
  const visit = await newVisit('GUEST', `E2E Offline ${TAG}`);
  await staffLogin(page, DEMO.guard, DEMO.password);
  await expect(page).toHaveURL(/\/guard/);
  await page.goto('/guard/check-out');
  // The request hangs, then fails like a dead Wi-Fi, after the guard has left the page.
  await page.route('**/api/v1/visits/checkout', async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 2_000));
    await route.abort('connectionfailed');
  });
  const scanner = page.getByLabel('Or use a scanner: scan or paste the code here');
  await scanner.fill(visit.qrToken!);
  await Promise.all([page.waitForRequest('**/visits/checkout'), scanner.press('Enter')]);
  await page.getByText('Gate home', { exact: true }).first().click();
  await expect(page).toHaveURL(/\/guard$/);
  await page.waitForTimeout(3_000);
  expect((await guard.visit(visit.id)).status, 'not sent yet').toBe('CHECKED_IN');
  await page.unroute('**/api/v1/visits/checkout');
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect
    .poll(async () => (await guard.visit(visit.id)).status, { timeout: 40_000 })
    .toBe('CHECKED_OUT');
});

test('a corrected number drops the first visitor’s details', async ({ page }) => {
  await staffLogin(page, DEMO.guard, DEMO.password);
  await expect(page).toHaveURL(/\/guard/);
  await page.goto('/guard/check-in');
  const number = page.locator('#visitor-identifier');
  await number.fill(REPEAT.mobile);
  await expect(page.getByLabel('Returning visitor')).toContainText(REPEAT.name);
  await number.fill(uniqueMobile());
  await expect(page.getByLabel('Returning visitor')).toHaveCount(0);
  const next = page.getByRole('button', { name: /^Next/ });
  await expect(next).toBeEnabled();
  await next.click();
  await expect(page.getByText(REPEAT.name)).toHaveCount(0);
  const stored = await page.evaluate(() =>
    JSON.stringify([{ ...localStorage }, { ...sessionStorage }]),
  );
  expect(stored).not.toContain(REPEAT.name);
});

test('stopping a camera that could not start keeps the page', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.addInitScript(() => {
    navigator.mediaDevices.getUserMedia = () =>
      Promise.reject(new DOMException('denied', 'NotAllowedError'));
  });
  await staffLogin(page, DEMO.guard, DEMO.password);
  await expect(page).toHaveURL(/\/guard/);
  await page.goto('/guard/check-out');
  await page.getByRole('button', { name: 'Scan badge with camera' }).click();
  await expect(page.getByText(/The camera is not available/)).toBeVisible();
  const stop = page.getByRole('button', { name: 'Stop camera' });
  if (await stop.isVisible()) await stop.click();
  await expect(page.getByLabel('Or use a scanner: scan or paste the code here')).toBeVisible();
  expect(errors).toEqual([]);
});
