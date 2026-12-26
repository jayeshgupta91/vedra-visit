/**
 * @file api/mock/mockReports.ts
 * @module web/api/mock
 *
 * The report endpoints of the in-app mock (contracts/visits.ts): summary, visitor list, filter
 * choices, host search and the Excel file (a CSV stand-in). All are computed from the mock visits
 * with the same filters, like the real API. The mock has one site (Asia/Kolkata).
 */
import {
  maskMobile,
  normalizeLoginMobile,
  ReportRegisterQuerySchema,
  ReportQuerySchema,
  type ReportQuery,
  type ReportRegisterRow,
  type ReportSummary,
} from '@entrygate/shared';
import { MOCK_SITES } from './mockData';
import {
  addAudit,
  EMPLOYEES,
  GATES,
  load,
  save,
  seesFullMobile,
  type MockRequest,
  type MockState,
  type MockVisit,
} from './mockVisits';

const TZ = 'Asia/Kolkata';
const dayFmt = new Intl.DateTimeFormat('en-CA', { timeZone: TZ });
const hourFmt = new Intl.DateTimeFormat('en-GB', {
  timeZone: TZ,
  hour: '2-digit',
  hourCycle: 'h23',
});
const site = MOCK_SITES[0];

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const daysAgo = (n: number) => dayFmt.format(new Date(Date.now() - n * 86_400_000));

/** An admitted visit (the only kind a report lists). */
type Admitted = MockVisit & { checkInAt: string };

const host = (v: MockVisit) => EMPLOYEES.find((e) => e.id === v.hostId);

/** The visits of the period that match the filters, newest check-in first. */
function matching(s: MockState, query: ReportQuery, fullMobiles: boolean): Admitted[] {
  const from = query.from ?? daysAgo(29);
  const to = query.to ?? daysAgo(0);
  const q = (query.q ?? '').toLowerCase();
  const exact = q ? normalizeLoginMobile(q) : null;
  const digits = q.replace(/[\s-]/g, '');
  const matchesText = (v: MockVisit) =>
    !q ||
    v.fullName.toLowerCase().includes(q) ||
    (v.badgeNo ?? '').toLowerCase().includes(q) ||
    // A part of a mobile only for people who see full numbers (ADR-053).
    (exact ? v.mobile === exact : fullMobiles && /^\d+$/.test(digits) && v.mobile.includes(digits));
  return s.visits
    .filter((v): v is Admitted => !!v.checkInAt)
    .filter((v) => {
      const day = dayFmt.format(new Date(v.checkInAt));
      return (
        day >= from &&
        day <= to &&
        (!query.siteId || query.siteId === site.id) &&
        (!query.visitorTypeCode ||
          s.types.find((t) => t.id === v.typeId)?.code === query.visitorTypeCode) &&
        (!query.hostEmployeeId || v.hostId === query.hostEmployeeId) &&
        (!query.department || host(v)?.department === query.department) &&
        (!query.status || v.status === query.status) &&
        matchesText(v)
      );
    })
    .sort((a, b) => b.checkInAt.localeCompare(a.checkInAt));
}

const minutesOf = (v: Admitted) =>
  v.checkOutAt ? Math.round((Date.parse(v.checkOutAt) - Date.parse(v.checkInAt)) / 60_000) : null;

function row(s: MockState, v: Admitted, fullMobiles: boolean): ReportRegisterRow {
  const type = s.types.find((t) => t.id === v.typeId);
  const gate = (id: string | null) => GATES.find((g) => g.id === id)?.name ?? null;
  return {
    id: v.id,
    badgeNo: v.badgeNo,
    checkInAt: v.checkInAt,
    checkOutAt: v.checkOutAt,
    minutes: minutesOf(v),
    visitorName: v.fullName,
    mobile: fullMobiles ? v.mobile : maskMobile(v.mobile),
    typeName: type?.name ?? '',
    typeColor: type?.color ?? '#1677ff',
    hostName: host(v)?.name ?? 'Unknown host',
    department: host(v)?.department ?? null,
    purpose: v.purpose,
    status: v.status,
    siteName: site.name,
    gateIn: gate(v.gateInId),
    gateOut: gate(v.gateOutId),
    hostMetAt: v.hostMetAt ?? null,
  };
}

/** Counts by key, largest first. */
function countBy<K>(items: readonly Admitted[], key: (v: Admitted) => K): [K, number][] {
  const counts = new Map<K, number>();
  for (const item of items) counts.set(key(item), (counts.get(key(item)) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1]);
}

