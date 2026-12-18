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
} as const;

/**
 * Dedicated accounts for the wrong-password and lockout tests (see global-setup.ts): one is a
 * made-up staff account, one is a demo host (both sign in with their email).
 */
export const LOCK_TEST = {
  staffEmail: 'e2e-lock@demo.local',
  hostEmail: 'neha@demo.local',
} as const;

/** The demo hosts' sign-in emails by employee code (the seed makes them `<first name>@demo.local`). */
export const HOST_LOGIN: Readonly<Record<string, string>> = {
  E001: 'asha@demo.local',
  E002: 'vikram@demo.local',
  E003: 'priya@demo.local',
  E004: 'rahul@demo.local',
  E005: 'neha@demo.local',
};

/** The mobile number (any common spelling works) of the demo host E002, Vikram Singh. */
export const HOST_MOBILE = '+91 98200 11002';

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

/**
 * Logs in with an email OR a mobile number and a password, and clicks Log in. The one login form
 * serves everybody (ADR-041); there is no organisation field unless the API asks for it. The
 * caller waits for the area to open.
 */
export async function staffLogin(page: Page, login: string, password: string): Promise<void> {
  await page.goto('/login');
  await page.getByLabel('Email or mobile number').fill(login);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Log in' }).click();
}

/**
 * Logs out: clicks the Log out button (guard and auditor headers), or, in the admin and host
 * headers, opens the account menu first and chooses "Log out" there.
 */
export async function logout(page: Page): Promise<void> {
  const button = page.getByRole('button', { name: 'Log out' }).first();
  if (await button.isVisible()) {
    await button.click();
    return;
  }
  await page.getByRole('button', { name: /^Account menu/ }).click();
  await page.getByRole('menuitem', { name: 'Log out' }).click();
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
