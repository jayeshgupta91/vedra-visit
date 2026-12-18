/**
 * @file deploy/vps/set-demo-passwords.mjs
 *
 * Replaces the PUBLISHED demo password (Demo@1234, which is in the repo docs) with a private one
 * right after the demo seed runs on an internet-facing server. Run by deploy.sh with SEED=1
 * through the SSH tunnel; never needed locally.
 *
 * Env: MIGRATION_DATABASE_URL (owner, via tunnel), DEMO_PASSWORD (required, ≥ 10 chars).
 *
 * Only touches users of the demo tenant (slug `demo`) that have a password: admins, guards,
 * auditors and the demo hosts and director alike, since everybody signs in with email or mobile +
 * password (ADR-041; PIN login was removed). Also clears failed-login counters and locks. This
 * is a deployment-time credential reset done as the schema owner, outside the API, so it is not
 * in the audit trail; it is logged here and in the deploy output instead.
 */
import argon2 from 'argon2';
import pg from 'pg';

const { MIGRATION_DATABASE_URL: url, DEMO_PASSWORD: password } = process.env;

if (!url) throw new Error('MIGRATION_DATABASE_URL is required');
if (!password || password.length < 10)
  throw new Error('DEMO_PASSWORD must be at least 10 characters');

const client = new pg.Client({ connectionString: url, options: '-c TimeZone=UTC' });
await client.connect();
try {
  // Same hashing family as the API (argon2id); the API verifies any argon2id parameters.
  const pwHash = await argon2.hash(password, { type: argon2.argon2id });
  const pw = await client.query(
    `UPDATE users SET password_hash = $1, failed_login_count = 0, locked_until = NULL
       WHERE password_hash IS NOT NULL
         AND tenant_id = (SELECT id FROM tenants WHERE slug = 'demo')`,
    [pwHash],
  );
  console.log(`Demo credentials replaced: ${pw.rowCount} password(s).`);
} finally {
  await client.end();
}
