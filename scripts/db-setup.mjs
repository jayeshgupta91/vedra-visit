/**
 * @file scripts/db-setup.mjs
 *
 * Creates (or repairs) the Entry Gate databases and roles on the LOCAL PostgreSQL server.
 * Idempotent: safe to run any number of times (`npm run db:setup`).
 *
 * What it does (ADR-006, CONVENTIONS §4):
 *   1. Roles
 *      - entrygate_owner: owns the schema and runs Prisma migrations.
 *        Has CREATEDB only because `prisma migrate dev` needs a temporary "shadow" database.
 *        Production uses `prisma migrate deploy`, which does not, so CREATEDB is not granted there.
 *      - entrygate_app: runtime role used by the API. Data access only (no DDL).
 *   2. Databases: `entrygate` (dev) and `entrygate_test` (integration tests), owned by entrygate_owner.
 *   3. Privileges in each DB:
 *      - PUBLIC loses CONNECT; only the two entrygate roles may connect.
 *      - Default privileges: every table entrygate_owner creates later is automatically
 *        readable/writable by entrygate_app. Append-only tables (audit_logs) REVOKE
 *        UPDATE/DELETE explicitly in their own migration.
 *   4. Each DB defaults sessions to the UTC time zone (ALTER DATABASE … SET timezone, ADR-018).
 *   5. Runtime limits for entrygate_app in each DB (SECURITY_PLAN B9, ADR-047):
 *      statement_timeout and idle_in_transaction_session_timeout of APP_SESSION_TIMEOUT, so one
 *      runaway query or a transaction left open cannot hold the small connection pool. Set per
 *      role AND database (ALTER ROLE … IN DATABASE), so no other role or database is affected;
 *      the owner role (migrations) has no limit.
 *
 * SAFETY: this server also hosts other projects' databases. This script only ever creates or
 * alters objects named `entrygate*`. It never drops anything.
 *
 * Reads credentials from the gitignored `.env` (Node's built-in loader; no dotenv needed).
 */
import pg from 'pg';

process.loadEnvFile(new URL('../.env', import.meta.url));

const {
  PG_HOST = 'localhost',
  PG_PORT = '5432',
  PG_SUPERUSER = 'postgres',
  PG_SUPERUSER_PASSWORD,
  ENTRYGATE_OWNER_PASSWORD,
  ENTRYGATE_APP_PASSWORD,
} = process.env;

const OWNER = 'entrygate_owner';
const APP = 'entrygate_app';
const DATABASES = ['entrygate', 'entrygate_test'];
/**
 * Longest statement and longest idle-in-transaction time of an API session (B9). 120 s: the
 * slowest legitimate work (audit integrity verify, report/audit exports, which read in batches)
 * finishes well within it on demo-size data.
 */
const APP_SESSION_TIMEOUT = '120s';

/**
 * Role passwords are inlined into DDL (CREATE ROLE can't take bind parameters), so restrict
 * them to a safe character set instead of trying to escape arbitrary input.
 * @param {string} name - env var name, for the error message
 * @param {string|undefined} value - the password
 */
function assertSafePassword(name, value) {
  if (!value || !/^[A-Za-z0-9_-]{16,}$/.test(value)) {
    throw new Error(`${name} must be set in .env: at least 16 chars of [A-Za-z0-9_-]`);
  }
}

/**
 * Opens a superuser connection to the given database.
 * @param {string} database
 * @returns {Promise<pg.Client>}
 */
async function connect(database) {
  const client = new pg.Client({
    host: PG_HOST,
    port: Number(PG_PORT),
    user: PG_SUPERUSER,
    password: PG_SUPERUSER_PASSWORD,
    database,
  });
  await client.connect();
  return client;
}

/**
 * Creates the role, or resets its password if it already exists (so `.env` stays the
 * source of truth after a password rotation).
 * @param {pg.Client} db
 * @param {string} role
 * @param {string} password
 * @param {string} attributes - extra role attributes, e.g. 'CREATEDB'
 */
async function upsertRole(db, role, password, attributes) {
  const { rowCount } = await db.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [role]);
  const verb = rowCount ? 'ALTER' : 'CREATE';
  await db.query(
    `${verb} ROLE ${role} WITH LOGIN NOSUPERUSER NOCREATEROLE ${attributes} PASSWORD '${password}'`,
  );
  console.log(`  role ${role}: ${rowCount ? 'updated' : 'created'}`);
}

