/**
 * @file deploy/vps/set-demo-passwords.mjs
 *
 * Replaces the PUBLISHED demo credentials (Demo@1234 / PIN 1234, which are in the repo docs) with
 * private ones right after the demo seed runs on an internet-facing server. Run by deploy.sh with
 * SEED=1 through the SSH tunnel; never needed locally.
 *
 * Env: MIGRATION_DATABASE_URL (owner, via tunnel), DEMO_PASSWORD (required, ≥ 10 chars),
 *      DEMO_PIN (optional, 4–8 digits).
 *
 * Only touches users of the demo tenant (slug `demo`). Also clears failed-login counters and locks.
 * This is a deployment-time credential reset done as the schema owner, outside the API, so it is not
 * in the audit trail; it is logged here and in the deploy output instead.
 */
import argon2 from 'argon2';
import pg from 'pg';

const { MIGRATION_DATABASE_URL: url, DEMO_PASSWORD: password, DEMO_PIN: pin } = process.env;

if (!url) throw new Error('MIGRATION_DATABASE_URL is required');
if (!password || password.length < 10)
  throw new Error('DEMO_PASSWORD must be at least 10 characters');
if (pin && !/^\d{4,8}$/.test(pin)) throw new Error('DEMO_PIN must be 4–8 digits');

// Same hashing family as the API (argon2id); the API verifies any argon2id parameters.
const hash = (secret) => argon2.hash(secret, { type: argon2.argon2id });

const client = new pg.Client({ connectionString: url, options: '-c TimeZone=UTC' });
await client.connect();
try {
  const pwHash = await hash(password);
  const pw = await client.query(
    `UPDATE users SET password_hash = $1, failed_login_count = 0, locked_until = NULL
       WHERE password_hash IS NOT NULL
         AND tenant_id = (SELECT id FROM tenants WHERE slug = 'demo')`,
    [pwHash],
  );
  let pins = 0;
  if (pin) {
    const r = await client.query(
      `UPDATE users SET pin_hash = $1, failed_login_count = 0, locked_until = NULL
         WHERE pin_hash IS NOT NULL
           AND tenant_id = (SELECT id FROM tenants WHERE slug = 'demo')`,
      [await hash(pin)],
    );
    pins = r.rowCount ?? 0;
  }
  console.log(
    `Demo credentials replaced: ${pw.rowCount} password(s)${pin ? `, ${pins} PIN(s)` : ''}.`,
  );
} finally {
  await client.end();
}
