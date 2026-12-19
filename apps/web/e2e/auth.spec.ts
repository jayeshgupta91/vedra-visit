/**
 * @file e2e/auth.spec.ts
 *
 * Risk covered (ROADMAP step 1 "Done when"): real browser + real API login flows. The one login
 * form (email or mobile number + password, ADR-041) lands in the right role area; a reload keeps the session through the httpOnly refresh
 * cookie (Vite proxy path); logout really ends it; wrong credentials show the plain-language
 * message and 5 wrong tries ask to wait (growing delay, ADR-047: never a lock); a guard cannot
 * use an admin screen.
 */
import {
  DEMO,
  HOST_LOGIN,
  HOST_MOBILE,
  LOCK_TEST,
  expect,
  logout,
  staffLogin,
  test,
} from './support';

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
    // The auditor header shows a Log out button; admin, host and guard have the account menu.
    await expect(
      page.getByRole('button', { name: /^(Log out|Account menu)/ }).first(),
    ).toBeVisible();

    await logout(page);
    await expect(page).toHaveURL(/\/login$/);

    // After logout a reload must NOT restore the session (cookie cleared + token revoked).
    await page.reload();
    await expect(page).toHaveURL(/\/login$/);
    await page.goto(area.url.source.includes('admin') ? '/admin' : '/');
    await expect(page).toHaveURL(/\/login$/);
  });
}

test('a host signs in with an email and lands in the host area only', async ({ page }) => {
  await staffLogin(page, HOST_LOGIN['E001']!, DEMO.password);
  await expect(page).toHaveURL(/\/host$/);
  await page.reload();
  await expect(page).toHaveURL(/\/host$/);
});

test('a host signs in with a mobile number (+91, spaces) and lands in the host area', async ({
  page,
}) => {
  await staffLogin(page, HOST_MOBILE, DEMO.password);
  await expect(page).toHaveURL(/\/host$/);
});

test('a wrong password shows the plain-language message', async ({ page }) => {
  await staffLogin(page, DEMO.admin, 'definitely-wrong');
  await expect(page.getByRole('alert')).toContainText(
    'The email, mobile number or password is not correct. Check them and try again.',
  );
  await expect(page).toHaveURL(/\/login$/);
  // A correct login right after still works (a single failure never locks).
  await page.getByLabel('Password').fill(DEMO.password);
  await page.getByRole('button', { name: 'Log in' }).click();
  await expect(page).toHaveURL(/\/admin$/);
});

test('a wrong password for a host email shows the plain-language message', async ({ page }) => {
  await staffLogin(page, HOST_LOGIN['E003']!, 'definitely-wrong');
  await expect(page.getByRole('alert')).toContainText(
    'The email, mobile number or password is not correct. Check them and try again.',
  );
});

test('5 wrong passwords ask to wait, and the right password works once the wait is over', async ({
  page,
}) => {
  const wrong = 'The email, mobile number or password is not correct. Check them and try again.';
  await page.goto('/login');
  await page.getByLabel('Email or mobile number').fill(LOCK_TEST.staffEmail);
  for (let attempt = 1; attempt <= 4; attempt++) {
    await page.getByLabel('Password').fill(`wrong-${attempt}`);
    await page.getByRole('button', { name: 'Log in' }).click();
    await expect(page.getByRole('alert')).toContainText(wrong);
    await page.getByLabel('Password').fill(''); // editing clears the old message
  }
  await page.getByLabel('Password').fill('wrong-5');
  await page.getByRole('button', { name: 'Log in' }).click();
  await expect(page.getByRole('alert')).toContainText('Too many wrong passwords');

  // The first wait is 1 second; the account is never locked.
  await page.waitForTimeout(1_500);
  await page.getByLabel('Password').fill(DEMO.password);
  await page.getByRole('button', { name: 'Log in' }).click();
  await expect(page).not.toHaveURL(/\/login$/);
});

test('5 wrong passwords slow down a host who signs in with an email', async ({ page }) => {
  await staffLogin(page, LOCK_TEST.hostEmail, 'wrong-1');
  await expect(page.getByRole('alert')).toContainText('not correct');
  for (let attempt = 2; attempt <= 5; attempt++) {
    await page.getByLabel('Password').fill(`wrong-${attempt}`);
    await page.getByRole('button', { name: 'Log in' }).click();
    if (attempt < 5) await expect(page.getByRole('alert')).toContainText('not correct');
  }
  await expect(page.getByRole('alert')).toContainText('Too many wrong passwords');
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
