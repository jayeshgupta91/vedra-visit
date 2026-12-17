/**
 * @file scripts/db-reset.mjs
 *
 * `npm run db:reset`: wipes the LOCAL DEV database `entrygate` back to an empty schema, so that
 * `npm run db:migrate && npm run db:seed` rebuild it from scratch (ROADMAP §3 Step 1 "done when").
 *
 * SAFETY (this Postgres also hosts other projects' databases, CLAUDE.md):
 *   - Connects with MIGRATION_DATABASE_URL (role `entrygate_owner`), never as the superuser,
 *     so even a mistake cannot reach databases that role does not own.
 *   - Refuses to run unless the URL's database is exactly `entrygate` and the user is
 *     `entrygate_owner`, and refuses when NODE_ENV=production. The test DB `entrygate_test` is
 *     reset by the integration test harness, not by this script.
 *   - Refuses unless the URL's host is local (`localhost`, `127.0.0.1`, `::1`), so a .env that
 *     points at a shared, staging or production server can never be wiped by accident even if
 *     it reuses the same DB and role names (review n12). There is deliberately no interactive
 *     "are you sure" prompt: developers and tests run `npm run db:reset` non-interactively.
 *
 * Why not `prisma migrate reset`: it drops and re-creates the `public` schema, which also
 * deletes the schema-level grants and default privileges that make the least-privilege
 * `entrygate_app` role work (ADR-009), and then applies migrations before they could be restored.
 * Here we re-create the schema, restore those privileges first (mirroring
 * scripts/db-setup.mjs `configureSchema`; keep the two in sync), and leave migrating to the
 * normal `db:migrate` command.
 */
import pg from 'pg';

process.loadEnvFile(new URL('../.env', import.meta.url));

const EXPECTED_DB = 'entrygate';
const EXPECTED_USER = 'entrygate_owner';
const APP = 'entrygate_app';
/** Hosts treated as "this machine". WHATWG URL keeps IPv6 brackets in `hostname` ("[::1]"). */
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

/**
 * Parses MIGRATION_DATABASE_URL and refuses anything other than the local dev DB as the owner role.
 * @returns {string} the connection string
 */
function checkedUrl() {
  if (process.env.NODE_ENV === 'production') {
    throw new Error('db:reset is a development tool and never runs with NODE_ENV=production');
  }
  const raw = process.env.MIGRATION_DATABASE_URL;
  if (!raw) throw new Error('MIGRATION_DATABASE_URL is not set in .env');
  const url = new URL(raw);
  const database = decodeURIComponent(url.pathname.replace(/^\//, ''));
  const user = decodeURIComponent(url.username);
  const host = url.hostname.toLowerCase();
  // libpq also honours a `?host=` query parameter, which overrides the authority part; check
  // it too so the URL can't name localhost while actually connecting elsewhere.
  const hostParam = url.searchParams.get('host');
  for (const h of [host, hostParam].filter((v) => v !== null)) {
    if (!LOCAL_HOSTS.has(h.toLowerCase())) {
      throw new Error(
        `Refusing to reset: host "${h}" is not local (allowed: localhost, 127.0.0.1, ::1)`,
      );
    }
  }
  if (database !== EXPECTED_DB || user !== EXPECTED_USER) {
    throw new Error(
      `Refusing to reset: expected database "${EXPECTED_DB}" as "${EXPECTED_USER}", ` +
        `got database "${database}" as "${user}"`,
    );
  }
  return raw;
}

async function main() {
  const client = new pg.Client({ connectionString: checkedUrl() });
  await client.connect();
  try {
    // Belt and braces: confirm on the live connection, not just in the URL text.
    const { rows } = await client.query('SELECT current_database() AS db, current_user AS usr');
    if (rows[0].db !== EXPECTED_DB || rows[0].usr !== EXPECTED_USER) {
      throw new Error(`Refusing to reset: connected to ${rows[0].db} as ${rows[0].usr}`);
    }
    console.log(`Resetting database "${EXPECTED_DB}" (schema public)…`);
    await client.query('BEGIN');
    await client.query('DROP SCHEMA IF EXISTS public CASCADE');
    await client.query('CREATE SCHEMA public');
    // Same privileges as db-setup.mjs configureSchema(). The owner can set default privileges
    // for its own future objects, so no superuser is needed here.
    await client.query('REVOKE CREATE ON SCHEMA public FROM PUBLIC');
    await client.query(`GRANT USAGE ON SCHEMA public TO ${APP}`);
    await client.query(
      `ALTER DEFAULT PRIVILEGES FOR ROLE ${EXPECTED_USER} IN SCHEMA public
         GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO ${APP}`,
    );
    await client.query(
      `ALTER DEFAULT PRIVILEGES FOR ROLE ${EXPECTED_USER} IN SCHEMA public
         GRANT USAGE, SELECT ON SEQUENCES TO ${APP}`,
    );
    await client.query(
      `ALTER DEFAULT PRIVILEGES FOR ROLE ${EXPECTED_USER} IN SCHEMA public
         GRANT EXECUTE ON FUNCTIONS TO ${APP}`,
    );
    await client.query('COMMIT');
    console.log('Done. The schema is empty. Next: npm run db:migrate && npm run db:seed');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    await client.end();
  }
}

main().catch((err) => {
  console.error('db:reset failed:', err.message);
  process.exit(1);
});
