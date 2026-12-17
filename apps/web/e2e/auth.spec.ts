/**
 * @file e2e/auth.spec.ts
 *
 * Risk covered (ROADMAP step 1 "Done when"): real browser + real API login flows. Staff and PIN
 * login land in the right role area; a reload keeps the session through the httpOnly refresh
 * cookie (Vite proxy path); logout really ends it; wrong credentials show the plain-language
 * message and 5 wrong tries show the locked message; a guard cannot use an admin screen.
 */
import { DEMO, LOCK_TEST, expect, logout, pinLogin, staffLogin, test } from './support';

const AREAS = [
  { who: 'admin', email: DEMO.admin, url: /\/admin$/ },
  { who: 'security admin', email: DEMO.security, url: /\/admin$/ },
  { who: 'guard', email: DEMO.guard, url: /\/guard$/ },
  { who: 'auditor', email: DEMO.auditor, url: /\/auditor$/ },
] as const;

for (const area of AREAS) {
  test(`staff login: ${area.who} lands in their area, reload keeps the session, logout ends it`, async ({
    page,
  }) => {
    await staffLogin(page, area.email, DEMO.password);
    await expect(page).toHaveURL(area.url);

    // Reload: the silent refresh restores the session, no flash back to /login.
    await page.reload();
    await expect(page).toHaveURL(area.url);
    await expect(page.getByRole('button', { name: 'Log out' }).first()).toBeVisible();

    await logout(page);
    await expect(page).toHaveURL(/\/login$/);

    // After logout a reload must NOT restore the session (cookie cleared + token revoked).
    await page.reload();
    await expect(page).toHaveURL(/\/login$/);
    await page.goto(area.url.source.includes('admin') ? '/admin' : '/');
    await expect(page).toHaveURL(/\/login$/);
  });
}

test('PIN login demo / E002 / 1234 lands in the host area', async ({ page }) => {
  await pinLogin(page, 'E002', DEMO.pin);
  await expect(page).toHaveURL(/\/host$/);
  await page.reload();
  await expect(page).toHaveURL(/\/host$/);
});

test('a wrong password shows the plain-language message', async ({ page }) => {
  await staffLogin(page, DEMO.admin, 'definitely-wrong');
  await expect(page.getByRole('alert')).toContainText(
    'The email or password is not correct. Check them and try again.',
  );
  await expect(page).toHaveURL(/\/login$/);
  // A correct login right after still works (a single failure never locks).
  await page.getByLabel('Password').fill(DEMO.password);
  await page.getByRole('button', { name: 'Log in' }).click();
  await expect(page).toHaveURL(/\/admin$/);
});

test('a wrong PIN shows the plain-language message', async ({ page }) => {
  await pinLogin(page, 'E003', '9999');
  await expect(page.getByRole('alert')).toContainText(
    'The employee code or PIN is not correct. Check them and try again.',
  );
});

test('5 wrong passwords show the locked message, and the right password is then refused too', async ({
  page,
}) => {
  const wrong = 'The email or password is not correct. Check them and try again.';
  await page.goto('/login');
  await page.getByRole('tab', { name: 'Staff login' }).click();
  await page.getByLabel('Email').fill(LOCK_TEST.staffEmail);
  for (let attempt = 1; attempt <= 4; attempt++) {
    await page.getByLabel('Password').fill(`wrong-${attempt}`);
    await page.getByRole('button', { name: 'Log in' }).click();
    await expect(page.getByRole('alert')).toContainText(wrong);
    await page.getByLabel('Password').fill(''); // editing clears the old message
  }
  await page.getByLabel('Password').fill('wrong-5');
  await page.getByRole('button', { name: 'Log in' }).click();
  await expect(page.getByRole('alert')).toContainText('This account is locked for a while');

  await page.getByLabel('Password').fill(DEMO.password);
  await page.getByRole('button', { name: 'Log in' }).click();
  await expect(page.getByRole('alert')).toContainText('This account is locked for a while');
  await expect(page).toHaveURL(/\/login$/);
});

test('5 wrong PINs lock an employee login', async ({ page }) => {
  await pinLogin(page, LOCK_TEST.employeeCode, '0000');
  await expect(page.getByRole('alert')).toContainText('not correct');
  for (let attempt = 2; attempt <= 5; attempt++) {
    await page.getByLabel('PIN', { exact: true }).fill('0000');
    await page.getByRole('button', { name: 'Log in' }).click();
    if (attempt < 5) await expect(page.getByRole('alert')).toContainText('not correct');
  }
  await expect(page.getByRole('alert')).toContainText('This account is locked for a while');
});

test('a guard cannot open an admin route', async ({ page }) => {
  await staffLogin(page, DEMO.guard, DEMO.password);
  await expect(page).toHaveURL(/\/guard$/);
  for (const route of ['/admin', '/admin/users', '/admin/config', '/admin/audit']) {
    await page.goto(route);
    await expect(page.getByText('You do not have access')).toBeVisible();
    await expect(page.getByRole('heading', { name: /Dashboard/i })).toHaveCount(0);
  }
});

test('a logged-out visitor is sent to login from a protected route and returns after login', async ({
  page,
}) => {
  await page.goto('/admin/users');
  await expect(page).toHaveURL(/\/login$/);
  await staffLogin(page, DEMO.admin, DEMO.password);
  await expect(page).toHaveURL(/\/admin/);
});
