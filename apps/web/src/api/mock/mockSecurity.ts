/**
 * @file api/mock/mockSecurity.ts
 * @module web/api/mock
 *
 * DEV ONLY. Mock of the security supervisor and auditor endpoints
 * (packages/shared/src/contracts/security.ts, ADR-026): the watchlist CRUD, `PATCH /visits/:id`
 * (edit a visit / extend a stay) and `GET /audit/export` (CSV; the Excel format returns the same
 * rows with an .xlsx name, which is enough to click through). Like the real API it checks the
 * caller's permission (403 FORBIDDEN), validates bodies with the shared Zod schemas and writes an
 * audit record per change. The watchlist state is shared with the gate check through
 * `mockWatchlistStore.ts`. Reached only through `mockServer.ts` (DEV).
 */
import {
  AuditExportQuerySchema,
  CreateWatchlistEntrySchema,
  DEFAULT_ROLE_PERMISSIONS,
  EditVisitSchema,
  SetWatchlistStatusSchema,
  UpdateWatchlistEntrySchema,
  type AuditLogItem,
  type Permission,
  type RoleCode,
  type WatchlistEntry,
} from '@entrygate/shared';
import { addAudit, detail, load, save, type MockRequest } from './mockVisits';
import { loadWatchlist, saveWatchlist } from './mockWatchlistStore';

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const err = (status: number, code: string, message: string) => json(status, { code, message });

/** 400 VALIDATION_FAILED with the Zod issues (same shape as the real API). */
const invalid = (issues: readonly { path: readonly PropertyKey[]; message: string }[]) =>
  json(400, {
    code: 'VALIDATION_FAILED',
    message: 'Validation failed',
    details: issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
  });

function can(req: MockRequest, permission: Permission): boolean {
  const granted = DEFAULT_ROLE_PERMISSIONS[req.account.roleCode as RoleCode] ?? [];
  return granted.includes(permission);
}

const forbidden = () => err(403, 'FORBIDDEN', 'You do not have permission');

/** Masks an ID number to its last 4 characters, like the real API. */
const maskId = (id: string) => `${'X'.repeat(Math.max(0, id.length - 4))}${id.slice(-4)}`;

/** Quotes one CSV cell (and neutralises spreadsheet formulas). */
const cell = (value: string | number | null | undefined): string => {
  const text = value === null || value === undefined ? '' : String(value);
  const safe = /^[=+\-@]/.test(text) ? `'${text}` : text;
  return `"${safe.replace(/"/g, '""')}"`;
};

