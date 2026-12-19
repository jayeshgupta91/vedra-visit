/**
 * @file api/mock/mockLive.ts
 * @module web/api/mock
 *
 * DEV ONLY. Mock of the Step 5 to 7 host/guard endpoints (ADR-036) so `vite --mode mock` shows
 * them without a server:
 *   - approval chain `GET /approvals/visit/:id`: derived from the visit and the clock (a two-step
 *     chain: the host for 3 minutes, then the host's manager for 3 minutes, then the guard may admit,
 *     final action GUARD_OVERRIDE), and the same rows (stepIndex, approverType, dueAt) in
 *     `GET /visits/:id`;
 *   - check-out with `clientCheckedOutAt` (kept only when plausible, like the real server) and the
 *     undo window (`checkoutUndoUntil`, `POST /visits/:id/checkout/undo`, 409 UNDO_WINDOW_PASSED);
 *   - in-app notifications (`/notifications`, read, read-all) created when a visit needs approval,
 *     is decided or checks out, announced with the `notification.created` event;
 *   - push (`/push/public-key`, `/push/subscriptions`, `/push/test`); `localStorage['eg.mock.push']
 *     = 'off'` makes the "push is off on this server" state clickable.
 * State lives in localStorage (`eg.mock.live`, demo data only) next to the visit state of
 * mockVisits.ts. Reached only through mockServer.ts (DEV).
 */
import {
  PushSubscribeSchema,
  type ApprovalChain,
  type ApprovalChainStep,
  type NotificationItem,
  type VisitDetail,
} from '@entrygate/shared';
import { emitMockEvent } from './mockEvents';
import { MOCK_ACCOUNTS, type MockAccount } from './mockData';
import {
  addAudit,
  detail,
  load,
  save,
  summary,
  type MockRequest,
  type MockState,
  type MockVisit,
} from './mockVisits';

const KEY = 'eg.mock.live';
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const iso = (ms: number) => new Date(ms).toISOString();

/** Minutes each approval step waits in the mock chain (short, so escalation can be watched). */
const STEP_MINUTES = 3;
/** `visit.checkoutUndoSeconds` default. */
const UNDO_SECONDS = 120;
/** `visit.offlineCheckoutMaxHours` default. */
const OFFLINE_MAX_HOURS = 24;
/** Tolerated device clock lead (the server's CLIENT_CLOCK_SKEW_MS). */
const SKEW_MS = 2 * 60_000;

/** A stored notification: ids and variables only; the text is rendered at read time. */
interface StoredNotification {
  id: string;
  event: string;
  visitId: string | null;
  url: string;
  createdAt: string;
  readAt: string | null;
  vars: Record<string, string>;
}

/** A registered push device (the endpoint is kept only so DELETE can find it). */
interface StoredDevice {
  id: string;
  endpoint: string;
  deviceId: string | null;
  userAgent: string | null;
  createdAt: string;
  lastSeenAt: string;
  lastOkAt: string | null;
  failedCount: number;
}

interface LiveState {
  notifications: Record<string, StoredNotification[]>;
  devices: Record<string, StoredDevice[]>;
  undoUntil: Record<string, string>;
  seq: number;
}

function loadLive(): LiveState {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) return JSON.parse(raw) as LiveState;
  } catch {
    // fall through to a fresh state
  }
  return { notifications: {}, devices: {}, undoUntil: {}, seq: 1 };
}

function saveLive(s: LiveState): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(s));
  } catch {
    // storage full or blocked: the mock forgets
  }
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const err = (status: number, code: string, message: string) => json(status, { code, message });

/* ------------------------------------------------------------------------ notifications -- */

