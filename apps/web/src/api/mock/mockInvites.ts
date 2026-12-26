/**
 * @file api/mock/mockInvites.ts
 * @module web/api/mock
 *
 * DEV ONLY. A mock of the pre-registration / invites API (Phase 2 Step 8, ADR-038;
 * packages/shared/src/contracts/invites.ts) so the host, admin and guard screens work in
 * `vite --mode mock`: create / list / change / cancel invites, the guard's `GET /visits/expected`
 * with the arrival window (`arrivalWindow` of the shared package, default grace 120 / 240 min) and
 * the invited arrival `POST /visits` with `inviteVisitId` (409 INVITE_MISMATCH / INVITE_NOT_ARRIVABLE
 * / INVITE_NOT_ACTIVE, auto-approval on). The arrival delegates to the normal visit mock and then
 * gives the new visit the invited person's id (like the real API, where the INVITED row becomes
 * the visit). Responses are checked with the real schemas where cheap. State lives in localStorage
 * per local day (demo data: two invites today, one tomorrow), nothing else touches personal data.
 * Like the API (ADR-053), mobiles are masked for callers without `visitor.mobile_view` (the guard)
 * and an arrival without `mobile` uses the invited person's stored number.
 */
import {
  arrivalWindow,
  CancelInviteSchema,
  canArriveIn,
  CreateInviteSchema,
  DEFAULT_ROLE_PERMISSIONS,
  deriveInviteStatus,
  INVITE_PAST_SKEW_MINUTES,
  inviteVisitorState,
  maskMobile,
  UpdateInviteSchema,
  type ExpectedVisit,
  type Invite,
  type InviteStatus,
  type InviteVisitor,
  type Permission,
  type RoleCode,
} from '@entrygate/shared';
import { localDate } from '@/features/invites/inviteFormat';
import { MOCK_SITES } from './mockData';
import {
  EMPLOYEES,
  expectedOut,
  GATES,
  handleVisitsApi,
  load,
  setLookupInvites,
  save,
  seesFullMobile,
  summary,
  type MockRequest,
} from './mockVisits';

const EARLY_MIN = 120;
const LATE_MIN = 240;
const MAX_DAYS_AHEAD = 30;
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const err = (status: number, code: string, message: string, details?: unknown) =>
  json(status, { code, message, ...(details === undefined ? {} : { details }) });

/** One invited person in the mock store. */
interface MockPerson {
  visitId: string;
  name: string;
  mobile: string;
  company: string | null;
  email: string | null;
  /** INVITED until arrival; CANCELLED when removed. After arrival the visit state tells the rest. */
  status: 'INVITED' | 'CANCELLED';
}

/** One invite in the mock store. */
interface MockInvite {
  id: string;
  siteId: string;
  gateId: string | null;
  typeId: string;
  hostId: string;
  createdById: string;
  createdByName: string;
  expectedFrom: string;
  expectedTo: string;
  purpose: string;
  purposeItemId: string | null;
  note: string | null;
  cancelled: boolean;
  cancelReason: string | null;
  cancelledAt: string | null;
  createdAt: string;
  updatedAt: string;
  people: MockPerson[];
}

const storeKey = () => `eg.mock.invites.${localDate()}`;

