/**
 * @file e2e/support.ts
 *
 * Shared E2E helpers: the demo credentials, a `test` fixture that gives every test its own
 * client IP, UI login helpers, and a read-only DB connection for audit checks.
 *
 * Why the IP fixture: the API rate-limits auth routes to 20/min per client IP (ADR-016), and a
 * whole suite from one machine would trip it. The API trusts `X-Forwarded-For` from loopback
 * (app.setup.ts `trust proxy`), and the Vite proxy forwards that header, so each test sends a
 * unique address and gets its own bucket. This only exercises existing behaviour; no app change.
 */
import { randomInt } from 'node:crypto';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { expect, test as base, type Page } from '@playwright/test';
import pg from 'pg';

// Root .env: DATABASE_URL for the audit checks (a no-op when the variable is already set).
const ENV_FILE = path.resolve(import.meta.dirname, '../../../.env');
if (existsSync(ENV_FILE)) process.loadEnvFile(ENV_FILE);

/** Demo accounts from `npm run db:seed` (docs/SETUP.md "Demo accounts"). */
export const DEMO = {
  tenant: 'demo',
  password: 'Demo@1234',
  admin: 'admin@demo.local',
  security: 'security@demo.local',
  guard: 'guard@demo.local',
  auditor: 'auditor@demo.local',
  pin: '1234',
} as const;

/** Dedicated accounts for the wrong-password and lockout tests (see global-setup.ts). */
export const LOCK_TEST = {
  staffEmail: 'e2e-lock@demo.local',
  employeeCode: 'E005',
} as const;

/** A random private address for X-Forwarded-For. */
export function randomIp(): string {
  return `10.${randomInt(1, 250)}.${randomInt(1, 250)}.${randomInt(1, 250)}`;
}

/** `test` with a per-test client IP (see file header). */
export const test = base.extend<{ clientIp: string }>({
  // The second parameter is Playwright's `use` callback; it is renamed `provide` because the
  // React hooks lint rule mistakes any function called `use` for a hook.
  // eslint-disable-next-line no-empty-pattern
  clientIp: async ({}, provide) => {
    await provide(randomIp());
  },
  context: async ({ context, clientIp }, provide) => {
    await context.setExtraHTTPHeaders({ 'X-Forwarded-For': clientIp });
    await provide(context);
  },
});
export { expect };

/** Logs in on the "Staff login" tab and waits for the area to open. */
export async function staffLogin(page: Page, email: string, password: string): Promise<void> {
  await page.goto('/login');
  await page.getByRole('tab', { name: 'Staff login' }).click();
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Log in' }).click();
}

/** Opens the PIN tab, types the employee code and the PIN. */
export async function pinLogin(
  page: Page,
  employeeCode: string,
  pin: string,
  tenant: string = DEMO.tenant,
): Promise<void> {
  await page.goto('/login');
  await page.getByRole('tab', { name: 'Employee PIN' }).click();
  const org = page.getByLabel('Organisation code');
  if (await org.isVisible().catch(() => false)) await org.fill(tenant);
  await page.getByLabel('Employee code').fill(employeeCode);
  await page.getByLabel('PIN', { exact: true }).fill(pin);
  await page.getByRole('button', { name: 'Log in' }).click();
}

/** Clicks the visible Log out button. */
export async function logout(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Log out' }).first().click();
}

/** A read-only-in-practice connection to the dev database as the app role (from the root .env). */
export async function withDb<T>(fn: (client: pg.Client) => Promise<T>): Promise<T> {
  const url = process.env['DATABASE_URL'];
  if (!url) throw new Error('DATABASE_URL is not set (root .env)');
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end();
  }
}