type Locale = 'en' | 'hi';
const TEXTS: Record<string, Record<Locale, { title: string; body: string }>> = {
  APPROVAL_REQUESTED: {
    en: { title: 'Visitor waiting', body: 'A {visitorType} is waiting at {gate}.' },
    hi: { title: 'विज़िटर इंतज़ार में', body: '{gate} पर एक {visitorType} इंतज़ार कर रहा है।' },
  },
  VISITOR_ARRIVED: {
    en: { title: 'Visitor arrived', body: 'A {visitorType} checked in at {gate}.' },
    hi: { title: 'विज़िटर आया', body: '{gate} पर एक {visitorType} ने चेक-इन किया।' },
  },
  APPROVAL_DECIDED: {
    en: { title: 'Request {decision}', body: 'A {visitorType} request at {gate} was {decision}.' },
    hi: {
      title: 'अनुरोध: {decision}',
      body: '{gate} पर एक {visitorType} के अनुरोध पर फ़ैसला: {decision}।',
    },
  },
  VISITOR_CHECKED_OUT: {
    en: { title: 'Visitor left', body: 'A {visitorType} checked out at {gate}.' },
    hi: { title: 'विज़िटर चला गया', body: '{gate} पर एक {visitorType} ने चेक-आउट किया।' },
  },
  DAILY_SUMMARY: {
    en: { title: 'Daily summary', body: 'Your visitor summary for today is ready.' },
    hi: { title: 'दैनिक सार', body: 'आज का विज़िटर सार तैयार है।' },
  },
  TEST: {
    en: { title: 'Test alert', body: 'Alerts are working on this device.' },
    hi: { title: 'टेस्ट अलर्ट', body: 'इस डिवाइस पर अलर्ट काम कर रहे हैं।' },
  },
};

const OTHER_TEXT: Record<Locale, { title: string; body: string }> = {
  en: { title: 'New notification', body: '' },
  hi: { title: 'नई सूचना', body: '' },
};

function render(n: StoredNotification, locale: Locale): NotificationItem {
  const t = (TEXTS[n.event] ?? OTHER_TEXT)[locale];
  const fill = (text: string) => text.replace(/\{(\w+)\}/g, (_, k: string) => n.vars[k] ?? '');
  return {
    id: n.id,
    event: n.event,
    channel: 'IN_APP',
    status: 'SENT',
    visitId: n.visitId,
    approvalId: null,
    title: fill(t.title),
    body: fill(t.body),
    url: n.url,
    createdAt: n.createdAt,
    readAt: n.readAt,
  };
}

/** The account's notifications (a first visit gets two demo items so the inbox is not empty). */
function listFor(s: LiveState, account: MockAccount): StoredNotification[] {
  if (!s.notifications[account.id]) {
    const now = Date.now();
    const host = account.roleCode === 'HOST';
    s.notifications[account.id] = host
      ? [
          {
            id: uuid(60_000 + s.seq++),
            event: 'APPROVAL_REQUESTED',
            visitId: null,
            url: '/host/approvals',
            createdAt: iso(now - 20 * 60_000),
            readAt: null,
            vars: { visitorType: 'Vendor', gate: 'Main Gate' },
          },
          {
            id: uuid(60_000 + s.seq++),
            event: 'VISITOR_CHECKED_OUT',
            visitId: null,
            url: '/host',
            createdAt: iso(now - 3 * 3_600_000),
            readAt: iso(now - 2 * 3_600_000),
            vars: { visitorType: 'Guest', gate: 'Main Gate' },
          },
        ]
      : [
          {
            id: uuid(60_000 + s.seq++),
            event: 'DAILY_SUMMARY',
            visitId: null,
            url: '/',
            createdAt: iso(now - 60 * 60_000),
            readAt: null,
            vars: {},
          },
        ];
    saveLive(s);
  }
  return s.notifications[account.id] as StoredNotification[];
}

function addNotification(
  s: LiveState,
  account: MockAccount,
  n: Omit<StoredNotification, 'id' | 'createdAt' | 'readAt'>,
): string {
  const list = listFor(s, account);
  const id = uuid(60_000 + s.seq++);
  list.unshift({ ...n, id, createdAt: iso(Date.now()), readAt: null });
  emitMockEvent('notification.created', { notificationId: id, event: n.event });
  return id;
}