function seed(): MockInvite[] {
  const now = Date.now();
  const at = (minutes: number) => new Date(now + minutes * 60_000).toISOString();
  const tomorrow = new Date();
  tomorrow.setDate(tomorrow.getDate() + 1);
  tomorrow.setHours(10, 0, 0, 0);
  const tomorrowEnd = new Date(tomorrow.getTime() + 2 * 3_600_000);
  const types = load().types;
  const base = (
    n: number,
    hostIdx: number,
    from: string,
    to: string,
    purpose: string,
    note: string | null,
    people: [string, string, string | null][],
  ): MockInvite => ({
    id: uuid(6000 + n),
    siteId: MOCK_SITES[0].id,
    gateId: null,
    typeId: (types[0] as { id: string }).id,
    hostId: (EMPLOYEES[hostIdx] as { id: string }).id,
    createdById: uuid(201 + hostIdx),
    createdByName: (EMPLOYEES[hostIdx] as { name: string }).name,
    expectedFrom: from,
    expectedTo: to,
    purpose,
    purposeItemId: null,
    note,
    cancelled: false,
    cancelReason: null,
    cancelledAt: null,
    createdAt: at(-600),
    updatedAt: at(-600),
    people: people.map(([name, mobile, company], i) => ({
      visitId: uuid(6500 + n * 10 + i),
      name,
      mobile,
      company,
      email: null,
      status: 'INVITED',
    })),
  });
  return [
    base(1, 0, at(-30), at(90), 'Interview, 1st round', 'Meeting room 3. Bring the laptop pass.', [
      ['Meera Pillai', '9811122233', null],
      ['Karan Malhotra', '9822233344', 'Northwind Systems'],
    ]),
    base(2, 1, at(180), at(300), 'Project demo', null, [
      ['Ishaan Verma', '9833344455', 'Acme Labs'],
    ]),
    base(
      3,
      2,
      tomorrow.toISOString(),
      tomorrowEnd.toISOString(),
      'Audit meeting',
      'Ask for Priya at reception.',
      [
        ['Naveen Rao', '9844455566', 'Sharma & Co'],
        ['Sunita Desai', '9855566677', 'Sharma & Co'],
        ['Tarun Bose', '9866677788', null],
      ],
    ),
  ];
}

function loadInvites(): MockInvite[] {
  try {
    const raw = localStorage.getItem(storeKey());
    if (raw) return JSON.parse(raw) as MockInvite[];
  } catch {
    // fall through to seed
  }
  const s = seed();
  saveInvites(s);
  return s;
}

function saveInvites(s: MockInvite[]): void {
  try {
    localStorage.setItem(storeKey(), JSON.stringify(s));
  } catch {
    // storage full or blocked: the mock just forgets
  }
}

const held = (req: MockRequest): readonly Permission[] =>
  DEFAULT_ROLE_PERMISSIONS[req.account.roleCode as RoleCode] ?? [];
const employeeOf = (req: MockRequest): string | undefined => req.account.employeeId;

/**
 * The person as the contract shows it, merged with the visit that arrival created.
 *
 * @param fullMobile - The caller holds `visitor.mobile_view`: add the full number (ADR-053).
 */
function personView(p: MockPerson, fullMobile = false): InviteVisitor {
  const visit = load().visits.find((v) => v.id === p.visitId);
  const visitStatus = visit ? visit.status : p.status;
  return {
    visitId: p.visitId,
    name: p.name,
    mobileMasked: maskMobile(p.mobile) ?? '',
    ...(fullMobile ? { mobile: p.mobile } : {}),
    company: p.company,
    email: p.email,
    state: inviteVisitorState(visitStatus),
    visitStatus,
    badgeNo: visit?.badgeNo ?? null,
    checkInAt: visit?.checkInAt ?? null,
    checkOutAt: visit?.checkOutAt ?? null,
  };
}

/** A person still INVITED whose window + late grace has passed is a no-show (the job, in the real API). */
function withNoShow(inv: MockInvite, p: InviteVisitor): InviteVisitor {
  if (p.state !== 'INVITED') return p;
  const closes = Date.parse(inv.expectedTo) + LATE_MIN * 60_000;
  return Date.now() > closes ? { ...p, state: 'NO_SHOW', visitStatus: 'NO_SHOW' } : p;
}

