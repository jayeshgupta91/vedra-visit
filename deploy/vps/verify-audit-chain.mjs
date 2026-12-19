/**
 * @file deploy/vps/verify-audit-chain.mjs
 *
 * READ-ONLY check of the tamper-evident audit trail (SYSTEM_DESIGN §11.3) of every tenant in one
 * database, with the app's own `ChainVerifier` (compiled in the release, so the rules can never
 * drift from the API's). Used by restore.sh after restoring a backup into a scratch database
 * (SECURITY_PLAN B12 monthly restore test) and after a live restore when moving servers.
 *
 * Unlike the API's "verify integrity" action, it writes nothing (no checkpoint, no audit row): the
 * session is read-only, so it is safe on a restored copy and on the live database.
 *
 * Usage:  node verify-audit-chain.mjs [--release /srv/entrygate/current]  < url-on-stdin
 *   The database URL is read from stdin (never from argv: it holds a password and argv is visible
 *   in `ps`), or from EG_VERIFY_DATABASE_URL when stdin is a terminal (local development).
 * Output: one line per tenant (slug, rows, OK/BROKEN, the anchoring checkpoint). No personal data.
 * Exit:   0 every chain OK · 1 at least one chain BROKEN · 2 error.
 */
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const PAGE = 2000;

/** Reads all of stdin (the database URL). */
async function readStdin() {
  if (process.stdin.isTTY) return '';
  let data = '';
  for await (const chunk of process.stdin) data += chunk;
  return data.trim();
}

/** Maps a snake_case `audit_logs` row to the camelCase shape `ChainVerifier` expects. */
function toStoredRow(r) {
  return {
    tenantId: r.tenant_id,
    seq: r.seq,
    at: r.at,
    requestId: r.request_id,
    actorType: r.actor_type,
    actorUserId: r.actor_user_id,
    actorName: r.actor_name,
    actorRole: r.actor_role,
    siteId: r.site_id,
    gateId: r.gate_id,
    ip: r.ip,
    userAgent: r.user_agent,
    deviceId: r.device_id,
    category: r.category,
    action: r.action,
    entity: r.entity,
    entityId: r.entity_id,
    entityLabel: r.entity_label,
    outcome: r.outcome,
    reason: r.reason,
    changes: r.changes,
    meta: r.meta,
    prevHash: r.prev_hash,
    hash: r.hash,
  };
}

async function main() {
  const args = process.argv.slice(2);
  let release = '/srv/entrygate/current';
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '--release') release = args[++i];
    else throw new Error(`unknown option ${args[i]}`);
  }
  const url = (await readStdin()) || process.env.EG_VERIFY_DATABASE_URL;
  if (!url) throw new Error('database URL expected on stdin');

  const apiDir = path.join(release, 'apps', 'api');
  // Resolve pg and the compiled verifier from the release, wherever this file is installed.
  const require = createRequire(path.join(apiDir, 'package.json'));
  const pg = require('pg');
  const { ChainVerifier } = await import(
    pathToFileURL(path.join(apiDir, 'dist', 'modules', 'audit', 'audit-chain.js')).href
  );
  // seq / upto_seq are bigint columns: the verifier compares BigInts.
  pg.types.setTypeParser(20, (v) => BigInt(v));

  const client = new pg.Client({
    connectionString: url,
    // UTC like the API (ADR-018); read-only so this check can never change the trail.
    options: '-c TimeZone=UTC -c default_transaction_read_only=on',
  });
  await client.connect();
  let broken = 0;
  try {
    const tenants = await client.query('select id, slug from tenants order by slug');
    for (const t of tenants.rows) {
      const anchorRes = await client.query(
        `select upto_seq, hash from audit_checkpoints
          where tenant_id = $1 and status = 'OK' and upto_seq > 0 and hash is not null
          order by verified_at desc, id desc limit 1`,
        [t.id],
      );
      const anchor = anchorRes.rows[0]
        ? { seq: anchorRes.rows[0].upto_seq, hash: anchorRes.rows[0].hash }
        : null;
      const maxRes = await client.query(
        'select coalesce(max(seq), 0) as max from audit_logs where tenant_id = $1',
        [t.id],
      );
      const uptoSeq = BigInt(maxRes.rows[0].max);
      const verifier = new ChainVerifier(anchor);
      let cursor = 0n;
      let rows = 0;
      while (!verifier.isBroken && cursor < uptoSeq) {
        const page = await client.query(
          `select tenant_id, seq, at, request_id, actor_type, actor_user_id, actor_name, actor_role,
                  site_id, gate_id, ip, user_agent, device_id, category, action, entity, entity_id,
                  entity_label, outcome, reason, changes, meta, prev_hash, hash
             from audit_logs where tenant_id = $1 and seq > $2 and seq <= $3
            order by seq limit ${PAGE}`,
          [t.id, cursor.toString(), uptoSeq.toString()],
        );
        if (page.rows.length === 0) break;
        for (const r of page.rows) {
          rows += 1;
          if (!verifier.push(toStoredRow(r))) break;
        }
        cursor = page.rows.at(-1).seq;
      }
      const res = verifier.result(uptoSeq);
      if (res.status !== 'OK') broken += 1;
      const anchorText = anchor ? `anchored at checkpoint #${anchor.seq}` : 'no earlier checkpoint';
      console.log(
        `${res.status === 'OK' ? 'OK    ' : 'BROKEN'} tenant ${t.slug}: ${rows} rows, verified up to #${res.uptoSeq}` +
          (res.brokenAtSeq !== null ? `, first break at #${res.brokenAtSeq}` : '') +
          ` (${anchorText})`,
      );
    }
    if (tenants.rows.length === 0) console.log('no tenants in this database');
  } finally {
    await client.end();
  }
  return broken === 0 ? 0 : 1;
}

main().then(
  (code) => process.exit(code),
  (err) => {
    // No stack, no URL: the message only (it never contains the password).
    console.error(`verify-audit-chain: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(2);
  },
);
