/**
 * @file api/mock/mockVisits.ts
 * @module web/api/mock
 *
 * DEV ONLY. A lean mock of the demo-track API (packages/shared/src/contracts/visits.ts) with
 * realistic Indian demo data, so the guard, host, admin and audit screens can be clicked through
 * before/without the real API. The demo itself uses the real API (DEMO_PLAN §4).
 *
 * State lives in localStorage (`eg.mock.visits`, demo data only) so two browser windows (a guard
 * and a host) share it, which is what makes the approval ring testable. Pending approvals do not
 * time out; approve them from the host window. Responses are plain objects shaped like the
 * contract. Reached only through `mockServer.ts` (DEV).
 */
/* eslint-disable @typescript-eslint/no-non-null-assertion -- dev-only mock with fixed demo data */
import {
  DEFAULT_ROLE_PERMISSIONS,
  DEFAULT_VISITOR_IDENTIFIER,
  maskMobile,
  maskVisitorIdentifier,
  normalizeVisitorIdentifier,
  PASS_MOBILE_DISPLAYS,
  passMobileText,
  VisitorIdentifierConfigSchema,
  type AuditIntegrity,
  type AuditLogItem,
  type ExpectedVisit,
  type FormDefinition,
  type RoleCode,
  type VisitDetail,
  type VisitorIdentifierConfig,
  type VisitorType,
  type VisitSummary,
} from '@entrygate/shared';
// mockConfig imports this file too; the cycle is safe because both only call each other inside
// request handlers, never while the modules load.
import { mockSettingValue } from './mockConfig';
import type { MockAccount } from './mockData';
import { matchWatchlist } from './mockWatchlistStore';

const KEY = 'eg.mock.visits';
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const iso = (d: Date) => d.toISOString();
const minutesAgo = (m: number) => iso(new Date(Date.now() - m * 60_000));

const CONSENT =
  'I agree that Demo Company may record my name, photo and visit details for security and safety, and keep them as per its privacy policy.';

export const GATES = [
  { id: uuid(401), name: 'Main Gate' },
  { id: uuid(402), name: 'Gate 2 (Goods)' },
];

export const EMPLOYEES = [
  {
    id: uuid(301),
    code: 'E001',
    name: 'Asha Rao',
    department: 'Human Resources',
    phone: '9811000001',
  },
  {
    id: uuid(302),
    code: 'E002',
    name: 'Vikram Singh',
    department: 'Engineering',
    phone: '9811000002',
  },
  { id: uuid(303), code: 'E003', name: 'Priya Nair', department: 'Finance', phone: '9811000003' },
  {
    id: uuid(304),
    code: 'E004',
    name: 'Rahul Mehta',
    department: 'Procurement',
    phone: '9811000004',
  },
  {
    id: uuid(305),
    code: 'E005',
    name: 'Neha Kapoor',
    department: 'Administration',
    phone: '9811000005',
  },
];

const def = (fields: FormDefinition['fields']): FormDefinition => ({
  fields,
  consentText: CONSENT,
});

/** Expected check-out of a visitor admitted now; null when the type has no maximum stay. */
export function expectedOut(
  type: Pick<VisitorType, 'maxStayEnabled' | 'maxDurationMinutes'>,
): string | null {
  return type.maxStayEnabled
    ? new Date(Date.now() + type.maxDurationMinutes * 60_000).toISOString()
    : null;
}

function seedTypes(): VisitorType[] {
  const mk = (
    n: number,
    code: string,
    name: string,
    color: string,
    requiresApproval: boolean,
    fields: FormDefinition['fields'],
    maxDurationMinutes = 240,
  ): VisitorType => ({
    id: uuid(500 + n),
    code,
    name,
    color,
    requiresApproval,
    photoRequired: true,
    maxDurationMinutes,
    maxStayEnabled: true,
    isActive: true,
    sortOrder: n * 10,
    form: { versionId: uuid(600 + n), version: 1, definition: def(fields) },
  });
  return [
    mk(1, 'GUEST', 'Guest', '#1677ff', false, [
      { key: 'company', label: 'Company / organisation', type: 'text', required: false },
    ]),
    mk(2, 'VENDOR', 'Vendor', '#fa8c16', true, [
      { key: 'company', label: 'Company name', type: 'text', required: true },
      {
        key: 'idNumber',
        label: 'ID card number',
        type: 'text',
        required: true,
        sensitive: 'id_number',
      },
      { key: 'vehicleNo', label: 'Vehicle number', type: 'text', required: false },
    ]),
    mk(
      3,
      'CONTRACTOR',
      'Contractor',
      '#722ed1',
      true,
      [
        { key: 'company', label: 'Contractor firm', type: 'text', required: true },
        {
          key: 'workType',
          label: 'Type of work',
          type: 'select',
          required: true,
          options: ['Electrical', 'Plumbing', 'Civil', 'IT cabling', 'Housekeeping'],
        },
        {
          key: 'toolsCarried',
          label: 'Carrying tools or equipment',
          type: 'boolean',
          required: false,
        },
      ],
      480,
    ),
    mk(
      4,
      'INTERVIEW',
      'Interview candidate',
      '#13c2c2',
      false,
      [
        { key: 'position', label: 'Position applied for', type: 'text', required: true },
        { key: 'email', label: 'Email', type: 'email', required: false },
      ],
      180,
    ),
  ];
}