/**
 * Creates the notifications a real server's router would: the host is asked (or told) when a visit
 * is created, the gate guards hear the decision, the host hears the check-out. Called by
 * mockServer.ts after every handled request.
 *
 * @param req - The request that was handled.
 * @param status - Its response status (only 2xx counts).
 */
export function afterMockRequest(req: MockRequest, status: number): void {
  if (req.method !== 'POST' || status >= 300) return;
  const { path } = req;
  const created = path === '/visits';
  const decided =
    /^\/approvals\/[\w-]+\/decision$/.test(path) || /^\/visits\/[\w-]+\/override$/.test(path);
  const checkedOut = path === '/visits/checkout';
  if (!created && !decided && !checkedOut) return;
  const state = load();
  const live = loadLive();
  let visit: MockVisit | undefined;
  if (created) visit = state.visits[0];
  else if (checkedOut) {
    const b = req.body as { qrToken?: string; visitId?: string };
    visit = state.visits.find((v) => (b.qrToken ? v.qrToken === b.qrToken : v.id === b.visitId));
  } else visit = state.visits.find((v) => path.includes(v.id));
  if (!visit) return;
  const type = state.types.find((t) => t.id === visit.typeId);
  const vars = { visitorType: type?.name ?? 'Visitor', gate: 'Main Gate' };
  const host = MOCK_ACCOUNTS.find((a) => a.employeeId === visit.hostId);
  if (created && host) {
    addNotification(live, host, {
      event: visit.status === 'PENDING_APPROVAL' ? 'APPROVAL_REQUESTED' : 'VISITOR_ARRIVED',
      visitId: visit.id,
      url: visit.status === 'PENDING_APPROVAL' ? `/host/approvals?visit=${visit.id}` : '/host',
      vars,
    });
  } else if (decided) {
    const decision = visit.status === 'REJECTED' ? 'rejected' : 'approved';
    for (const guard of MOCK_ACCOUNTS.filter((a) => a.roleCode === 'GUARD')) {
      addNotification(live, guard, {
        event: 'APPROVAL_DECIDED',
        visitId: visit.id,
        url: `/guard/visit/${visit.id}`,
        vars: { ...vars, decision },
      });
    }
  } else if (checkedOut && host) {
    addNotification(live, host, {
      event: 'VISITOR_CHECKED_OUT',
      visitId: visit.id,
      url: '/host',
      vars,
    });
  }
  saveLive(live);
}

function handleNotifications(req: MockRequest): Response | null {
  const { method, path, query, account } = req;
  if (!path.startsWith('/notifications')) return null;
  const s = loadLive();
  const list = listFor(s, account);
  if (method === 'GET' && path === '/notifications') {
    const locale: Locale = query.get('locale') === 'hi' ? 'hi' : 'en';
    const limit = Math.min(100, Math.max(1, Number(query.get('limit') ?? 30)));
    const unreadOnly = query.get('unread') === 'true';
    const cursor = query.get('cursor');
    let items = list
      .filter((n) => !unreadOnly || !n.readAt)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    if (cursor) {
      const at = items.findIndex((n) => n.id === cursor);
      items = at < 0 ? [] : items.slice(at + 1);
    }
    const page = items.slice(0, limit);
    return json(200, {
      items: page.map((n) => render(n, locale)),
      nextCursor: items.length > limit ? (page[page.length - 1]?.id ?? null) : null,
      unreadCount: list.filter((n) => !n.readAt).length,
    });
  }
  if (method === 'POST' && path === '/notifications/read-all') {
    let count = 0;
    for (const n of list) {
      if (!n.readAt) {
        n.readAt = iso(Date.now());
        count += 1;
      }
    }
    saveLive(s);
    return json(200, { count });
  }
  const one = /^\/notifications\/([\w-]+)\/read$/.exec(path);
  if (method === 'POST' && one) {
    const n = list.find((x) => x.id === one[1]);
    if (!n) return err(404, 'NOTIFICATION_NOT_FOUND', 'No such notification');
    n.readAt ??= iso(Date.now());
    saveLive(s);
    return new Response(null, { status: 204 });
  }
  return null;
}

