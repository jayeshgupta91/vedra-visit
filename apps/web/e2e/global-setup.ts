/**
 * @file e2e/global-setup.ts
 *
 * Runs once before the suite. Prepares (support.ts loads the root `.env`) the
 * accounts used by the lockout tests so the suite is re-runnable inside the 15-minute lock window:
 *   - `e2e-lock@demo.local` (GUARD, password Demo@1234) is created if missing;
 *   - every demo user gets the failed-login counter and lock cleared.
 * This is test setup written straight to the dev DB as the app role (not audited, like the
 * integration-test fixtures). It refuses to run against any database not named `entrygate`.
 */
import { LOCK_TEST, withDb } from './support';

export default async function globalSetup(): Promise<void> {
  await withDb(async (db) => {
    const name = (await db.query<{ n: string }>('SELECT current_database() AS n')).rows[0]?.n;
    if (name !== 'entrygate')
      throw new Error(`E2E must run on the dev DB "entrygate", not "${name}"`);

    // Same password hash as the demo guard, so the account has a known password.
    await db.query(
      `INSERT INTO users (id, tenant_id, name, email, password_hash, role_id, site_ids, is_active, updated_at)
       SELECT gen_random_uuid(), g.tenant_id, 'E2E Lock Test', $1, g.password_hash, g.role_id, g.site_ids, true, now()
       FROM users g JOIN tenants t ON t.id = g.tenant_id
       WHERE t.slug = 'demo' AND g.email = 'guard@demo.local'
       ON CONFLICT (tenant_id, email) DO UPDATE
         SET failed_login_count = 0, locked_until = NULL, is_active = true`,
      [LOCK_TEST.staffEmail],
    );
    // Wrong-credential tests add failed attempts that only a success clears; clear them all so
    // a re-run never starts one step from a lock.
    await db.query(
      `UPDATE users SET failed_login_count = 0, locked_until = NULL
       WHERE tenant_id = (SELECT id FROM tenants WHERE slug = 'demo')`,
    );
  });
}