/**
 * Creates the database owned by entrygate_owner unless it already exists.
 * CREATE DATABASE can't run inside a transaction, so this is a plain statement.
 * @param {pg.Client} db
 * @param {string} name
 */
async function ensureDatabase(db, name) {
  const { rowCount } = await db.query('SELECT 1 FROM pg_database WHERE datname = $1', [name]);
  if (!rowCount) {
    await db.query(`CREATE DATABASE ${name} OWNER ${OWNER} ENCODING 'UTF8' TEMPLATE template0`);
    console.log(`  database ${name}: created`);
  } else {
    console.log(`  database ${name}: exists`);
  }
  // Every new session in this DB defaults to UTC (ADR-018, CONVENTIONS §2 "store UTC"). The
  // server's own default zone is the machine's (Asia/Calcutta on the dev box), and the Prisma 7
  // pg adapter drops the offset when parsing `timestamptz` text, so a non-UTC session shifts
  // every Date read. PrismaService and the seed also pass `-c TimeZone=UTC` per connection;
  // this makes UTC the default for every other client too (psql, scripts, Prisma Studio).
  // Idempotent: re-setting the same value is a no-op. Applies to sessions opened afterwards.
  await db.query(`ALTER DATABASE ${name} SET timezone TO 'UTC'`);
  await db.query(`REVOKE ALL ON DATABASE ${name} FROM PUBLIC`);
  await db.query(`GRANT CONNECT, TEMPORARY ON DATABASE ${name} TO ${APP}`);
  await db.query(`GRANT ALL ON DATABASE ${name} TO ${OWNER}`);
  // B9: only entrygate_app, only in this entrygate database. Applies to new connections.
  await db.query(
    `ALTER ROLE ${APP} IN DATABASE ${name} SET statement_timeout = '${APP_SESSION_TIMEOUT}'`,
  );
  await db.query(
    `ALTER ROLE ${APP} IN DATABASE ${name} SET idle_in_transaction_session_timeout = '${APP_SESSION_TIMEOUT}'`,
  );
}

/**
 * Sets schema ownership and the default privileges that make the least-privilege
 * app role work without per-migration grants for ordinary tables.
 * @param {string} name - database name
 */
async function configureSchema(name) {
  const db = await connect(name);
  try {
    await db.query(`ALTER SCHEMA public OWNER TO ${OWNER}`);
    await db.query(`REVOKE CREATE ON SCHEMA public FROM PUBLIC`);
    await db.query(`GRANT USAGE ON SCHEMA public TO ${APP}`);
    await db.query(
      `ALTER DEFAULT PRIVILEGES FOR ROLE ${OWNER} IN SCHEMA public
         GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO ${APP}`,
    );
    await db.query(
      `ALTER DEFAULT PRIVILEGES FOR ROLE ${OWNER} IN SCHEMA public
         GRANT USAGE, SELECT ON SEQUENCES TO ${APP}`,
    );
    await db.query(
      `ALTER DEFAULT PRIVILEGES FOR ROLE ${OWNER} IN SCHEMA public
         GRANT EXECUTE ON FUNCTIONS TO ${APP}`,
    );
    console.log(`  schema ${name}.public: owner + default privileges set`);
  } finally {
    await db.end();
  }
}

async function main() {
  assertSafePassword('ENTRYGATE_OWNER_PASSWORD', ENTRYGATE_OWNER_PASSWORD);
  assertSafePassword('ENTRYGATE_APP_PASSWORD', ENTRYGATE_APP_PASSWORD);
  if (!PG_SUPERUSER_PASSWORD) throw new Error('PG_SUPERUSER_PASSWORD must be set in .env');

  console.log(`Entry Gate DB setup on ${PG_HOST}:${PG_PORT}`);
  const admin = await connect('postgres');
  try {
    await upsertRole(admin, OWNER, ENTRYGATE_OWNER_PASSWORD, 'CREATEDB');
    await upsertRole(admin, APP, ENTRYGATE_APP_PASSWORD, 'NOCREATEDB');
    for (const name of DATABASES) await ensureDatabase(admin, name);
  } finally {
    await admin.end();
  }
  for (const name of DATABASES) await configureSchema(name);
  console.log('Done.');
}

main().catch((err) => {
  console.error('db:setup failed:', err.message);
  process.exit(1);
});