function inviteView(inv: MockInvite, req: MockRequest): Invite {
  const state = load();
  const type = state.types.find((t) => t.id === inv.typeId);
  const host = EMPLOYEES.find((e) => e.id === inv.hostId);
  const gate = GATES.find((g) => g.id === inv.gateId);
  const site = MOCK_SITES.find((s) => s.id === inv.siteId) ?? MOCK_SITES[0];
  const full = seesFullMobile(req);
  const visitors = inv.people.map((p) => withNoShow(inv, personView(p, full)));
  const status: InviteStatus = deriveInviteStatus(
    inv.cancelled ? 'CANCELLED' : 'ACTIVE',
    visitors.map((v) => v.state),
  );
  const count = (s: InviteVisitor['state']) => visitors.filter((v) => v.state === s).length;
  const mine =
    held(req).includes('invite.manage') ||
    inv.hostId === employeeOf(req) ||
    inv.createdById === req.account.id;
  return {
    id: inv.id,
    status,
    site: { id: site.id, name: site.name, timezone: 'Asia/Kolkata' },
    gate: gate ? { id: gate.id, name: gate.name } : null,
    visitorType: {
      id: inv.typeId,
      code: type?.code ?? '',
      name: type?.name ?? '',
      color: type?.color ?? '#1677ff',
    },
    host: {
      id: inv.hostId,
      name: host?.name ?? 'Unknown host',
      department: host?.department ?? null,
    },
    createdBy: { id: inv.createdById, name: inv.createdByName },
    expectedFrom: inv.expectedFrom,
    expectedTo: inv.expectedTo,
    purpose: inv.purpose,
    purposeItemId: inv.purposeItemId,
    note: inv.note,
    cancelReason: inv.cancelReason,
    cancelledAt: inv.cancelledAt,
    counts: {
      total: visitors.length,
      invited: count('INVITED'),
      arrived: count('ARRIVED'),
      cancelled: count('CANCELLED'),
      noShow: count('NO_SHOW'),
    },
    visitors,
    canEdit: mine && status === 'ACTIVE',
    createdAt: inv.createdAt,
    updatedAt: inv.updatedAt,
  };
}

/** Local-day bounds of a `YYYY-MM-DD` date (device zone = site zone in the demo). */
function dayBounds(date: string): [number, number] {
  const [y = 1970, m = 1, d = 1] = date.split('-').map(Number);
  return [new Date(y, m - 1, d).getTime(), new Date(y, m - 1, d + 1).getTime()];
}

const overlaps = (inv: MockInvite, from: number, to: number): boolean =>
  Date.parse(inv.expectedFrom) < to && Date.parse(inv.expectedTo) >= from;

const invalid = (issues: { path: PropertyKey[]; message: string }[]) =>
  err(
    400,
    'VALIDATION_FAILED',
    'Validation failed',
    issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
  );

/**
 * The guard's expected items at a site on a day (shared by `GET /visits/expected` and the
 * check-in number lookup, ADR-056).
 *
 * @param req    - The mock request (masking by permission).
 * @param siteId - Site.
 * @param date   - Local day.
 * @param accept - Keeps a person: their state, stored mobile and search text.
 * @returns Items by window start, then name.
 */
function expectedItems(
  req: MockRequest,
  siteId: string,
  date: string,
  accept: (state: InviteVisitor['state'], storedMobile: string, text: string) => boolean,
): ExpectedVisit[] {
  const [from, to] = dayBounds(date);
  const items: ExpectedVisit[] = [];
  for (const inv of loadInvites()) {
    if (inv.siteId !== siteId || inv.cancelled || !overlaps(inv, from, to)) continue;
    const view = inviteView(inv, req);
    const state = load();
    const type = state.types.find((t) => t.id === inv.typeId);
    const host = EMPLOYEES.find((e) => e.id === inv.hostId);
    const gate = GATES.find((g) => g.id === inv.gateId);
    const win = arrivalWindow(
      {
        expectedFrom: new Date(inv.expectedFrom),
        expectedTo: new Date(inv.expectedTo),
        earlyMinutes: EARLY_MIN,
        lateMinutes: LATE_MIN,
      },
      new Date(),
    );
    for (const v of view.visitors) {
      if (v.state !== 'INVITED' && v.state !== 'ARRIVED' && v.state !== 'NO_SHOW') continue;
      if (v.state === 'NO_SHOW') continue;
      // Search the stored number (the guard may type it), not the masked view.
      const stored = inv.people.find((p) => p.visitId === v.visitId)?.mobile ?? '';
      const text = `${v.name} ${stored} ${v.company ?? ''} ${host?.name ?? ''}`.toLowerCase();
      if (!accept(v.state, stored, text)) continue;
      items.push({
        visitId: v.visitId,
        inviteId: inv.id,
        name: v.name,
        mobileMasked: v.mobileMasked,
        ...(v.mobile ? { mobile: v.mobile } : {}),
        company: v.company,
        email: v.email,
        state: v.state,
        visitStatus: v.visitStatus,
        visitorType: view.visitorType,
        host: view.host,
        purpose: inv.purpose,
        purposeItemId: inv.purposeItemId,
        note: inv.note,
        site: { id: view.site.id, name: view.site.name },
        gate: gate ? { id: gate.id, name: gate.name } : null,
        expectedFrom: inv.expectedFrom,
        expectedTo: inv.expectedTo,
        arrival: win.state,
        arrivalOpensAt: win.opensAt.toISOString(),
        arrivalClosesAt: win.closesAt.toISOString(),
        canArrive: v.state === 'INVITED' && view.status === 'ACTIVE' && canArriveIn(win.state),
        autoApprove: true,
        badgeNo: v.badgeNo,
        checkInAt: v.checkInAt,
      });
      void type;
    }
  }
  items.sort(
    (a, b) => a.expectedFrom.localeCompare(b.expectedFrom) || a.name.localeCompare(b.name),
  );
  return items;
}