/** One visit in the mock state (a flat record; `detail` and `summary` shape it like the contract). */
export interface MockVisit {
  id: string;
  status: VisitSummary['status'];
  badgeNo: string | null;
  qrToken: string | null;
  visitorId: string;
  fullName: string;
  mobile: string;
  /** Normalised visitor identifier (equals `mobile` for the MOBILE type). Older saved state lacks it. */
  identifier?: string;
  photoFileId: string | null;
  typeId: string;
  hostId: string;
  purpose: string;
  gateInId: string | null;
  gateOutId: string | null;
  createdAt: string;
  checkInAt: string | null;
  checkOutAt: string | null;
  expectedOutAt: string | null;
  approvalRequestedAt: string | null;
  customData: Record<string, unknown>;
  formVersionId: string;
  approvals: VisitDetail['approvals'];
  overrideReason: string | null;
  /** "Met host" (ADR-050): when the host confirmed the meeting. Older saved state lacks it. */
  hostMetAt?: string | null;
}

/** The whole mock state (persisted in localStorage). */
export interface MockState {
  types: VisitorType[];
  visits: MockVisit[];
  audit: AuditLogItem[];
  nextBadge: number;
  /** The visitor-identifier setting (ADR-024); absent in older saved state. */
  identifierCfg?: VisitorIdentifierConfig;
  /** The latest integrity checkpoint (`GET /audit/integrity`); absent = never verified. */
  integrity?: AuditIntegrity;
  /** Times (ms) of the accepted integrity verifications, for the 3-per-minute limit. */
  verifyHits?: number[];
}

function token(): string {
  return Array.from({ length: 32 }, () => Math.floor(Math.random() * 16).toString(16)).join('');
}

function seed(): MockState {
  const types = seedTypes();
  const v = (
    n: number,
    name: string,
    mobile: string,
    typeIdx: number,
    hostIdx: number,
    inMin: number,
    out: number | null,
    purpose: string,
  ): MockVisit => {
    const type = types[typeIdx] as VisitorType;
    const checkInAt = minutesAgo(inMin);
    return {
      id: uuid(700 + n),
      status: out === null ? 'CHECKED_IN' : 'CHECKED_OUT',
      badgeNo: `B-${String(100 + n)}`,
      qrToken: token(),
      visitorId: uuid(800 + n),
      fullName: name,
      mobile,
      photoFileId: null,
      typeId: type.id,
      hostId: (EMPLOYEES[hostIdx] as { id: string }).id,
      purpose,
      gateInId: GATES[0]?.id ?? null,
      gateOutId: out === null ? null : (GATES[0]?.id ?? null),
      createdAt: checkInAt,
      checkInAt,
      checkOutAt: out === null ? null : minutesAgo(out),
      expectedOutAt: iso(
        new Date(new Date(checkInAt).getTime() + type.maxDurationMinutes * 60_000),
      ),
      approvalRequestedAt: null,
      customData: {},
      formVersionId: type.form.versionId,
      approvals: [],
      overrideReason: null,
    };
  };
  const visits = [
    // Inside and already confirmed by his host ("Met host", ADR-050).
    {
      ...v(1, 'Sanjay Verma', '9820011122', 0, 1, 45, null, 'Project discussion'),
      hostMetAt: minutesAgo(15),
    },
    v(2, 'Kavita Joshi', '9930022233', 3, 0, 25, null, 'Interview, 2nd round'),
    // Overstaying: a Vendor allowed 240 minutes who came 5 hours ago.
    v(3, 'Arun Nair', '9890033344', 1, 3, 300, null, 'Stationery delivery'),
    v(4, 'Rahul Sharma', '9876543210', 1, 3, 200, 150, 'Invoice follow-up'),
    v(5, 'Deepa Iyer', '9845012345', 0, 2, 120, 60, 'Meeting'),
    v(6, 'Arjun Reddy', '9700123456', 2, 4, 90, 30, 'AC maintenance'),
  ];
  const now = Date.now();
  const audit: AuditLogItem[] = visits.flatMap((x, i) => [
    {
      id: `a${i}1`,
      seq: String(i * 2 + 1),
      at: x.checkInAt ?? x.createdAt,
      actorType: 'USER',
      actorName: 'Gopal Guard',
      actorRole: 'Guard',
      category: 'VISIT',
      action: 'VISIT.CHECKED_IN',
      entity: 'visit',
      entityId: x.id,
      entityLabel: `${x.fullName} (${x.badgeNo})`,
      outcome: 'SUCCESS',
      reason: null,
      ip: '10.0.0.21',
      gateName: 'Main Gate',
      changes: { status: { from: null, to: 'CHECKED_IN' } },
    },
  ]);
  void now;
  return { types, visits, audit, nextBadge: 107 };
}