/* ------------------------------------------------------------------------------- push -- */

/** A sample VAPID public key (65-byte P-256 point, URL-safe base64). */
const SAMPLE_VAPID_KEY =
  'BEl62iUYgUivxIkv69yViEuiBIa-Ib9-SkvMeAtA3LFgDzkrxZJjSgSnfckjBJuBkr3qBUYIHBQFLXYp5Nksh8U';
const PUSH_HOSTS = [
  /(^|\.)fcm\.googleapis\.com$/,
  /(^|\.)push\.services\.mozilla\.com$/,
  /(^|\.)notify\.windows\.com$/,
  /(^|\.)push\.apple\.com$/,
];

function pushEnabled(): boolean {
  try {
    return localStorage.getItem('eg.mock.push') !== 'off';
  } catch {
    return true;
  }
}

function handlePush(req: MockRequest): Response | null {
  const { method, path, body, account } = req;
  if (!path.startsWith('/push/')) return null;
  const s = loadLive();
  const devices = (s.devices[account.id] ??= []);
  if (method === 'GET' && path === '/push/public-key') {
    return json(
      200,
      pushEnabled()
        ? { enabled: true, publicKey: SAMPLE_VAPID_KEY }
        : { enabled: false, publicKey: null },
    );
  }
  if (method === 'GET' && path === '/push/subscriptions') {
    return json(200, { items: devices.map(({ endpoint: _e, ...device }) => device) });
  }
  if (method === 'POST' && path === '/push/subscriptions') {
    const parsed = PushSubscribeSchema.safeParse(body);
    if (!parsed.success) return err(400, 'VALIDATION_FAILED', 'Validation failed');
    const host = new URL(parsed.data.endpoint).hostname;
    if (!PUSH_HOSTS.some((re) => re.test(host)))
      return err(400, 'PUSH_ENDPOINT_NOT_ALLOWED', 'Unknown push service');
    const now = iso(Date.now());
    const existing = devices.find((d) => d.endpoint === parsed.data.endpoint);
    const device: StoredDevice = existing ?? {
      id: uuid(70_000 + s.seq++),
      endpoint: parsed.data.endpoint,
      deviceId: parsed.data.deviceId ?? null,
      userAgent: null,
      createdAt: now,
      lastSeenAt: now,
      lastOkAt: null,
      failedCount: 0,
    };
    device.lastSeenAt = now;
    if (!existing) devices.push(device);
    saveLive(s);
    const { endpoint: _e, ...shown } = device;
    return json(201, shown);
  }
  if (method === 'DELETE' && path === '/push/subscriptions') {
    const endpoint = (body as { endpoint?: string } | undefined)?.endpoint;
    const at = devices.findIndex((d) => d.endpoint === endpoint);
    if (at < 0) return err(404, 'PUSH_SUBSCRIPTION_NOT_FOUND', 'No such device');
    devices.splice(at, 1);
    saveLive(s);
    return new Response(null, { status: 204 });
  }
  if (method === 'POST' && path === '/push/test') {
    if (!pushEnabled()) return err(409, 'PUSH_NOT_CONFIGURED', 'Push is not configured');
    const id = addNotification(s, account, { event: 'TEST', visitId: null, url: '/', vars: {} });
    saveLive(s);
    return json(202, { notificationIds: [id], devices: devices.length });
  }
  return null;
}

/* ------------------------------------------------------------------ approvals, checkout -- */

const nameOfEmployee = (employeeId: string): string =>
  MOCK_ACCOUNTS.find((a) => a.employeeId === employeeId)?.name ?? 'Host';
/** The "manager" of a host in the mock: the next employee in the list. */
function managerOf(hostId: string): { id: string; name: string } {
  const hosts = MOCK_ACCOUNTS.filter((a) => a.employeeId);
  const at = hosts.findIndex((a) => a.employeeId === hostId);
  const m = hosts[(at + 1) % hosts.length] as MockAccount;
  return { id: m.employeeId as string, name: m.name };
}

