/**
 * @file apps/web/scripts/route-size.mjs
 *
 * Reports the gzipped JavaScript a browser downloads for a route (CONVENTIONS §7 performance
 * budget: guard route <= 250 KB JS gzipped). It starts from the build's index.html entry,
 * follows the static `import`s of every chunk, then adds the chunks of the route's lazy modules
 * (matched by file-name prefix). Run after `npm run build -w @entrygate/web`:
 *
 *   node apps/web/scripts/route-size.mjs            # all areas
 *   node apps/web/scripts/route-size.mjs guard      # one area
 *
 * Exits with code 1 when the guard route is over its budget, so CI can enforce it.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';

const DIST = fileURLToPath(new URL('../dist/', import.meta.url));
const BUDGET_KB = 250;
/** The budget is enforced for the guard route (tablet at the gate); other areas are reported only. */
const ENFORCED = new Set(['guard']);

/** Lazy chunks (file-name prefixes) each area loads on top of the shared entry. */
const AREAS = {
  login: ['LoginPage', 'AccountButton'],
  guard: ['GuardLayout', 'GuardHomePage', 'navConfig', 'AccountButton'],
  host: ['HostLayout', 'MyVisitorsPage', 'navConfig'],
  admin: [
    'AdminLayout',
    'AdminHomePage',
    'DashboardPage',
    'navConfig',
    'AccountButton',
    'menu',
    'layout',
  ],
  auditor: ['AuditorLayout', 'AuditLogPage', 'navConfig', 'AccountButton', 'menu', 'layout'],
};

const assets = readdirSync(`${DIST}assets`).filter((f) => f.endsWith('.js'));
const cache = new Map();

/** Gzipped size of a chunk plus the names of the chunks it statically imports. */
function inspect(file) {
  if (!cache.has(file)) {
    const code = readFileSync(`${DIST}assets/${file}`, 'utf8');
    const deps = [...code.matchAll(/(?:from|import)\s*["']\.\/([^"']+\.js)["']/g)].map((m) => m[1]);
    cache.set(file, { gz: gzipSync(code).length, deps });
  }
  return cache.get(file);
}

/** All chunks reachable from `start` through static imports. */
function closure(start, seen = new Set()) {
  if (seen.has(start)) return seen;
  seen.add(start);
  for (const dep of inspect(start).deps) closure(dep, seen);
  return seen;
}

const html = readFileSync(`${DIST}index.html`, 'utf8');
const entry = /src="\/assets\/([^"]+\.js)"/.exec(html)?.[1];
if (!entry) throw new Error('No entry script found in dist/index.html');

const only = process.argv[2];
let failed = false;
for (const [area, prefixes] of Object.entries(AREAS)) {
  if (only && only !== area) continue;
  const files = closure(entry);
  for (const prefix of prefixes) {
    for (const file of assets.filter((f) => f.startsWith(`${prefix}-`))) closure(file, files);
  }
  const kb = [...files].reduce((sum, f) => sum + inspect(f).gz, 0) / 1024;
  const over = kb > BUDGET_KB;
  failed ||= over && ENFORCED.has(area);
  if (process.env.VERBOSE) {
    for (const f of [...files]
      .sort((a, b) => inspect(b).gz - inspect(a).gz)
      .slice(0, Number(process.env.VERBOSE_N ?? 14))) {
      console.log(`    ${(inspect(f).gz / 1024).toFixed(1).padStart(6)} KB  ${f}`);
    }
  }
  console.log(
    `${area.padEnd(8)} ${kb.toFixed(1).padStart(7)} KB gz  (${files.size} chunks)  ${over ? (ENFORCED.has(area) ? 'OVER BUDGET' : 'over 250 (not enforced)') : 'ok'}`,
  );
}
process.exit(failed ? 1 : 0);