/** Reads (or seeds) the mock state. */
export function load(): MockState {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) return JSON.parse(raw) as MockState;
  } catch {
    // fall through to seed
  }
  const s = seed();
  save(s);
  return s;
}

/** Saves the mock state. */
export function save(s: MockState): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(s));
  } catch {
    // storage full or blocked: the mock just forgets
  }
}

/**
 * Does the mock caller see full visitor mobiles? Mirrors the API (ADR-049): every default role
 * except GUARD holds `visitor.mobile_view`.
 */
export function seesFullMobile(req: MockRequest): boolean {
  return (DEFAULT_ROLE_PERMISSIONS[req.account.roleCode as RoleCode] ?? []).includes(
    'visitor.mobile_view',
  );
}

/**
 * One visit shaped like a `VisitSummary` (shared with mockLive.ts).
 *
 * @param req - The caller: the full mobile is added only for `visitor.mobile_view` holders.
 */
export function summary(s: MockState, x: MockVisit, req: MockRequest): VisitSummary {
  const type = s.types.find((t) => t.id === x.typeId) as VisitorType;
  const host = EMPLOYEES.find((e) => e.id === x.hostId) ?? {
    id: x.hostId,
    name: 'Unknown host',
    department: null,
  };
  const gate = (id: string | null) => {
    const g = GATES.find((y) => y.id === id);
    return g ? { id: g.id, name: g.name } : null;
  };
  return {
    id: x.id,
    status: x.status,
    badgeNo: x.badgeNo,
    qrToken: x.qrToken,
    visitor: {
      id: x.visitorId,
      fullName: x.fullName,
      mobileMasked: maskMobile(x.mobile) ?? '',
      ...(seesFullMobile(req) && x.mobile ? { mobile: x.mobile } : {}),
      photoFileId: x.photoFileId,
    },
    visitorType: { id: type.id, code: type.code, name: type.name, color: type.color },
    host: { id: host.id, name: host.name, department: host.department },
    purpose: x.purpose,
    gateIn: gate(x.gateInId),
    gateOut: gate(x.gateOutId),
    createdAt: x.createdAt,
    checkInAt: x.checkInAt,
    checkOutAt: x.checkOutAt,
    expectedOutAt: x.expectedOutAt,
    overstay:
      x.status === 'CHECKED_IN' &&
      !!x.expectedOutAt &&
      new Date(x.expectedOutAt).getTime() < Date.now(),
    approvalRequestedAt: x.approvalRequestedAt,
    // Like the API: only while `visit.hostConfirmsMeeting` is on (ADR-050).
    ...(mockSettingValue('visit.hostConfirmsMeeting') === false
      ? {}
      : { hostMetAt: x.hostMetAt ?? null }),
  };
}

/** One visit shaped like `GET /visits/:id` (`req`: see {@link summary}). */
export function detail(s: MockState, x: MockVisit, req: MockRequest): VisitDetail {
  const type = s.types.find((t) => t.id === x.typeId) as VisitorType;
  return {
    ...summary(s, x, req),
    customData: x.customData,
    formDefinition: type.form.definition,
    approvals: x.approvals,
    overrideReason: x.overrideReason,
    hostPhone: EMPLOYEES.find((e) => e.id === x.hostId)?.phone ?? null,
    ...(x.status === 'CHECKED_IN'
      ? {
          passMobile: passMobileText(
            x.mobile,
            PASS_MOBILE_DISPLAYS.find((d) => d === mockSettingValue('badge.mobileDisplay')) ??
              'MASKED',
          ),
        }
      : {}),
  };
}

/** Today's invites for a looked-up number; registered by mockInvites (it imports this file). */
let lookupInvites: (req: MockRequest, mobile: string) => ExpectedVisit[] = () => [];

/**
 * Lets mockInvites answer the `invites` part of the visitor lookup (ADR-056) without an import
 * cycle.
 *
 * @param fn - Matches a mobile to the expected items.
 */
export function setLookupInvites(fn: (req: MockRequest, mobile: string) => ExpectedVisit[]): void {
  lookupInvites = fn;
}