/** Builds the visit's approval chain from its state and the clock (see the file header). */
function chainFor(x: MockVisit, account: MockAccount, now: number): ApprovalChain {
  const base: Omit<ApprovalChain, 'steps' | 'guardMayAdmit'> = {
    visitId: x.id,
    policy: x.approvals.length
      ? { id: uuid(900), name: 'Vendor approval', version: 1, mode: 'ESCALATION' }
      : null,
    onFinalTimeout: 'GUARD_OVERRIDE',
  };
  if (x.approvals.length === 0) return { ...base, steps: [], guardMayAdmit: false };
  const requested = new Date(x.approvalRequestedAt ?? x.createdAt).getTime();
  const stepMs = STEP_MINUTES * 60_000;
  const manager = managerOf(x.hostId);
  const row = (
    n: number,
    status: ApprovalChainStep['status'],
    over: Partial<ApprovalChainStep>,
  ): ApprovalChainStep => ({
    id: uuid(80_000 + parseInt(x.id.slice(-6), 10) * 10 + n),
    stepIndex: n,
    approverType: n === 0 ? 'HOST' : 'HOST_MANAGER',
    approverLabel: n === 0 ? nameOfEmployee(x.hostId) : manager.name,
    status,
    dueAt: iso(requested + (n + 1) * stepMs),
    decidedAt: null,
    canDecide: false,
    ...over,
  });
  const decided = x.approvals.find((a) => a.decision === 'APPROVED' || a.decision === 'REJECTED');
  if (decided) {
    return {
      ...base,
      guardMayAdmit: false,
      steps: [
        row(0, decided.decision === 'APPROVED' ? 'APPROVED' : 'REJECTED', {
          approverLabel: decided.approverName ?? nameOfEmployee(x.hostId),
          decidedAt: decided.decidedAt,
        }),
      ],
    };
  }
  if (x.status !== 'PENDING_APPROVAL') {
    // Admitted by the guard (override): the open rows were cancelled.
    return { ...base, guardMayAdmit: false, steps: [row(0, 'CANCELLED', {})] };
  }
  const elapsed = now - requested;
  const mine = (id: string) => account.employeeId === id;
  if (elapsed < stepMs) {
    return {
      ...base,
      guardMayAdmit: false,
      steps: [row(0, 'PENDING', { canDecide: mine(x.hostId) })],
    };
  }
  if (elapsed < 2 * stepMs) {
    return {
      ...base,
      guardMayAdmit: false,
      steps: [row(0, 'TIMED_OUT', {}), row(1, 'PENDING', { canDecide: mine(manager.id) })],
    };
  }
  return {
    ...base,
    guardMayAdmit: true,
    steps: [row(0, 'TIMED_OUT', {}), row(1, 'TIMED_OUT', {})],
  };
}

/** The `VisitDetail.approvals` rows of the derived chain. */
function approvalRows(x: MockVisit, account: MockAccount, now: number): VisitDetail['approvals'] {
  const chain = chainFor(x, account, now);
  if (chain.steps.length === 0) return x.approvals;
  return chain.steps.map((r) => ({
    decision: r.status,
    approverName: r.approverLabel,
    decidedAt: r.decidedAt,
    remarks:
      r.status === 'REJECTED'
        ? (x.approvals.find((a) => a.decision === 'REJECTED')?.remarks ?? null)
        : null,
    stepIndex: r.stepIndex,
    approverType: r.approverType,
    dueAt: r.dueAt,
  }));
}

function undoUntilOf(live: LiveState, x: MockVisit, now: number): string | null {
  const until = live.undoUntil[x.id];
  return x.status === 'CHECKED_OUT' && until && new Date(until).getTime() > now ? until : null;
}