/**
 * Handles the invite routes and the invited arrival. Returns `null` for anything else.
 *
 * @param req - The mock request (account from the bearer token).
 * @returns A Response or null.
 */
export function handleInvitesApi(req: MockRequest): Response | null {
  const { method, path, query, body } = req;
  const perms = held(req);
  const canCreate = perms.includes('invite.create') || perms.includes('invite.manage');
  const manage = perms.includes('invite.manage');
  const forbidden = () => err(403, 'FORBIDDEN', 'You do not have permission');

  /* ---------------------------------------------------------------------- guard: arrival -- */
  if (method === 'POST' && path === '/visits') {
    const inviteVisitId = (body as { inviteVisitId?: string } | undefined)?.inviteVisitId;
    if (!inviteVisitId) return null;
    const all = loadInvites();
    const inv = all.find((i) => i.people.some((p) => p.visitId === inviteVisitId));
    const person = inv?.people.find((p) => p.visitId === inviteVisitId);
    if (!inv || !person) return err(404, 'INVITE_VISITOR_NOT_FOUND', 'Not on an invite');
    const view = inviteView(inv, req);
    const state = view.visitors.find((v) => v.visitId === inviteVisitId)?.state;
    if (view.status !== 'ACTIVE' || state !== 'INVITED')
      return err(409, 'INVITE_NOT_ACTIVE', 'The invite is no longer active');
    const b = body as { visitorTypeId: string; hostEmployeeId: string };
    if (b.hostEmployeeId !== inv.hostId)
      return err(409, 'INVITE_MISMATCH', 'Different host', { field: 'hostEmployeeId' });
    if (b.visitorTypeId !== inv.typeId)
      return err(409, 'INVITE_MISMATCH', 'Different visitor type', { field: 'visitorTypeId' });
    const win = arrivalWindow(
      {
        expectedFrom: new Date(inv.expectedFrom),
        expectedTo: new Date(inv.expectedTo),
        earlyMinutes: EARLY_MIN,
        lateMinutes: LATE_MIN,
      },
      new Date(),
    );
    if (!canArriveIn(win.state))
      return err(409, 'INVITE_NOT_ARRIVABLE', 'Outside the arrival window', {
        state: win.state,
        opensAt: win.opensAt.toISOString(),
        closesAt: win.closesAt.toISOString(),
      });
    // The guard only saw the number masked and sends none: use the invited person's (ADR-053).
    const sent = body as { mobile?: string };
    const created = handleVisitsApi(
      sent.mobile ? req : { ...req, body: { ...sent, mobile: person.mobile } },
    );
    if (!created || created.status !== 201) return created;
    // The new visit is the first in the list. Like the real API, the invited row becomes the visit,
    // so it keeps the person's id; invited people skip the host's approval (invite.autoApprove).
    const fresh = load();
    const visit = fresh.visits[0];
    if (!visit) return created;
    visit.id = inviteVisitId;
    if (visit.status === 'PENDING_APPROVAL') {
      const now = new Date().toISOString();
      visit.status = 'CHECKED_IN';
      visit.badgeNo = `B-${fresh.nextBadge}`;
      visit.qrToken = Array.from({ length: 32 }, () =>
        Math.floor(Math.random() * 16).toString(16),
      ).join('');
      visit.checkInAt = now;
      visit.approvalRequestedAt = null;
      visit.approvals = [];
      visit.expectedOutAt = expectedOut(
        fresh.types.find((t) => t.id === visit.typeId) ?? {
          maxStayEnabled: true,
          maxDurationMinutes: 240,
        },
      );
      fresh.nextBadge += 1;
    }
    save(fresh);
    return json(201, summary(fresh, visit, req));
  }

  /* ------------------------------------------------------------------ guard: expected list -- */
  if (method === 'GET' && path === '/visits/expected') {
    if (!perms.includes('visit.checkin')) return forbidden();
    const date = query.get('date') ?? localDate();
    const siteId = query.get('siteId') ?? MOCK_SITES[0].id;
    const q = (query.get('q') ?? '').toLowerCase();
    const items = expectedItems(
      req,
      siteId,
      date,
      (_state, _mobile, text) => !q || text.includes(q),
    );
    return json(200, { siteId, date, items });
  }

  /* ------------------------------------------------------------------------- invite CRUD -- */
  if (method === 'POST' && path === '/invites') {
    if (!canCreate) return forbidden();
    const parsed = CreateInviteSchema.safeParse(body);
    if (!parsed.success) return invalid(parsed.error.issues);
    const b = parsed.data;
    const own = employeeOf(req);
    if (b.hostEmployeeId && b.hostEmployeeId !== own && !manage) return forbidden();
    const hostId = b.hostEmployeeId ?? own;
    if (!hostId) return err(400, 'INVITE_HOST_REQUIRED', 'Choose the host');
    if (!EMPLOYEES.some((e) => e.id === hostId))
      return err(404, 'INVITE_HOST_NOT_FOUND', 'Host not found');
    if (!MOCK_SITES.some((s) => s.id === b.siteId))
      return err(404, 'INVITE_SITE_NOT_FOUND', 'Site not found');
    if (b.gateId && !GATES.some((g) => g.id === b.gateId))
      return err(404, 'INVITE_GATE_NOT_FOUND', 'Gate not found');
    if (!load().types.some((t) => t.id === b.visitorTypeId))
      return err(404, 'INVITE_VISITOR_TYPE_NOT_FOUND', 'Type not found');
    const from = Date.parse(b.expectedFrom);
    if (from < Date.now() - INVITE_PAST_SKEW_MINUTES * 60_000)
      return err(400, 'INVITE_WINDOW_INVALID', 'The start is in the past');
    if (from > Date.now() + MAX_DAYS_AHEAD * 86_400_000)
      return err(400, 'INVITE_TOO_FAR_AHEAD', 'Too far ahead', { maxDaysAhead: MAX_DAYS_AHEAD });
    const all = loadInvites();
    const now = new Date().toISOString();
    const inv: MockInvite = {
      id: crypto.randomUUID(),
      siteId: b.siteId,
      gateId: b.gateId ?? null,
      typeId: b.visitorTypeId,
      hostId,
      createdById: req.account.id,
      createdByName: req.account.name,
      expectedFrom: b.expectedFrom,
      expectedTo: b.expectedTo,
      purpose: b.purpose,
      purposeItemId: b.purposeItemId ?? null,
      note: b.note ?? null,
      cancelled: false,
      cancelReason: null,
      cancelledAt: null,
      createdAt: now,
      updatedAt: now,
      people: b.visitors.map((v) => ({
        visitId: crypto.randomUUID(),
        name: v.name,
        mobile: v.mobile,
        company: v.company ?? null,
        email: v.email ?? null,
        status: 'INVITED',
      })),
    };
    all.push(inv);
    saveInvites(all);
    return json(201, inviteView(inv, req));
  }

  if (method === 'GET' && path === '/invites/mine/day-pdf') {
    // A stand-in file: the real PDF layout is built (and tested) by the API (ADR-055).
    if (!canCreate) return forbidden();
    const date = query.get('date') ?? localDate();
    const [from, to] = dayBounds(date);
    const people = loadInvites()
      .filter((inv) => overlaps(inv, from, to) && !inv.cancelled)
      .filter((inv) => inv.hostId === employeeOf(req) || inv.createdById === req.account.id)
      .flatMap((inv) => inv.people.filter((p) => p.status !== 'CANCELLED'));
    if (people.length === 0) return err(404, 'INVITE_DAY_EMPTY', 'No visitors on this day.');
    const pdf = `%PDF-1.4\n% Mock: invites of ${date}\n%%EOF\n`;
    return new Response(pdf, {
      status: 200,
      headers: {
        'Content-Type': 'application/pdf',
        'Content-Disposition': `attachment; filename="invites_${date}.pdf"`,
      },
    });
  }

  if (method === 'GET' && (path === '/invites/mine' || path === '/invites')) {
    const mineOnly = path === '/invites/mine';
    if (mineOnly ? !canCreate : !manage) return forbidden();
    const from = dayBounds(query.get('from') ?? localDate())[0];
    const toDate = query.get('to');
    const to = toDate ? dayBounds(toDate)[1] : from + 31 * 86_400_000;
    const status = query.get('status');
    const siteId = query.get('siteId');
    const q = (query.get('q') ?? '').toLowerCase();
    const items = loadInvites()
      .filter((inv) => overlaps(inv, from, to))
      .filter(
        (inv) => !mineOnly || inv.hostId === employeeOf(req) || inv.createdById === req.account.id,
      )
      .filter((inv) => !siteId || inv.siteId === siteId)
      .map((inv) => inviteView(inv, req))
      .filter((v) => !status || v.status === status)
      .filter(
        (v) =>
          !q ||
          `${v.host.name} ${v.purpose} ${v.visitors.map((p) => `${p.name} ${p.mobile ?? p.mobileMasked} ${p.company ?? ''}`).join(' ')}`
            .toLowerCase()
            .includes(q),
      )
      .sort((a, b) => a.expectedFrom.localeCompare(b.expectedFrom));
    return json(200, { items });
  }

  const one = /^\/invites\/([\w-]+)(?:\/(cancel)|\/visitors\/([\w-]+)\/cancel)?$/.exec(path);
  if (one) {
    if (!canCreate) return forbidden();
    const all = loadInvites();
    const inv = all.find((i) => i.id === one[1]);
    const visible =
      inv && (manage || inv.hostId === employeeOf(req) || inv.createdById === req.account.id);
    if (!inv || !visible) return err(404, 'INVITE_NOT_FOUND', 'Invite not found');
    if (method === 'GET' && !one[2] && !one[3]) return json(200, inviteView(inv, req));
    if (method === 'PUT' && !one[2] && !one[3]) {
      const parsed = UpdateInviteSchema.safeParse(body);
      if (!parsed.success) return invalid(parsed.error.issues);
      if (inviteView(inv, req).status !== 'ACTIVE')
        return err(409, 'INVITE_NOT_ACTIVE', 'The invite is not active');
      const b = parsed.data;
      Object.assign(inv, {
        expectedFrom: b.expectedFrom,
        expectedTo: b.expectedTo,
        purpose: b.purpose,
        purposeItemId: b.purposeItemId ?? null,
        note: b.note ?? null,
        gateId: b.gateId ?? null,
        updatedAt: new Date().toISOString(),
      });
      saveInvites(all);
      return json(200, inviteView(inv, req));
    }
    if (method === 'POST' && (one[2] || one[3])) {
      const parsed = CancelInviteSchema.safeParse(body ?? {});
      if (!parsed.success) return invalid(parsed.error.issues);
      if (inviteView(inv, req).status !== 'ACTIVE')
        return err(409, 'INVITE_NOT_ACTIVE', 'The invite is not active');
      if (one[3]) {
        const person = inv.people.find((p) => p.visitId === one[3]);
        if (!person) return err(404, 'INVITE_VISITOR_NOT_FOUND', 'Not on this invite');
        const st = personView(person).state;
        if (st !== 'INVITED') return err(409, 'INVITE_NOT_ACTIVE', 'This person already arrived');
        person.status = 'CANCELLED';
      } else {
        inv.cancelled = true;
        inv.cancelReason = parsed.data.reason ?? null;
        inv.cancelledAt = new Date().toISOString();
        for (const p of inv.people) if (personView(p).state === 'INVITED') p.status = 'CANCELLED';
      }
      inv.updatedAt = new Date().toISOString();
      saveInvites(all);
      return json(200, inviteView(inv, req));
    }
  }
  return null;
}

// The check-in number lookup (mockVisits) offers today's invites for the number, like the API
// (ADR-056): people still INVITED, on the first site, matched on the stored mobile.
setLookupInvites((req, mobile) =>
  expectedItems(
    req,
    MOCK_SITES[0].id,
    localDate(),
    (state, stored) => state === 'INVITED' && stored === mobile,
  ),
);