function handleWatchlist(req: MockRequest): Response | null {
  const { method, path, query, body, account } = req;
  const idMatch = /^\/watchlist\/([\w-]+)(\/status)?$/.exec(path);
  if (path !== '/watchlist' && !idMatch) return null;
  if (!can(req, 'watchlist.manage')) return forbidden();
  const entries = loadWatchlist();

  if (method === 'GET' && path === '/watchlist') {
    const search = (query.get('search') ?? '').trim().toLowerCase();
    const action = query.get('action');
    const active = query.get('active');
    const items = entries
      .filter(
        (e) =>
          (!search || `${e.name} ${e.mobile ?? ''}`.toLowerCase().includes(search)) &&
          (!action || e.action === action) &&
          (active === null || active === '' || String(e.isActive) === active),
      )
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return json(200, { items });
  }

  const audit = (
    action: string,
    entry: WatchlistEntry,
    changes: Record<string, unknown>,
    reason: string | null,
  ) => {
    const s = load();
    // Names and numbers never go into the audit trail (CLAUDE.md rule 5): the label is the action.
    addAudit(
      s,
      {
        action,
        entity: 'watchlist_entry',
        entityId: entry.id,
        entityLabel: `Watchlist entry (${entry.action})`,
        reason,
        changes,
      },
      req,
    );
    save(s);
  };

  if (method === 'POST' && path === '/watchlist') {
    const raw = (body ?? {}) as { mobile?: unknown; idNumber?: unknown };
    if (!raw.mobile && !raw.idNumber)
      return err(400, 'WATCHLIST_IDENTIFIER_REQUIRED', 'Give a mobile number or an ID number');
    const parsed = CreateWatchlistEntrySchema.safeParse(body);
    if (!parsed.success) return invalid(parsed.error.issues);
    const b = parsed.data;
    const masked = b.idNumber ? maskId(b.idNumber) : null;
    const dup = entries.find(
      (e) =>
        e.isActive &&
        ((b.mobile && e.mobile === b.mobile) || (masked && e.idNumberMasked === masked)),
    );
    if (dup)
      return json(409, {
        code: 'WATCHLIST_DUPLICATE',
        message: 'An active entry with this mobile or ID exists',
        details: { entryId: dup.id },
      });
    const now = new Date().toISOString();
    const entry: WatchlistEntry = {
      id: `00000000-0000-4000-8000-${String(Date.now() % 1_000_000_000_000).padStart(12, '0')}`,
      name: b.name,
      mobile: b.mobile ?? null,
      idNumberMasked: masked,
      action: b.action,
      reason: b.reason,
      isActive: true,
      createdBy: { id: account.id, name: account.name },
      createdAt: now,
      updatedAt: now,
    };
    saveWatchlist([entry, ...entries]);
    audit('WATCHLIST.ENTRY_ADDED', entry, { action: { from: null, to: entry.action } }, b.reason);
    return json(201, entry);
  }

  const entry = entries.find((e) => e.id === idMatch?.[1]);
  if (!entry) return err(404, 'WATCHLIST_NOT_FOUND', 'Watchlist entry not found');

  if (method === 'PUT' && !idMatch?.[2]) {
    const parsed = UpdateWatchlistEntrySchema.safeParse(body);
    if (!parsed.success) return invalid(parsed.error.issues);
    const before = entry.action;
    Object.assign(entry, parsed.data, { updatedAt: new Date().toISOString() });
    saveWatchlist(entries);
    audit(
      'WATCHLIST.ENTRY_UPDATED',
      entry,
      { fields: ['name', 'action', 'reason'], action: { from: before, to: entry.action } },
      null,
    );
    return json(200, entry);
  }

  if (method === 'POST' && idMatch?.[2]) {
    const parsed = SetWatchlistStatusSchema.safeParse(body);
    if (!parsed.success) return invalid(parsed.error.issues);
    const clash = parsed.data.isActive
      ? entries.find(
          (e) =>
            e.isActive &&
            e.id !== entry.id &&
            ((entry.mobile && e.mobile === entry.mobile) ||
              (entry.idNumberMasked && e.idNumberMasked === entry.idNumberMasked)),
        )
      : undefined;
    if (clash)
      return json(409, {
        code: 'WATCHLIST_DUPLICATE',
        message: 'Another active entry matches',
        details: { entryId: clash.id },
      });
    entry.isActive = parsed.data.isActive;
    entry.updatedAt = new Date().toISOString();
    saveWatchlist(entries);
    audit(
      parsed.data.isActive ? 'WATCHLIST.ENTRY_ACTIVATED' : 'WATCHLIST.ENTRY_DEACTIVATED',
      entry,
      { isActive: { from: !parsed.data.isActive, to: parsed.data.isActive } },
      parsed.data.reason,
    );
    return json(200, entry);
  }
  return null;
}