/** Everything a mock handler needs about the request. */
export interface MockRequest {
  method: string;
  path: string;
  query: URLSearchParams;
  headers: Headers;
  body: unknown;
  account: MockAccount;
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const err = (status: number, code: string, message: string) => json(status, { code, message });

/** Appends an audit record (the mock audit log is part of the state). */
export function addAudit(
  s: MockState,
  a: Pick<AuditLogItem, 'action' | 'entity' | 'entityId' | 'entityLabel' | 'changes'> &
    Partial<AuditLogItem>,
  req: MockRequest,
) {
  const seq = s.audit.length + 1;
  s.audit.push({
    id: `a-${seq}-${Date.now()}`,
    seq: String(seq),
    at: iso(new Date()),
    actorType: 'USER',
    actorName: req.account.name,
    actorRole: req.account.roleName,
    category: a.action.split('.')[0] ?? 'SYSTEM',
    outcome: 'SUCCESS',
    reason: null,
    ip: '127.0.0.1',
    gateName: null,
    ...a,
  });
}

function svgFace(): Response {
  const body =
    '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="320"><rect width="320" height="320" fill="#cbd5e1"/><circle cx="160" cy="125" r="60" fill="#64748b"/><path d="M40 320c0-80 55-120 120-120s120 40 120 120z" fill="#64748b"/></svg>';
  return new Response(body, { status: 200, headers: { 'Content-Type': 'image/svg+xml' } });
}

function dayKey(isoDate: string): string {
  return isoDate.slice(0, 10);
}

/**
 * Handles one demo-track request.
 *
 * @returns A Response, or `null` when the path is not part of the demo-track mock.
 */
export function handleVisitsApi(req: MockRequest): Response | null {
  const { method, path, query, body, account } = req;
  const s = load();
  const m = (re: RegExp) => re.exec(path);

  if (method === 'GET' && path === '/gates') return json(200, { items: GATES });

  if (method === 'GET' && path === '/visitor-types')
    return json(200, { items: s.types.filter((t) => t.isActive) });
  if (method === 'GET' && path === '/admin/visitor-types') return json(200, { items: s.types });
  if (method === 'POST' && path === '/admin/visitor-types') {
    const b = body as Omit<VisitorType, 'id' | 'form'>;
    const n = s.types.length + 1;
    const created: VisitorType = {
      ...b,
      id: uuid(500 + n),
      form: { versionId: uuid(600 + n), version: 1, definition: def([]) },
    };
    s.types.push(created);
    addAudit(
      s,
      {
        action: 'CONFIG.VISITOR_TYPE_CREATED',
        entity: 'visitor_type',
        entityId: created.id,
        entityLabel: created.name,
        changes: null,
      },
      req,
    );
    save(s);
    return json(201, created);
  }
  const vtForm = m(/^\/admin\/visitor-types\/([\w-]+)\/form$/);
  if (method === 'PUT' && vtForm) {
    const t = s.types.find((x) => x.id === vtForm[1]);
    if (!t) return err(404, 'NOT_FOUND', 'Not found');
    const definition = (body as { definition: FormDefinition }).definition;
    t.form = {
      versionId: uuid(900 + Math.floor(Math.random() * 90000)),
      version: t.form.version + 1,
      definition,
    };
    addAudit(
      s,
      {
        action: 'CONFIG.FORM_PUBLISHED',
        entity: 'visitor_type',
        entityId: t.id,
        entityLabel: t.name,
        changes: {
          version: { from: t.form.version - 1, to: t.form.version },
          fields: { from: null, to: definition.fields.length },
        },
      },
      req,
    );
    save(s);
    return json(200, t);
  }
  const vtId = m(/^\/admin\/visitor-types\/([\w-]+)$/);
  if (method === 'PUT' && vtId) {
    const i = s.types.findIndex((x) => x.id === vtId[1]);
    if (i < 0) return err(404, 'NOT_FOUND', 'Not found');
    s.types[i] = { ...(s.types[i] as VisitorType), ...(body as object) };
    addAudit(
      s,
      {
        action: 'CONFIG.VISITOR_TYPE_UPDATED',
        entity: 'visitor_type',
        entityId: vtId[1] ?? null,
        entityLabel: s.types[i]?.name ?? null,
        changes: body,
      },
      req,
    );
    save(s);
    return json(200, s.types[i]);
  }

  if (method === 'GET' && path === '/employees') {
    const q = (query.get('search') ?? '').toLowerCase();
    const items = EMPLOYEES.filter(
      (e) => !q || `${e.name} ${e.code} ${e.department}`.toLowerCase().includes(q),
    ).map((e) => ({ ...e }));
    return json(200, { items });
  }

  if (method === 'GET' && path === '/settings/visitor-identifier')
    return json(200, s.identifierCfg ?? DEFAULT_VISITOR_IDENTIFIER);
  if (method === 'PUT' && path === '/admin/settings/visitor-identifier') {
    const parsed = VisitorIdentifierConfigSchema.safeParse(body);
    if (!parsed.success) return err(400, 'VALIDATION_FAILED', 'Invalid setting');
    const before = s.identifierCfg ?? DEFAULT_VISITOR_IDENTIFIER;
    if (JSON.stringify(before) === JSON.stringify(parsed.data))
      return err(409, 'SETTING_UNCHANGED', 'Nothing changed');
    s.identifierCfg = parsed.data;
    addAudit(
      s,
      {
        action: 'SETTINGS.VISITOR_IDENTIFIER_CHANGED',
        entity: 'Setting',
        entityId: 'visitor-identifier',
        entityLabel: 'Visitor identifier',
        changes: { type: { from: before.type, to: parsed.data.type } },
      },
      req,
    );
    save(s);
    return json(200, parsed.data);
  }

  if (method === 'GET' && path === '/visitors/lookup') {
    const cfg = s.identifierCfg ?? DEFAULT_VISITOR_IDENTIFIER;
    const normalized = normalizeVisitorIdentifier(
      cfg,
      query.get('identifier') ?? query.get('mobile') ?? '',
    );
    if (!normalized.ok) return err(400, 'IDENTIFIER_INVALID', normalized.message);
    const key = normalized.value;
    // The watchlist is the one the supervisor edits (mockWatchlistStore.ts): same source of truth.
    const listed = cfg.type === 'MOBILE' ? matchWatchlist(key) : 'NONE';
    // A blocked visitor is never offered an invite (ADR-056).
    const invites = cfg.type === 'MOBILE' && listed !== 'BLOCK' ? lookupInvites(req, key) : [];
    if (listed !== 'NONE') return json(200, { visitor: null, watchlist: listed, invites });
    const past = s.visits
      .filter((x) => (x.identifier ?? x.mobile) === key)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    const last = past[0];
    if (!last) return json(200, { visitor: null, watchlist: 'NONE', invites });
    const type = s.types.find((t) => t.id === last.typeId);
    const host = EMPLOYEES.find((e) => e.id === last.hostId);
    const lastCustomData: Record<string, Record<string, unknown>> = type
      ? { [type.code]: last.customData }
      : {};
    const isRahul = last.mobile === '9876543210';
    if (isRahul && type) {
      lastCustomData[type.code] = { company: 'ABC Traders', idNumber: 'XXXXXXXX4321' };
    }
    // Masked by the "server" for callers without visitor.mobile_view, like the API (ADR-053).
    const full = seesFullMobile(req);
    return json(200, {
      visitor: {
        id: last.visitorId,
        mobileMasked: maskMobile(last.mobile) ?? '',
        ...(full ? { mobile: last.mobile } : {}),
        identifier: {
          type: cfg.type,
          display:
            cfg.type === 'MOBILE' && !full
              ? (maskMobile(key) ?? '')
              : maskVisitorIdentifier(cfg.type, key),
        },
        fullName: last.fullName,
        // Rahul has a stored photo in the demo data (the mock serves a placeholder image).
        photoFileId: last.photoFileId ?? (isRahul ? uuid(951) : null),
        visitCount: isRahul ? 7 : past.length,
        lastVisitAt: last.checkInAt,
        lastCustomData,
        lastVisitorTypeId: last.typeId,
        lastHost: host ? { id: host.id, name: host.name } : null,
      },
      watchlist: 'NONE',
      invites,
    });
  }

  if (method === 'POST' && path === '/files') return json(201, { id: uuid(950) });
  if (method === 'GET' && m(/^\/files\/[\w-]+$/)) return svgFace();

  if (method === 'POST' && path === '/visits') {
    const b = body as {
      visitorTypeId: string;
      /** Optional (ADR-053): left out when the guard kept the stored number. */
      mobile?: string;
      identifier?: string;
      fullName: string;
      photoFileId?: string;
      hostEmployeeId: string;
      purpose: string;
      customData: Record<string, unknown>;
      formVersionId: string;
    };
    const type = s.types.find((t) => t.id === b.visitorTypeId);
    if (!type) return err(400, 'VALIDATION_FAILED', 'Unknown visitor type');
    if (type.form.versionId !== b.formVersionId)
      return err(409, 'FORM_OUTDATED', 'The form changed');
    const cfg = s.identifierCfg ?? DEFAULT_VISITOR_IDENTIFIER;
    let mobile = b.mobile ?? '';
    let identifier = mobile;
    if (cfg.type !== 'MOBILE') {
      if (!b.identifier) return err(400, 'IDENTIFIER_REQUIRED', 'Identifier required');
      const n = normalizeVisitorIdentifier(cfg, b.identifier);
      if (!n.ok) return err(400, 'IDENTIFIER_INVALID', n.message);
      identifier = n.value;
      // No number sent: the known visitor's stored one, like the API (ADR-053).
      if (!mobile) mobile = s.visits.find((x) => x.identifier === identifier)?.mobile ?? '';
    }
    if (!mobile) return err(400, 'MOBILE_REQUIRED', "Enter the visitor's mobile number.");
    if (matchWatchlist(mobile) === 'BLOCK')
      return err(403, 'WATCHLIST_BLOCKED', 'This visitor cannot be admitted');
    const now = iso(new Date());
    const pending = type.requiresApproval;
    const x: MockVisit = {
      id: uuid(1000 + s.visits.length),
      status: pending ? 'PENDING_APPROVAL' : 'CHECKED_IN',
      badgeNo: pending ? null : `B-${s.nextBadge}`,
      qrToken: pending ? null : token(),
      visitorId: uuid(800 + s.visits.length),
      fullName: b.fullName,
      mobile,
      identifier,
      photoFileId: b.photoFileId ?? null,
      typeId: type.id,
      hostId: b.hostEmployeeId,
      purpose: b.purpose,
      gateInId: req.headers.get('x-gate-id') ?? GATES[0]?.id ?? null,
      gateOutId: null,
      createdAt: now,
      checkInAt: pending ? null : now,
      checkOutAt: null,
      expectedOutAt: pending ? null : expectedOut(type),
      approvalRequestedAt: pending ? now : null,
      customData: b.customData,
      formVersionId: b.formVersionId,
      approvals: pending
        ? [{ decision: 'PENDING', approverName: null, decidedAt: null, remarks: null }]
        : [],
      overrideReason: null,
    };
    if (!pending) s.nextBadge += 1;
    s.visits.unshift(x);
    addAudit(
      s,
      {
        action: pending ? 'VISIT.APPROVAL_REQUESTED' : 'VISIT.CHECKED_IN',
        entity: 'visit',
        entityId: x.id,
        entityLabel: `${x.fullName}`,
        gateName: 'Main Gate',
        changes: { status: { from: null, to: x.status } },
      },
      req,
    );
    save(s);
    return json(201, summary(s, x, req));
  }

  if (method === 'POST' && path === '/visits/checkout') {
    const b = body as { qrToken?: string; visitId?: string };
    const x = s.visits.find((y) => (b.qrToken ? y.qrToken === b.qrToken : y.id === b.visitId));
    if (!x) return err(404, 'VISIT_NOT_FOUND', 'Unknown badge');
    if (x.status !== 'CHECKED_IN') return err(409, 'INVALID_STATE', 'Not checked in');
    x.status = 'CHECKED_OUT';
    x.checkOutAt = iso(new Date());
    x.gateOutId = req.headers.get('x-gate-id') ?? GATES[0]?.id ?? null;
    addAudit(
      s,
      {
        action: 'VISIT.CHECKED_OUT',
        entity: 'visit',
        entityId: x.id,
        entityLabel: x.fullName,
        gateName: 'Main Gate',
        changes: { status: { from: 'CHECKED_IN', to: 'CHECKED_OUT' } },
      },
      req,
    );
    save(s);
    return json(200, summary(s, x, req));
  }

  // Pass PDF (ADR-064): allowed only with the setting on and the visitor inside.
  const badgePdf = m(/^\/visits\/([\w-]+)\/badge\/pdf$/);
  if (method === 'POST' && badgePdf) {
    const x = s.visits.find((y) => y.id === badgePdf[1]);
    if (!x) return err(404, 'VISIT_NOT_FOUND', 'Not found');
    if (mockSettingValue('badge.shareEnabled') !== true)
      return err(403, 'BADGE_SHARE_DISABLED', 'Switched off');
    if (x.status !== 'CHECKED_IN') return err(409, 'INVALID_STATE', 'Not inside');
    addAudit(
      s,
      {
        action: 'VISIT.BADGE_PDF_CREATED',
        entity: 'visit',
        entityId: x.id,
        entityLabel: x.badgeNo ? `Visit ${x.badgeNo}` : 'Visit',
        changes: null,
      },
      req,
    );
    save(s);
    return new Response(null, { status: 204 });
  }

  // "Met host" (ADR-050): only the visit's own host, only while inside, once (idempotent).
  const met = m(/^\/visits\/([\w-]+)\/met$/);
  if (method === 'POST' && met) {
    const x = s.visits.find((y) => y.id === met[1]);
    if (!x) return err(404, 'VISIT_NOT_FOUND', 'Not found');
    if (!account.employeeId || x.hostId !== account.employeeId)
      return err(403, 'NOT_YOUR_VISIT', 'Only the host can confirm the meeting');
    if (mockSettingValue('visit.hostConfirmsMeeting') === false)
      return err(403, 'HOST_MEET_DISABLED', 'Switched off');
    if (x.hostMetAt) return json(200, summary(s, x, req));
    if (x.status !== 'CHECKED_IN') return err(409, 'INVALID_STATE', 'Not inside');
    x.hostMetAt = iso(new Date());
    addAudit(
      s,
      {
        action: 'VISIT.HOST_MET',
        entity: 'visit',
        entityId: x.id,
        entityLabel: x.badgeNo ? `Visit ${x.badgeNo}` : 'Visit',
        changes: null,
      },
      req,
    );
    save(s);
    return json(200, summary(s, x, req));
  }

  const override = m(/^\/visits\/([\w-]+)\/override$/);
  if (method === 'POST' && override) {
    const x = s.visits.find((y) => y.id === override[1]);
    if (!x || x.status !== 'PENDING_APPROVAL') return err(409, 'INVALID_STATE', 'Not pending');
    const type = s.types.find((t) => t.id === x.typeId) as VisitorType;
    x.status = 'CHECKED_IN';
    x.checkInAt = iso(new Date());
    x.badgeNo = `B-${s.nextBadge++}`;
    x.qrToken = token();
    x.expectedOutAt = expectedOut(type);
    x.overrideReason = (body as { reason: string }).reason;
    addAudit(
      s,
      {
        action: 'VISIT.OVERRIDDEN',
        entity: 'visit',
        entityId: x.id,
        entityLabel: x.fullName,
        reason: x.overrideReason,
        changes: { status: { from: 'PENDING_APPROVAL', to: 'CHECKED_IN' } },
      },
      req,
    );
    save(s);
    return json(200, summary(s, x, req));
  }

  if (method === 'GET' && path === '/visits/inside')
    return json(200, {
      items: s.visits.filter((x) => x.status === 'CHECKED_IN').map((x) => summary(s, x, req)),
    });
  if (method === 'GET' && path === '/visits/mine') {
    const all = s.visits
      .filter((x) => x.hostId === account.employeeId)
      .filter((x) => {
        const q = (query.get('q') ?? '').toLowerCase();
        const day = new Date(x.createdAt).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
        return (
          (!q || `${x.fullName} ${x.mobile}`.toLowerCase().includes(q)) &&
          (!query.get('status') || x.status === query.get('status')) &&
          day >= (query.get('from') ?? '') &&
          day <= (query.get('to') ?? '9999')
        );
      })
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id));
    const limit = Number(query.get('limit') ?? 20);
    const cursor = query.get('cursor');
    const start = cursor ? all.findIndex((x) => x.id === cursor) + 1 : 0;
    const page = all.slice(start, start + limit);
    return json(200, {
      items: page.map((x) => summary(s, x, req)),
      nextCursor: start + limit < all.length ? (page.at(-1)?.id ?? null) : null,
    });
  }
  if (method === 'GET' && path === '/visits/pending')
    return json(200, {
      items: s.visits.filter((x) => x.status === 'PENDING_APPROVAL').map((x) => summary(s, x, req)),
    });
  if (method === 'GET' && path === '/visits') {
    const status = query.get('status');
    const q = (query.get('q') ?? '').toLowerCase();
    const items = s.visits
      .filter(
        (x) =>
          (!status || x.status === status) &&
          (!q || `${x.fullName} ${x.mobile} ${x.badgeNo ?? ''}`.toLowerCase().includes(q)),
      )
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, 200)
      .map((x) => summary(s, x, req));
    return json(200, { items });
  }
  const one = m(/^\/visits\/([\w-]+)$/);
  if (method === 'GET' && one) {
    const x = s.visits.find((y) => y.id === one[1]);
    return x ? json(200, detail(s, x, req)) : err(404, 'VISIT_NOT_FOUND', 'Not found');
  }

  if (method === 'GET' && path === '/approvals/mine') {
    const items = s.visits
      .filter((x) => x.status === 'PENDING_APPROVAL' && x.hostId === account.employeeId)
      .map((x) => summary(s, x, req));
    return json(200, { items });
  }
  const decision = m(/^\/approvals\/([\w-]+)\/decision$/);
  if (method === 'POST' && decision) {
    const x = s.visits.find((y) => y.id === decision[1]);
    if (!x || x.status !== 'PENDING_APPROVAL') return err(409, 'INVALID_STATE', 'Already decided');
    const b = body as { decision: 'APPROVE' | 'REJECT'; remarks?: string };
    const type = s.types.find((t) => t.id === x.typeId) as VisitorType;
    const now = iso(new Date());
    if (b.decision === 'APPROVE') {
      x.status = 'CHECKED_IN';
      x.checkInAt = now;
      x.badgeNo = `B-${s.nextBadge++}`;
      x.qrToken = token();
      x.expectedOutAt = expectedOut(type);
    } else x.status = 'REJECTED';
    x.approvals = [
      {
        decision: b.decision === 'APPROVE' ? 'APPROVED' : 'REJECTED',
        approverName: account.name,
        decidedAt: now,
        remarks: b.remarks ?? null,
      },
    ];
    addAudit(
      s,
      {
        action: b.decision === 'APPROVE' ? 'APPROVAL.APPROVED' : 'APPROVAL.REJECTED',
        entity: 'visit',
        entityId: x.id,
        entityLabel: x.fullName,
        changes: { status: { from: 'PENDING_APPROVAL', to: x.status } },
      },
      req,
    );
    save(s);
    return json(200, summary(s, x, req));
  }

  if (method === 'GET' && path === '/dashboard/today') {
    const today = dayKey(iso(new Date()));
    const todays = s.visits.filter((x) => dayKey(x.createdAt) === today);
    const last7Days = Array.from({ length: 7 }, (_, i) => {
      const d = new Date(Date.now() - (6 - i) * 86_400_000);
      const date = dayKey(iso(d));
      const base = [9, 14, 12, 17, 11, 6, 3][i] as number;
      return { date, visits: date === today ? todays.length + base : base };
    });
    return json(200, {
      checkedInToday: todays.filter((x) => x.checkInAt).length,
      checkedOutToday: todays.filter((x) => x.checkOutAt).length,
      insideNow: s.visits.filter((x) => x.status === 'CHECKED_IN').length,
      pendingApproval: s.visits.filter((x) => x.status === 'PENDING_APPROVAL').length,
      overstay: s.visits.filter((x) => summary(s, x, req).overstay).length,
      last7Days,
    });
  }

  if (method === 'GET' && path === '/reports/summary') {
    const from = query.get('from') ?? dayKey(minutesAgo(30 * 1440));
    const to = query.get('to') ?? dayKey(iso(new Date()));
    const days = Math.max(
      1,
      Math.min(
        60,
        Math.round((new Date(to).getTime() - new Date(from).getTime()) / 86_400_000) + 1,
      ),
    );
    const byDay = Array.from({ length: days }, (_, i) => {
      const d = new Date(new Date(from).getTime() + i * 86_400_000);
      return { date: dayKey(iso(d)), visits: [6, 11, 9, 14, 8, 3, 2][i % 7] as number };
    });
    const total = byDay.reduce((a, d) => a + d.visits, 0);
    return json(200, {
      from,
      to,
      totalVisits: total,
      uniqueVisitors: Math.round(total * 0.7),
      avgDurationMinutes: 74.5,
      byType: s.types.map((t, i) => ({
        code: t.code,
        name: t.name,
        color: t.color,
        visits: Math.round(total * [0.4, 0.3, 0.2, 0.1][i % 4]!),
      })),
      byDay,
      byHour: Array.from({ length: 24 }, (_, h) => ({
        hour: h,
        visits: h >= 9 && h <= 18 ? ([8, 14, 12, 9, 6, 10, 13, 11, 6, 3][h - 9] as number) : 0,
      })).filter((x) => x.hour >= 8 && x.hour <= 19),
      topHosts: EMPLOYEES.map((e, i) => ({
        name: e.name,
        visits: [34, 28, 21, 17, 9][i] as number,
      })),
    });
  }
  if (method === 'GET' && path === '/reports/export') {
    addAudit(
      s,
      {
        action: 'DATA_ACCESS.REPORT_EXPORTED',
        entity: 'report',
        entityId: null,
        entityLabel: 'Visitor register',
        changes: { rows: 60 },
      },
      req,
    );
    save(s);
    const csv =
      'Visitor,Type,Host,In,Out\n' +
      s.visits
        .map(
          (x) => `${x.fullName},${x.typeId},${x.hostId},${x.checkInAt ?? ''},${x.checkOutAt ?? ''}`,
        )
        .join('\n');
    return new Response(csv, {
      status: 200,
      headers: {
        'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      },
    });
  }

  if (method === 'GET' && path === '/audit/logs') {
    const category = query.get('category');
    const q = (query.get('q') ?? '').toLowerCase();
    const all = [...s.audit]
      .reverse()
      .filter(
        (a) =>
          (!category || a.category === category) &&
          (!q || `${a.actorName} ${a.action} ${a.entityLabel}`.toLowerCase().includes(q)),
      );
    const offset = Number(query.get('cursor') ?? 0);
    const items = all.slice(offset, offset + 50);
    return json(200, { items, nextCursor: offset + 50 < all.length ? String(offset + 50) : null });
  }
  const timeline = m(/^\/audit\/entity\/(\w+)\/([\w-]+)$/);
  if (method === 'GET' && timeline) {
    // The real API stores PascalCase entity names (`WatchlistEntry`); the mock's older records
    // use snake/lower case (`watchlist_entry`), so compare without case and underscores.
    const norm = (e: string | null) => (e ?? '').toLowerCase().replaceAll('_', '');
    return json(200, {
      items: s.audit.filter(
        (a) => norm(a.entity) === norm(timeline[1] ?? '') && a.entityId === timeline[2],
      ),
      nextCursor: null,
    });
  }
  if (method === 'GET' && path === '/audit/integrity') return json(200, s.integrity ?? null);
  if (method === 'POST' && path === '/audit/integrity/verify') {
    // Same rule as the real API (IntegrityVerifyThrottleGuard): 3 runs per minute, then 429 with
    // details.retryAfterSeconds.
    const now = Date.now();
    const recent = (s.verifyHits ?? []).filter((t) => t > now - 60_000);
    const oldest = recent[0];
    if (recent.length >= 3 && oldest !== undefined) {
      return json(429, {
        code: 'RATE_LIMITED',
        message: 'The integrity check was run several times just now.',
        details: { retryAfterSeconds: Math.max(1, Math.ceil((oldest + 60_000 - now) / 1000)) },
      });
    }
    s.verifyHits = [...recent, now];
    s.integrity = {
      id: uuid(990),
      status: 'OK',
      uptoSeq: String(s.audit.length),
      hash: token() + token(),
      brokenAtSeq: null,
      verifiedAt: iso(new Date()),
    };
    save(s);
    return json(200, s.integrity);
  }

  return null;
}
