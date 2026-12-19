/**
 * @file e2e/zz-audit.spec.ts
 *
 * Risk covered (CLAUDE.md rule 3, SYSTEM_DESIGN §11): what the browser flows did must be in the
 * tamper-evident trail. Runs after the other projects. Reads `audit_logs` of the demo tenant
 * (SELECT only) and checks the AUTH rows the E2E logins produced, that no secret or personal
 * data leaked into `changes`/`meta`, and that `POST /audit/integrity/verify` as admin answers OK.
 */
import { DEMO, LOCK_TEST, expect, test, withDb } from './support';

const API = 'http://localhost:4100/api/v1';

test('AUTH rows exist for the E2E logins, failures, lockout and logout', async () => {
  const counts = await withDb(async (db) => {
    const { rows } = await db.query<{ action: string; outcome: string; n: string }>(
      `SELECT action, outcome, count(*) AS n FROM audit_logs
       WHERE tenant_id = (SELECT id FROM tenants WHERE slug = 'demo') AND category = 'AUTH'
       GROUP BY action, outcome`,
    );
    return Object.fromEntries(rows.map((r) => [`${r.action}/${r.outcome}`, Number(r.n)]));
  });
  console.log('AUTH audit rows (demo tenant):', JSON.stringify(counts));
  expect(counts['AUTH.LOGGED_IN/SUCCESS']).toBeGreaterThanOrEqual(8);
  expect(counts['AUTH.LOGGED_OUT/SUCCESS']).toBeGreaterThanOrEqual(4);
  expect(counts['AUTH.LOGIN_FAILED/FAILED'] ?? counts['AUTH.LOGIN_FAILED/DENIED']).toBeGreaterThan(
    5,
  );
  // Growing delay (ADR-047): AUTH.LOGIN_DELAYED replaced AUTH.ACCOUNT_LOCKED.
  const locked = Object.keys(counts).filter((k) => k.startsWith('AUTH.LOGIN_DELAYED'));
  expect(locked.length).toBeGreaterThan(0);
});

test('the lock-test account has a LOGIN_DELAYED row attributed to it and no password text anywhere', async () => {
  await withDb(async (db) => {
    const locked = await db.query(
      `SELECT count(*) AS n FROM audit_logs
       WHERE tenant_id = (SELECT id FROM tenants WHERE slug = 'demo') AND action = 'AUTH.LOGIN_DELAYED'
         AND entity_id = (SELECT id::text FROM users WHERE email = $1)`,
      [LOCK_TEST.staffEmail],
    );
    expect(Number((locked.rows[0] as { n: string }).n)).toBeGreaterThan(0);

    // No secret ever appears in changes/meta/label: the E2E passwords are known strings.
    const leaks = await db.query(
      `SELECT count(*) AS n FROM audit_logs
       WHERE concat_ws(' ', changes::text, meta::text, entity_label, reason) ~* $1`,
      ['Demo@1234|wrong-[0-9]|definitely-wrong'],
    );
    expect(Number((leaks.rows[0] as { n: string }).n)).toBe(0);
  });
});

test('POST /audit/integrity/verify as admin returns OK over the whole chain', async ({
  request,
}) => {
  const login = await request.post(`${API}/auth/login`, {
    data: { email: DEMO.admin, password: DEMO.password },
    headers: { 'X-Forwarded-For': '10.99.99.99' },
  });
  expect(login.status()).toBe(200);
  const { accessToken } = (await login.json()) as { accessToken: string };
  const verify = await request.post(`${API}/audit/integrity/verify`, {
    headers: { Authorization: `Bearer ${accessToken}`, 'X-Forwarded-For': '10.99.99.99' },
  });
  expect(verify.status()).toBe(200);
  const body = (await verify.json()) as { status: string; uptoSeq: string; brokenAtSeq?: number };
  console.log('integrity verify:', JSON.stringify(body));
  expect(body.status).toBe('OK');
  expect(Number(body.uptoSeq)).toBeGreaterThan(20);
});