function handleEditVisit(req: MockRequest): Response | null {
  const match = /^\/visits\/([\w-]+)$/.exec(req.path);
  if (req.method !== 'PATCH' || !match) return null;
  if (!can(req, 'visit.edit')) return forbidden();
  const parsed = EditVisitSchema.safeParse(req.body);
  if (!parsed.success) return invalid(parsed.error.issues);
  const s = load();
  const x = s.visits.find((v) => v.id === match[1]);
  if (!x) return err(404, 'VISIT_NOT_FOUND', 'Not found');
  if (x.status !== 'CHECKED_IN' && x.status !== 'PENDING_APPROVAL')
    return err(409, 'INVALID_STATE', 'This visit can no longer be edited');
  const { purpose, customData, expectedOutAt, reason } = parsed.data;
  const fields: string[] = [];
  let expectedChange: { from: string | null; to: string } | undefined;
  if (expectedOutAt !== undefined) {
    if (x.status !== 'CHECKED_IN')
      return err(409, 'INVALID_STATE', 'Only a visitor who is inside can have the stay extended');
    if (!x.checkInAt || new Date(expectedOutAt).getTime() <= new Date(x.checkInAt).getTime())
      return err(400, 'INVALID_EXPECTED_OUT', 'The expected time out must be after check-in');
    expectedChange = { from: x.expectedOutAt, to: new Date(expectedOutAt).toISOString() };
    x.expectedOutAt = expectedChange.to;
    fields.push('expectedOutAt');
  }
  if (purpose !== undefined) {
    x.purpose = purpose;
    fields.push('purpose');
  }
  if (customData !== undefined) {
    x.customData = { ...x.customData, ...customData };
    fields.push('customData');
  }
  addAudit(
    s,
    {
      action: 'VISIT.EDITED',
      entity: 'visit',
      entityId: x.id,
      entityLabel: x.fullName,
      reason,
      changes: { fields, ...(expectedChange ? { expectedOutAt: expectedChange } : {}) },
    },
    req,
  );
  save(s);
  return json(200, detail(s, x, req));
}

function handleAuditExport(req: MockRequest): Response | null {
  if (req.method !== 'GET' || req.path !== '/audit/export') return null;
  if (!can(req, 'audit.export')) return forbidden();
  const parsed = AuditExportQuerySchema.safeParse(Object.fromEntries(req.query));
  if (!parsed.success) return invalid(parsed.error.issues);
  const { from, to, category, q, format } = parsed.data;
  const days = (Date.parse(to) - Date.parse(from)) / 86_400_000 + 1;
  if (days < 1 || days > 366) return err(400, 'INVALID_RANGE', 'The range must be 1 to 366 days');
  const s = load();
  const text = (q ?? '').toLowerCase();
  const rows: AuditLogItem[] = s.audit.filter(
    (a) =>
      a.at.slice(0, 10) >= from &&
      a.at.slice(0, 10) <= to &&
      (!category || a.category === category) &&
      (!text || `${a.actorName} ${a.action} ${a.entityLabel}`.toLowerCase().includes(text)),
  );
  const head = [
    'seq',
    'time',
    'actor',
    'role',
    'ip',
    'category',
    'action',
    'entity',
    'label',
    'reason',
    'changes',
  ];
  const csv =
    head.join(',') +
    '\n' +
    rows
      .map((a) =>
        [
          a.seq,
          a.at,
          a.actorName,
          a.actorRole,
          a.ip,
          a.category,
          a.action,
          a.entity,
          a.entityLabel,
          a.reason,
          JSON.stringify(a.changes),
        ]
          .map(cell)
          .join(','),
      )
      .join('\n');
  addAudit(
    s,
    {
      action: 'DATA_ACCESS.AUDIT_EXPORTED',
      entity: 'audit',
      entityId: null,
      entityLabel: 'Audit export',
      changes: { rows: rows.length, format },
    },
    req,
  );
  save(s);
  const type =
    format === 'xlsx'
      ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
      : 'text/csv; charset=utf-8';
  return new Response(csv, {
    status: 200,
    headers: {
      'Content-Type': type,
      'Content-Disposition': `attachment; filename="audit-${from}-to-${to}.${format}"`,
    },
  });
}

/**
 * Handles one security / auditor request.
 *
 * @returns A Response, or `null` when the path is not one of these endpoints.
 */
export function handleSecurityApi(req: MockRequest): Response | null {
  return handleWatchlist(req) ?? handleEditVisit(req) ?? handleAuditExport(req);
}