function handleVisitExtras(req: MockRequest): Response | null {
  const { method, path, body, account, headers } = req;
  const now = Date.now();

  const chain = /^\/approvals\/visit\/([\w-]+)$/.exec(path);
  if (method === 'GET' && chain) {
    const x = load().visits.find((v) => v.id === chain[1]);
    return x ? json(200, chainFor(x, account, now)) : err(404, 'VISIT_NOT_FOUND', 'Not found');
  }

  const one = /^\/visits\/([\w-]+)$/.exec(path);
  if (method === 'GET' && one && one[1] !== 'inside' && one[1] !== 'mine' && one[1] !== 'pending') {
    const s = load();
    const x = s.visits.find((v) => v.id === one[1]);
    if (!x) return err(404, 'VISIT_NOT_FOUND', 'Not found');
    return json(200, {
      ...detail(s, x, req),
      approvals: approvalRows(x, account, now),
      checkoutUndoUntil: undoUntilOf(loadLive(), x, now),
    });
  }

  if (method === 'POST' && path === '/visits/checkout') {
    const b = body as { qrToken?: string; visitId?: string; clientCheckedOutAt?: string };
    const s: MockState = load();
    // Like the real API: a badge scan only finds visits that are inside.
    const x = s.visits.find((y) =>
      b.qrToken ? y.qrToken === b.qrToken && y.status === 'CHECKED_IN' : y.id === b.visitId,
    );
    if (!x) return err(404, 'VISIT_NOT_FOUND', 'Unknown badge');
    if (x.status !== 'CHECKED_IN') return err(409, 'INVALID_STATE', 'Not checked in');
    const claimed = b.clientCheckedOutAt ? Date.parse(b.clientCheckedOutAt) : NaN;
    // The server's rule (visit-state.ts effectiveCheckoutTime): the device time is kept only when
    // it is plausible, else the receive time is recorded; never an error.
    const plausible =
      !Number.isNaN(claimed) &&
      claimed <= now + SKEW_MS &&
      claimed >= now - OFFLINE_MAX_HOURS * 3_600_000 &&
      (!x.checkInAt || claimed >= Date.parse(x.checkInAt));
    const at = plausible ? Math.min(claimed, now) : now;
    x.status = 'CHECKED_OUT';
    x.checkOutAt = iso(at);
    x.gateOutId = headers.get('x-gate-id') ?? x.gateInId;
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
    const live = loadLive();
    live.undoUntil[x.id] = iso(at + UNDO_SECONDS * 1000);
    saveLive(live);
    return json(200, summary(s, x, req));
  }

  const undo = /^\/visits\/([\w-]+)\/checkout\/undo$/.exec(path);
  if (method === 'POST' && undo) {
    const reason = ((body as { reason?: string } | undefined)?.reason ?? '').trim();
    if (reason.length < 5 || reason.length > 300)
      return err(400, 'VALIDATION_FAILED', 'Reason must be 5 to 300 characters');
    const s = load();
    const x = s.visits.find((v) => v.id === undo[1]);
    if (!x) return err(404, 'VISIT_NOT_FOUND', 'Not found');
    if (x.status !== 'CHECKED_OUT') return err(409, 'INVALID_STATE', 'Not checked out');
    const live = loadLive();
    const until = live.undoUntil[x.id];
    if (!until || new Date(until).getTime() < now)
      return err(409, 'UNDO_WINDOW_PASSED', 'Too late to undo');
    x.status = 'CHECKED_IN';
    x.checkOutAt = null;
    x.gateOutId = null;
    delete live.undoUntil[x.id];
    addAudit(
      s,
      {
        action: 'VISIT.CHECKOUT_UNDONE',
        entity: 'visit',
        entityId: x.id,
        entityLabel: x.fullName,
        reason,
        changes: { status: { from: 'CHECKED_OUT', to: 'CHECKED_IN' } },
      },
      req,
    );
    save(s);
    saveLive(live);
    return json(200, summary(s, x, req));
  }
  return null;
}

/**
 * Handles the Step 5 to 7 host/guard endpoints of the mock.
 *
 * @param req - The request.
 * @returns A Response, or null when the path is not one of these (the other mock handlers run next).
 */
export function handleLiveApi(req: MockRequest): Response | null {
  return handleNotifications(req) ?? handlePush(req) ?? handleVisitExtras(req);
}