function summaryOf(s: MockState, query: ReportQuery, visits: Admitted[]): ReportSummary {
  const from = query.from ?? daysAgo(29);
  const to = query.to ?? daysAgo(0);
  const days = Math.max(1, Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000) + 1);
  const perDay = new Map(countBy(visits, (v) => dayFmt.format(new Date(v.checkInAt))));
  const durations = visits.map(minutesOf).filter((m): m is number => m !== null);
  return {
    from,
    to,
    totalVisits: visits.length,
    uniqueVisitors: new Set(visits.map((v) => v.visitorId)).size,
    avgDurationMinutes: durations.length
      ? durations.reduce((a, m) => a + m, 0) / durations.length
      : null,
    byType: countBy(visits, (v) => v.typeId).flatMap(([typeId, count]) => {
      const type = s.types.find((t) => t.id === typeId);
      return type ? [{ code: type.code, name: type.name, color: type.color, visits: count }] : [];
    }),
    byDay: Array.from({ length: Math.min(days, 366) }, (_, i) => {
      const date = new Date(Date.parse(from) + i * 86_400_000).toISOString().slice(0, 10);
      return { date, visits: perDay.get(date) ?? 0 };
    }),
    byHour: countBy(visits, (v) => Number(hourFmt.format(new Date(v.checkInAt))))
      .map(([hour, count]) => ({ hour, visits: count }))
      .sort((a, b) => a.hour - b.hour),
    topHosts: countBy(visits, (v) => v.hostId)
      .slice(0, 5)
      .map(([id, count]) => ({
        id,
        name: EMPLOYEES.find((e) => e.id === id)?.name ?? 'Unknown host',
        visits: count,
      })),
  };
}

const EXPORT_HEADER =
  'Badge no.,Date,In,Out,Minutes,Visitor,Mobile,Type,Host,Department,Purpose,Status,Gate in,Gate out,Met host,Site';

/**
 * Handles one report request.
 *
 * @returns A Response, or `null` when the path is not part of this mock.
 */
export function handleReportsApi(req: MockRequest): Response | null {
  const { method, path, query } = req;
  if (method !== 'GET' || !path.startsWith('/reports/') || path.startsWith('/reports/saved')) {
    return null;
  }
  const s = load();
  const full = seesFullMobile(req);
  const params = Object.fromEntries(query);

  if (path === '/reports/filter-options') {
    return json(200, {
      sites: MOCK_SITES.map(({ id, name }) => ({ id, name })),
      types: s.types.map(({ code, name, color }) => ({ code, name, color })),
      departments: [...new Set(EMPLOYEES.map((e) => e.department))].sort(),
    });
  }
  if (path === '/reports/hosts') {
    const id = query.get('id');
    const q = (query.get('q') ?? '').toLowerCase();
    const items = EMPLOYEES.filter(
      (e) => (!id || e.id === id) && e.name.toLowerCase().includes(q),
    ).map(({ id: hostId, name, department }) => ({ id: hostId, name, department }));
    return json(200, { items: items.slice(0, 20) });
  }

  const paged = path === '/reports/register';
  if (!paged && path !== '/reports/summary' && path !== '/reports/export') return null;
  const parsed = (paged ? ReportRegisterQuerySchema : ReportQuerySchema).safeParse(params);
  if (!parsed.success) return json(400, { code: 'VALIDATION_FAILED', message: 'Invalid query' });
  const visits = matching(s, parsed.data, full);

  if (path === '/reports/summary') return json(200, summaryOf(s, parsed.data, visits));
  if (paged) {
    const { page, pageSize } = ReportRegisterQuerySchema.parse(params);
    return json(200, {
      timezone: TZ,
      total: visits.length,
      page,
      pageSize,
      items: visits.slice((page - 1) * pageSize, page * pageSize).map((v) => row(s, v, full)),
    });
  }
  addAudit(
    s,
    {
      action: 'DATA_ACCESS.REPORT_EXPORTED',
      entity: 'report',
      entityId: null,
      entityLabel: 'Visitor register',
      changes: { rows: visits.length },
    },
    req,
  );
  save(s);
  const lines = visits.map((v) => {
    const r = row(s, v, full);
    return [r.badgeNo, r.checkInAt, r.visitorName, r.mobile, r.typeName, r.hostName].join(',');
  });
  return new Response([EXPORT_HEADER, ...lines].join('\n'), {
    status: 200,
    headers: {
      'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    },
  });
}
