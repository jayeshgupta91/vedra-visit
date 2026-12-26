/**
 * @file api/mock/mockAdmin7.ts
 * @module web/api/mock
 *
 * DEV ONLY. A mock of the Step 5-7 admin API (ADR-034, ADR-037; contracts in packages/shared/src/
 * contracts/approvals.ts, notifications.ts, jobs.ts, bundles.ts): approval policies with versions
 * and visitor-type links, notification rules / templates / channels, push readiness, background
 * jobs and audit archives, saved reports, configuration export / import with a dry-run plan, the
 * presets, and the `actorId` filter of the audit log.
 *
 * It validates like the real server (bodies with the shared Zod schemas, the same error codes:
 * VALIDATION_FAILED, *_NAME_TAKEN, APPROVAL_POLICY_INACTIVE, BUNDLE_INVALID with
 * `details.issues`, BUNDLE_REFERENCE_MISSING, SAVED_REPORT_NOT_OWNER ...), checks permissions with
 * the role defaults, and keeps its state in localStorage (`eg.mock.admin7`, demo data only) so two
 * browser windows agree. Import never deletes. Sections the mock has no real store for (settings,
 * lookups, labels, badges, flows) are remembered by natural key so a second import of the same
 * file plans UNCHANGED. Reached only through `mockServer.ts` (DEV).
 */
import {
  ApprovalPolicyCreateSchema,
  ApprovalPolicyStatusSchema,
  BUNDLE_SECTIONS,
  BundleImportSchema,
  CONFIG_BUNDLE_FORMAT,
  CONFIG_BUNDLE_VERSION,
  CONFIG_PRESETS,
  CONFIG_REGISTRY,
  ChannelConfigUpdateSchema,
  ConfigBundleSchema,
  DEFAULT_ROLE_PERMISSIONS,
  MANUAL_JOB_TYPES,
  NOTIFICATION_CHANNELS,
  NotificationRuleStatusSchema,
  NotificationRuleUpsertSchema,
  NotificationTemplateUpsertSchema,
  PresetApplySchema,
  SavedReportUpsertSchema,
  VisitorTypePolicyLinkSchema,
  findPreset,
  type ApprovalPolicy,
  type AuditArchiveItem,
  type BundleImportResult,
  type BundlePlanItem,
  type BundleSection,
  type ChannelConfig,
  type ConfigBundle,
  type NotificationRule,
  type NotificationTemplate,
  type Permission,
  type PushReadiness,
  type RoleCode,
  type SavedReport,
  type ScheduledTaskItem,
} from '@entrygate/shared';
import { load as loadStaff } from './mockAdminUsers';
import { allRoles } from './mockOrgStore';
import { load as loadVisits, type MockRequest } from './mockVisits';

const KEY = 'eg.mock.admin7';

interface StoredPolicy extends Omit<ApprovalPolicy, 'visitorTypes'> {
  versions: { version: number; at: string; changedByName: string | null; definition: unknown }[];
}

interface StoredReport extends Omit<SavedReport, 'canEdit'> {
  ownerId: string;
}

interface State {
  policies: StoredPolicy[];
  /** visitorTypeId -> policyId */
  links: Record<string, string>;
  rules: NotificationRule[];
  templates: NotificationTemplate[];
  channels: ChannelConfig[];
  /** Background tasks (a queued manual run turns DONE a few seconds later). */
  jobs: ScheduledTaskItem[];
  archives: AuditArchiveItem[];
  reports: StoredReport[];
  /** section -> natural key -> normalised item, for sections without a real mock store. */
  extras: Record<string, Record<string, unknown>>;
}

const uid = (): string =>
  typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `00000000-0000-4000-8000-${Math.floor(Math.random() * 1e12)
        .toString()
        .padStart(12, '0')}`;
const nowIso = (): string => new Date().toISOString();
const minutesAgo = (m: number): string => new Date(Date.now() - m * 60_000).toISOString();
const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
const err = (status: number, code: string, message: string, details?: unknown): Response =>
  json(status, { code, message, ...(details === undefined ? {} : { details }) });
const invalid = (issues: readonly { path: readonly PropertyKey[]; message: string }[]): Response =>
  err(
    400,
    'VALIDATION_FAILED',
    'Validation failed',
    issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
  );

/** Whether the caller's role defaults include a permission. */
function has(req: MockRequest, permission: Permission): boolean {
  const perms: readonly Permission[] =
    DEFAULT_ROLE_PERMISSIONS[req.account.roleCode as RoleCode] ?? [];
  return perms.includes(permission);
}

/** Policy: the escalation chain a typical office starts with. */
function seed(): State {
  const t0 = minutesAgo(60 * 24 * 12);
  const hostPolicy: StoredPolicy = {
    id: uid(),
    name: 'Host approval',
    priority: 100,
    onFinalTimeout: 'GUARD_OVERRIDE',
    definition: {
      mode: 'ESCALATION',
      when: null,
      autoApproveIf: null,
      steps: [{ approvers: ['HOST'], fallback: 'HOST_MANAGER', timeoutMinutes: 5 }],
    },
    isActive: true,
    version: 2,
    updatedAt: minutesAgo(60 * 24 * 3),
    versions: [],
  };
  hostPolicy.versions = [
    {
      version: 1,
      at: t0,
      changedByName: 'Anita Rao',
      definition: {
        mode: 'ESCALATION',
        when: null,
        autoApproveIf: null,
        steps: [{ approvers: ['HOST'], fallback: null, timeoutMinutes: 10 }],
      },
    },
    {
      version: 2,
      at: hostPolicy.updatedAt,
      changedByName: 'Anita Rao',
      definition: hostPolicy.definition,
    },
  ];
  const floorPolicy: StoredPolicy = {
    id: uid(),
    name: 'Restricted floor (two steps)',
    priority: 50,
    onFinalTimeout: 'AUTO_REJECT',
    definition: {
      mode: 'SEQUENTIAL',
      when: null,
      autoApproveIf: null,
      steps: [
        { approvers: ['HOST'], fallback: null, timeoutMinutes: 10 },
        { approvers: ['ROLE:SECURITY_ADMIN'], fallback: null, timeoutMinutes: 15 },
      ],
    },
    isActive: true,
    version: 1,
    updatedAt: minutesAgo(60 * 24),
    versions: [],
  };
  floorPolicy.versions = [
    {
      version: 1,
      at: floorPolicy.updatedAt,
      changedByName: 'Anita Rao',
      definition: floorPolicy.definition,
    },
  ];
  const channels: ChannelConfig[] = NOTIFICATION_CHANNELS.map((channel) => {
    const builtIn = ['PUSH', 'IN_APP', 'IN_APP_RING', 'GUARD_CALL', 'CONSOLE'].includes(channel);
    return {
      channel,
      isEnabled: builtIn,
      settings: channel === 'SMS' ? { senderId: 'VEDRA' } : {},
      hasSecrets: false,
      available: builtIn,
      version: 1,
    };
  });
  const rule = (
    name: string,
    event: NotificationRule['event'],
    recipient: string,
    ladder: NotificationRule['definition']['ladder'],
  ): NotificationRule => ({
    id: uid(),
    name,
    event,
    recipient,
    definition: { ladder, stopWhen: 'APPROVAL_DECIDED', quietHours: null },
    isActive: true,
    version: 1,
    updatedAt: minutesAgo(60 * 24 * 5),
  });
  const jobRow = (
    type: string,
    status: ScheduledTaskItem['status'],
    ago: number,
    result: Record<string, unknown> | null,
    lastError: string | null = null,
  ): ScheduledTaskItem => ({
    id: uid(),
    type,
    status,
    runAt: minutesAgo(ago),
    attempts: status === 'FAILED' ? 5 : 1,
    maxAttempts: 5,
    lastError,
    completedAt: status === 'DONE' || status === 'FAILED' ? minutesAgo(ago - 1) : null,
    result,
    createdAt: minutesAgo(ago + 1),
  });
  return {
    policies: [hostPolicy, floorPolicy],
    links: {},
    rules: [
      rule('Ask the host', 'APPROVAL_REQUESTED', 'HOST', [
        { afterMinutes: 0, channels: ['PUSH', 'IN_APP'], skipIfChannelOff: true },
        { afterMinutes: 2, channels: ['IN_APP_RING'], skipIfChannelOff: true },
        { afterMinutes: 5, action: 'SHOW_CALL_HOST_TO_GUARD' },
      ]),
      rule('Tell the guards the answer', 'APPROVAL_DECIDED', 'GATE_GUARDS', [
        { afterMinutes: 0, channels: ['IN_APP'], skipIfChannelOff: true },
      ]),
    ],
    templates: [
      {
        id: uid(),
        event: 'APPROVAL_REQUESTED',
        channel: 'PUSH',
        locale: 'en',
        title: 'Visitor waiting at {{gate}}',
        body: 'A {{visitorType}} visitor is at {{site}}. Approve or reject.',
        isActive: true,
        version: 1,
        updatedAt: minutesAgo(60 * 24 * 4),
      },
    ],
    channels,
    jobs: [
      jobRow('OVERSTAY_SCAN', 'DONE', 4, { flagged: 0 }),
      jobRow('OVERSTAY_SCAN', 'DONE', 9, { flagged: 1 }),
      jobRow('AUDIT_VERIFY', 'DONE', 60 * 9, { rows: 1840, status: 'OK' }),
      jobRow('RETENTION_PURGE', 'DONE', 60 * 9, { purged: 12 }),
      jobRow('AUDIT_ARCHIVE', 'FAILED', 60 * 9, null, 'Archive folder is not writable'),
      jobRow('HOUSEKEEPING', 'DONE', 60 * 9, { tasksDeleted: 38 }),
    ],
    archives: [
      {
        id: uid(),
        fromSeq: '1',
        toSeq: '1200',
        fromAt: minutesAgo(60 * 24 * 200),
        toAt: minutesAgo(60 * 24 * 120),
        rowCount: 1200,
        lastHash: 'a1'.repeat(32),
        filePath: 'archives/demo/audit-1-1200.jsonl.gz',
        fileSha256: '9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08',
        fileBytes: '184320',
        createdAt: minutesAgo(60 * 24 * 10),
      },
    ],
    reports: [
      {
        id: uid(),
        name: 'Last 30 days',
        definition: {
          report: 'SUMMARY',
          range: { lastDays: 30 },
          filters: {},
          columns: [],
          groupBy: null,
        },
        isShared: true,
        tenantWide: true,
        ownerName: 'Anita Rao',
        ownerId: 'seed',
        updatedAt: minutesAgo(60 * 24 * 6),
      },
    ],
    extras: {},
  };
}

function load(): State {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) return JSON.parse(raw) as State;
  } catch {
    // Corrupt or unavailable storage: start from the seed.
  }
  const fresh = seed();
  save(fresh);
  return fresh;
}

function save(state: State): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(state));
  } catch {
    // Storage full or blocked: the state just lasts for this page load.
  }
}

/** Clears the mock state (tests and "reset demo"). */
export function resetAdmin7Mock(): void {
  try {
    localStorage.removeItem(KEY);
  } catch {
    // Nothing to clear.
  }
}

/** A policy as the API returns it (linked visitor types derived from the link table). */
function toPolicy(p: StoredPolicy, s: State): ApprovalPolicy {
  const { versions: _versions, ...rest } = p;
  const types = loadVisits().types.filter((t) => s.links[t.id] === p.id);
  return {
    ...rest,
    visitorTypes: types.map((t) => ({ id: t.id, code: t.code, name: t.name })),
  };
}

/* ----------------------------------------------------------------------------- bundles -- */

/** Fields (top-level keys) whose JSON differs between an existing item and an incoming one. */
function changedFields(existing: unknown, incoming: unknown): string[] {
  const a = (existing ?? {}) as Record<string, unknown>;
  const b = (incoming ?? {}) as Record<string, unknown>;
  return [...new Set([...Object.keys(a), ...Object.keys(b)])]
    .filter((k) => JSON.stringify(a[k] ?? null) !== JSON.stringify(b[k] ?? null))
    .sort();
}

/** Existing items by natural key for one section, normalised like the parsed bundle items. */
function existingItems(s: State, section: BundleSection): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (section === 'approvalPolicies') {
    for (const p of s.policies) {
      out[p.name] = {
        name: p.name,
        priority: p.priority,
        onFinalTimeout: p.onFinalTimeout,
        definition: p.definition,
        isActive: p.isActive,
      };
    }
  } else if (section === 'notificationRules') {
    for (const r of s.rules) {
      out[r.name] = {
        name: r.name,
        event: r.event,
        recipient: r.recipient,
        definition: r.definition,
        isActive: r.isActive,
      };
    }
  } else if (section === 'notificationTemplates') {
    for (const t of s.templates) {
      out[`${t.event}:${t.channel}:${t.locale}`] = {
        event: t.event,
        channel: t.channel,
        locale: t.locale,
        title: t.title,
        body: t.body,
        isActive: t.isActive,
      };
    }
  } else if (section === 'visitorTypes') {
    for (const t of loadVisits().types) {
      const linked = s.policies.find((p) => s.links[t.id] === p.id);
      out[t.code] = {
        code: t.code,
        name: t.name,
        color: t.color,
        requiresApproval: t.requiresApproval,
        photoRequired: t.photoRequired,
        maxDurationMinutes: t.maxDurationMinutes,
        maxStayEnabled: t.maxStayEnabled,
        isActive: t.isActive,
        sortOrder: t.sortOrder,
        form: null,
        approvalPolicy: linked?.name ?? null,
        badgeTemplate: null,
      };
    }
  }
  return { ...out, ...(s.extras[section] ?? {}) };
}

/** Natural key of one bundle item. */
function naturalKey(section: BundleSection, item: Record<string, unknown>): string {
  switch (section) {
    case 'settings':
      return String(item.key);
    case 'labels':
      return `${String(item.locale)}:${String(item.key)}`;
    case 'notificationTemplates':
      return `${String(item.event)}:${String(item.channel)}:${String(item.locale)}`;
    case 'visitorTypes':
      return String(item.code);
    case 'lookups':
      return String(item.code);
    case 'checkinFlows':
      return `${typeof item.visitorType === 'string' ? item.visitorType : 'ALL'}:${String(item.name)}`;
    default:
      return String(item.name);
  }
}

/** Plans (and, when `apply`, writes) one parsed bundle. Never deletes. */
function planBundle(s: State, bundle: ConfigBundle, apply: boolean): BundleImportResult {
  const items: BundlePlanItem[] = [];
  const warnings: string[] = [];
  const known = new Set<string>(CONFIG_REGISTRY.map((c) => c.key));
  for (const section of BUNDLE_SECTIONS) {
    let incoming = bundle[section] as unknown as Record<string, unknown>[];
    if (section === 'settings') {
      incoming = incoming.filter((x) => {
        if (known.has(String(x.key))) return true;
        warnings.push(`Setting "${String(x.key)}" is not known to this version and was skipped.`);
        return false;
      });
    }
    const existing = existingItems(s, section);
    for (const item of incoming) {
      const key = naturalKey(section, item);
      const before = existing[key];
      const fields = before === undefined ? [] : changedFields(before, item);
      const action = before === undefined ? 'CREATE' : fields.length > 0 ? 'UPDATE' : 'UNCHANGED';
      items.push({ section, key, action, fields: action === 'UPDATE' ? fields : [] });
      if (apply && action !== 'UNCHANGED') writeItem(s, section, key, item);
    }
  }
  return {
    dryRun: !apply,
    items,
    counts: {
      create: items.filter((i) => i.action === 'CREATE').length,
      update: items.filter((i) => i.action === 'UPDATE').length,
      unchanged: items.filter((i) => i.action === 'UNCHANGED').length,
    },
    warnings,
  };
}

/** Writes one planned item into the mock state (versions bump like a publish). */
function writeItem(
  s: State,
  section: BundleSection,
  key: string,
  item: Record<string, unknown>,
): void {
  const at = nowIso();
  if (section === 'approvalPolicies') {
    const found = s.policies.find((p) => p.name === key);
    const next = {
      name: String(item.name),
      priority: Number(item.priority),
      onFinalTimeout: item.onFinalTimeout as ApprovalPolicy['onFinalTimeout'],
      definition: item.definition as ApprovalPolicy['definition'],
      isActive: Boolean(item.isActive),
    };
    if (found) {
      Object.assign(found, next, { version: found.version + 1, updatedAt: at });
      found.versions.push({
        version: found.version,
        at,
        changedByName: 'Import',
        definition: found.definition,
      });
    } else {
      s.policies.push({
        id: uid(),
        ...next,
        version: 1,
        updatedAt: at,
        versions: [{ version: 1, at, changedByName: 'Import', definition: next.definition }],
      });
    }
  } else if (section === 'notificationRules') {
    const found = s.rules.find((r) => r.name === key);
    const next = {
      name: String(item.name),
      event: item.event as NotificationRule['event'],
      recipient: String(item.recipient),
      definition: item.definition as NotificationRule['definition'],
      isActive: Boolean(item.isActive),
    };
    if (found) Object.assign(found, next, { version: found.version + 1, updatedAt: at });
    else s.rules.push({ id: uid(), ...next, version: 1, updatedAt: at });
  } else if (section === 'notificationTemplates') {
    const found = s.templates.find((t) => `${t.event}:${t.channel}:${t.locale}` === key);
    const next = {
      event: item.event as NotificationTemplate['event'],
      channel: item.channel as NotificationTemplate['channel'],
      locale: String(item.locale),
      title: String(item.title),
      body: String(item.body),
      isActive: Boolean(item.isActive),
    };
    if (found) Object.assign(found, next, { version: found.version + 1, updatedAt: at });
    else s.templates.push({ id: uid(), ...next, version: 1, updatedAt: at });
  } else {
    (s.extras[section] ??= {})[key] = item;
  }
}

/** Builds the export bundle from the mock state. */
function buildExport(s: State): ConfigBundle {
  const parsed = ConfigBundleSchema.parse({
    format: CONFIG_BUNDLE_FORMAT,
    version: CONFIG_BUNDLE_VERSION,
    exportedAt: nowIso(),
    description: 'Exported from the demo organisation',
    approvalPolicies: Object.values(existingItems(s, 'approvalPolicies')),
    notificationRules: Object.values(existingItems(s, 'notificationRules')),
    notificationTemplates: Object.values(existingItems(s, 'notificationTemplates')),
    visitorTypes: Object.values(existingItems(s, 'visitorTypes')),
    settings: Object.values(s.extras.settings ?? {}),
    lookups: Object.values(s.extras.lookups ?? {}),
    labels: Object.values(s.extras.labels ?? {}),
    badgeTemplates: Object.values(s.extras.badgeTemplates ?? {}),
    checkinFlows: Object.values(s.extras.checkinFlows ?? {}),
  });
  return parsed;
}

/** Cross-references of a parsed bundle that do not resolve (BUNDLE_REFERENCE_MISSING). */
function missingReferences(s: State, bundle: ConfigBundle): string[] {
  const policyNames = new Set([
    ...bundle.approvalPolicies.map((p) => p.name),
    ...s.policies.map((p) => p.name),
  ]);
  const out: string[] = [];
  for (const t of bundle.visitorTypes) {
    if (t.approvalPolicy && !policyNames.has(t.approvalPolicy)) {
      out.push(
        `visitorTypes.${t.code}.approvalPolicy: no approval policy named "${t.approvalPolicy}"`,
      );
    }
  }
  return out;
}

/** Validates and plans / applies a raw bundle value. */
function importBundle(s: State, raw: unknown, dryRun: boolean): Response {
  const parsed = ConfigBundleSchema.safeParse(raw);
  if (!parsed.success) {
    return err(400, 'BUNDLE_INVALID', 'The configuration bundle is not valid', {
      issues: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
    });
  }
  const missing = missingReferences(s, parsed.data);
  if (missing.length > 0) {
    return err(
      400,
      'BUNDLE_REFERENCE_MISSING',
      'The bundle refers to something that does not exist',
      {
        issues: missing,
      },
    );
  }
  const result = planBundle(s, parsed.data, !dryRun);
  if (!dryRun) save(s);
  return json(200, result);
}

/* ------------------------------------------------------------------------------ handler -- */

/**
 * Answers the Step 5-7 admin routes, or returns null for any other path.
 *
 * @param req - The mock request.
 */
export function handleAdmin7Api(req: MockRequest): Response | null {
  const { method, path, query, body, account } = req;
  const m = (re: RegExp) => re.exec(path);

  // The audit log's `actorId` filter (the shared visits mock does not know it). Answered here by
  // matching the person's name, which is what the mock's audit rows carry.
  if (method === 'GET' && path === '/audit/logs' && query.get('actorId')) {
    if (!has(req, 'audit.view')) return err(403, 'FORBIDDEN', 'Forbidden');
    const actorId = query.get('actorId');
    const name = loadStaff().users.find((u) => u.id === actorId)?.name;
    const category = query.get('category');
    const q = (query.get('q') ?? '').toLowerCase();
    const all = [...loadVisits().audit]
      .reverse()
      .filter(
        (a) =>
          a.actorName === name &&
          (!category || a.category === category) &&
          (!q || `${a.actorName} ${a.action} ${a.entityLabel}`.toLowerCase().includes(q)),
      );
    const offset = Number(query.get('cursor') ?? 0);
    return json(200, {
      items: all.slice(offset, offset + 50),
      nextCursor: offset + 50 < all.length ? String(offset + 50) : null,
    });
  }

  const isAdmin7 =
    path.startsWith('/admin/approval-policies') ||
    path.startsWith('/admin/notification-') ||
    path.startsWith('/admin/channels') ||
    path.startsWith('/admin/push/readiness') ||
    path.startsWith('/admin/jobs') ||
    path.startsWith('/admin/audit-archives') ||
    path.startsWith('/admin/presets') ||
    path.startsWith('/admin/config/export') ||
    path.startsWith('/admin/config/import') ||
    path.startsWith('/reports/saved') ||
    /^\/admin\/visitor-types\/[^/]+\/approval-policy$/.test(path);
  if (!isAdmin7) return null;

  const s = load();

  /* ---- approval policies ------------------------------------------------------------- */
  if (path.startsWith('/admin/approval-policies') || path.endsWith('/approval-policy')) {
    if (!has(req, 'config.manage')) return err(403, 'FORBIDDEN', 'Forbidden');

    if (method === 'GET' && path === '/admin/approval-policies') {
      return json(200, { items: s.policies.map((p) => toPolicy(p, s)) });
    }
    if (method === 'POST' && path === '/admin/approval-policies') {
      const parsed = ApprovalPolicyCreateSchema.safeParse(body);
      if (!parsed.success) return invalid(parsed.error.issues);
      if (s.policies.some((p) => p.name.toLowerCase() === parsed.data.name.toLowerCase())) {
        return err(409, 'APPROVAL_POLICY_NAME_TAKEN', 'Name taken');
      }
      const at = nowIso();
      const p: StoredPolicy = {
        id: uid(),
        ...parsed.data,
        isActive: true,
        version: 1,
        updatedAt: at,
        versions: [
          { version: 1, at, changedByName: account.name, definition: parsed.data.definition },
        ],
      };
      s.policies.push(p);
      save(s);
      return json(201, toPolicy(p, s));
    }
    const one = m(/^\/admin\/approval-policies\/([^/]+)(?:\/(status|versions))?$/);
    if (one) {
      const p = s.policies.find((x) => x.id === one[1]);
      if (!p) return err(404, 'APPROVAL_POLICY_NOT_FOUND', 'Not found');
      if (method === 'PUT' && !one[2]) {
        const parsed = ApprovalPolicyCreateSchema.safeParse(body);
        if (!parsed.success) return invalid(parsed.error.issues);
        if (
          s.policies.some(
            (x) => x.id !== p.id && x.name.toLowerCase() === parsed.data.name.toLowerCase(),
          )
        ) {
          return err(409, 'APPROVAL_POLICY_NAME_TAKEN', 'Name taken');
        }
        const same =
          JSON.stringify({ n: p.name, pr: p.priority, f: p.onFinalTimeout, d: p.definition }) ===
          JSON.stringify({
            n: parsed.data.name,
            pr: parsed.data.priority,
            f: parsed.data.onFinalTimeout,
            d: parsed.data.definition,
          });
        if (same) return err(409, 'APPROVAL_POLICY_UNCHANGED', 'Nothing changed');
        const at = nowIso();
        Object.assign(p, parsed.data, { version: p.version + 1, updatedAt: at });
        p.versions.push({
          version: p.version,
          at,
          changedByName: account.name,
          definition: p.definition,
        });
        save(s);
        return json(200, toPolicy(p, s));
      }
      if (method === 'POST' && one[2] === 'status') {
        const parsed = ApprovalPolicyStatusSchema.safeParse(body);
        if (!parsed.success) return invalid(parsed.error.issues);
        p.isActive = parsed.data.isActive;
        save(s);
        return json(200, toPolicy(p, s));
      }
      if (method === 'GET' && one[2] === 'versions') {
        return json(200, { items: [...p.versions].reverse() });
      }
    }
    const link = m(/^\/admin\/visitor-types\/([^/]+)\/approval-policy$/);
    if (link && method === 'PUT') {
      const parsed = VisitorTypePolicyLinkSchema.safeParse(body);
      if (!parsed.success) return invalid(parsed.error.issues);
      const type = loadVisits().types.find((t) => t.id === link[1]);
      if (!type) return err(404, 'VISITOR_TYPE_NOT_FOUND', 'Visitor type not found');
      if (parsed.data.policyId === null) {
        delete s.links[type.id];
      } else {
        const target = s.policies.find((p) => p.id === parsed.data.policyId);
        if (!target) return err(404, 'APPROVAL_POLICY_NOT_FOUND', 'Not found');
        if (!target.isActive) return err(409, 'APPROVAL_POLICY_INACTIVE', 'Policy is inactive');
        s.links[type.id] = target.id;
      }
      save(s);
      return json(200, { id: type.id, approvalPolicyId: s.links[type.id] ?? null });
    }
    return null;
  }

  /* ---- notification rules ------------------------------------------------------------ */
  if (path.startsWith('/admin/notification-rules')) {
    if (!has(req, 'config.manage')) return err(403, 'FORBIDDEN', 'Forbidden');
    if (method === 'GET' && path === '/admin/notification-rules')
      return json(200, { items: s.rules });
    if (method === 'POST' && path === '/admin/notification-rules') {
      const parsed = NotificationRuleUpsertSchema.safeParse(body);
      if (!parsed.success) return invalid(parsed.error.issues);
      if (s.rules.some((r) => r.name.toLowerCase() === parsed.data.name.toLowerCase())) {
        return err(409, 'NOTIFICATION_RULE_NAME_TAKEN', 'Name taken');
      }
      const rule: NotificationRule = {
        id: uid(),
        ...parsed.data,
        definition: parsed.data.definition,
        isActive: true,
        version: 1,
        updatedAt: nowIso(),
      };
      s.rules.push(rule);
      save(s);
      return json(201, rule);
    }
    const one = m(/^\/admin\/notification-rules\/([^/]+)(\/status)?$/);
    if (one) {
      const rule = s.rules.find((r) => r.id === one[1]);
      if (!rule) return err(404, 'NOTIFICATION_RULE_NOT_FOUND', 'Not found');
      if (method === 'PUT' && !one[2]) {
        const parsed = NotificationRuleUpsertSchema.safeParse(body);
        if (!parsed.success) return invalid(parsed.error.issues);
        if (
          s.rules.some(
            (r) => r.id !== rule.id && r.name.toLowerCase() === parsed.data.name.toLowerCase(),
          )
        ) {
          return err(409, 'NOTIFICATION_RULE_NAME_TAKEN', 'Name taken');
        }
        const same =
          JSON.stringify({ n: rule.name, e: rule.event, r: rule.recipient, d: rule.definition }) ===
          JSON.stringify({
            n: parsed.data.name,
            e: parsed.data.event,
            r: parsed.data.recipient,
            d: parsed.data.definition,
          });
        if (same) return err(409, 'NOTIFICATION_RULE_UNCHANGED', 'Nothing changed');
        Object.assign(rule, parsed.data, { version: rule.version + 1, updatedAt: nowIso() });
        save(s);
        return json(200, rule);
      }
      if (method === 'POST' && one[2]) {
        const parsed = NotificationRuleStatusSchema.safeParse(body);
        if (!parsed.success) return invalid(parsed.error.issues);
        rule.isActive = parsed.data.isActive;
        save(s);
        return json(200, rule);
      }
    }
    return null;
  }

  /* ---- templates ---------------------------------------------------------------------- */
  if (path.startsWith('/admin/notification-templates')) {
    if (!has(req, 'config.manage')) return err(403, 'FORBIDDEN', 'Forbidden');
    if (method === 'GET' && path === '/admin/notification-templates')
      return json(200, { items: s.templates });
    if (method === 'PUT' && path === '/admin/notification-templates') {
      const parsed = NotificationTemplateUpsertSchema.safeParse(body);
      if (!parsed.success) return invalid(parsed.error.issues);
      const d = parsed.data;
      const found = s.templates.find(
        (t) => t.event === d.event && t.channel === d.channel && t.locale === d.locale,
      );
      if (found) {
        if (found.title === d.title && found.body === d.body && found.isActive === d.isActive) {
          return err(409, 'NOTIFICATION_TEMPLATE_UNCHANGED', 'Nothing changed');
        }
        Object.assign(found, d, { version: found.version + 1, updatedAt: nowIso() });
        save(s);
        return json(200, found);
      }
      const created: NotificationTemplate = { id: uid(), ...d, version: 1, updatedAt: nowIso() };
      s.templates.push(created);
      save(s);
      return json(200, created);
    }
    const del = m(/^\/admin\/notification-templates\/([^/]+)$/);
    if (del && method === 'DELETE') {
      const before = s.templates.length;
      s.templates = s.templates.filter((t) => t.id !== del[1]);
      if (s.templates.length === before)
        return err(404, 'NOTIFICATION_TEMPLATE_NOT_FOUND', 'Not found');
      save(s);
      return new Response(null, { status: 204 });
    }
    return null;
  }

  /* ---- channels and push readiness ------------------------------------------------------ */
  if (path.startsWith('/admin/channels')) {
    if (!has(req, 'config.manage')) return err(403, 'FORBIDDEN', 'Forbidden');
    if (method === 'GET' && path === '/admin/channels') return json(200, { items: s.channels });
    const one = m(/^\/admin\/channels\/([A-Z_]+)$/);
    if (one && method === 'PUT') {
      const channel = s.channels.find((c) => c.channel === one[1]);
      if (!channel) return err(404, 'NOT_FOUND', 'Unknown channel');
      const parsed = ChannelConfigUpdateSchema.safeParse(body);
      if (!parsed.success) return invalid(parsed.error.issues);
      const { isEnabled, settings, secrets } = parsed.data;
      const hasSecrets =
        secrets === null
          ? false
          : secrets !== undefined
            ? Object.keys(secrets).length > 0
            : channel.hasSecrets;
      if (
        channel.isEnabled === isEnabled &&
        JSON.stringify(channel.settings) === JSON.stringify(settings) &&
        hasSecrets === channel.hasSecrets &&
        secrets === undefined
      ) {
        return err(409, 'CHANNEL_UNCHANGED', 'Nothing changed');
      }
      // The mock cannot deliver on an unavailable channel, like the real server.
      Object.assign(channel, {
        isEnabled: channel.available ? isEnabled : false,
        settings,
        hasSecrets,
        version: channel.version + 1,
      });
      save(s);
      return json(200, channel);
    }
    return null;
  }
  if (path === '/admin/push/readiness') {
    if (!has(req, 'user.manage') && !has(req, 'org.manage'))
      return err(403, 'FORBIDDEN', 'Forbidden');
    const roles = allRoles();
    const items: PushReadiness[] = loadStaff().users.map((u, i) => {
      const devices = i % 3 === 0 ? 0 : (i % 2) + 1;
      return {
        userId: u.id,
        name: u.name,
        employeeCode: u.employeeCode,
        roleCode: roles.find((r) => r.id === u.roleId)?.code ?? 'HOST',
        devices,
        lastOkAt: devices > 0 ? minutesAgo(30 + i * 17) : null,
        ready: devices > 0,
      };
    });
    return json(200, { items });
  }

  /* ---- jobs and archives -------------------------------------------------------------- */
  if (path === '/admin/jobs' && method === 'GET') {
    if (!has(req, 'config.manage') && !has(req, 'audit.view'))
      return err(403, 'FORBIDDEN', 'Forbidden');
    // A queued job "runs" a few seconds later, like the real scheduler tick.
    let touched = false;
    for (const j of s.jobs) {
      if (j.status === 'PENDING' && Date.now() - new Date(j.createdAt).getTime() > 3000) {
        j.status = 'DONE';
        j.completedAt = nowIso();
        j.result = { processed: Math.floor(Math.random() * 20) };
        touched = true;
      }
    }
    if (touched) save(s);
    const type = query.get('type');
    const status = query.get('status');
    const limit = Number(query.get('limit') ?? 50);
    const items = [...s.jobs]
      .sort((a, b) => b.runAt.localeCompare(a.runAt))
      .filter((j) => (!type || j.type === type) && (!status || j.status === status))
      .slice(0, limit);
    return json(200, { items, scheduler: { running: true, pollSeconds: 5 } });
  }
  const run = m(/^\/admin\/jobs\/([A-Z_]+)\/run$/);
  if (run && method === 'POST') {
    if (!has(req, 'config.manage') && !has(req, 'audit.view'))
      return err(403, 'FORBIDDEN', 'Forbidden');
    if (!(MANUAL_JOB_TYPES as readonly string[]).includes(run[1] ?? '')) {
      return err(400, 'VALIDATION_FAILED', 'Validation failed', [
        { path: 'type', message: 'Not a manual job' },
      ]);
    }
    const task: ScheduledTaskItem = {
      id: uid(),
      type: run[1] ?? '',
      status: 'PENDING',
      runAt: nowIso(),
      attempts: 0,
      maxAttempts: 5,
      lastError: null,
      completedAt: null,
      result: null,
      createdAt: nowIso(),
    };
    s.jobs.push(task);
    save(s);
    return json(202, task);
  }
  if (path === '/admin/audit-archives' && method === 'GET') {
    if (!has(req, 'audit.view')) return err(403, 'FORBIDDEN', 'Forbidden');
    return json(200, { items: s.archives });
  }

  /* ---- presets and bundles -------------------------------------------------------------- */
  if (path.startsWith('/admin/presets') || path.startsWith('/admin/config/')) {
    if (!has(req, 'config.manage')) return err(403, 'FORBIDDEN', 'Forbidden');
    if (method === 'GET' && path === '/admin/presets') {
      return json(200, {
        items: CONFIG_PRESETS.map((p) => ({
          code: p.code,
          name: p.name,
          description: p.description,
          visitorTypes: (p.bundle.visitorTypes ?? []).map((v) => v.name),
        })),
      });
    }
    const apply = m(/^\/admin\/presets\/([a-z0-9-]+)\/apply$/);
    if (apply && method === 'POST') {
      const preset = findPreset(apply[1] ?? '');
      if (!preset) return err(404, 'PRESET_NOT_FOUND', 'No such preset');
      const parsed = PresetApplySchema.safeParse(body ?? {});
      if (!parsed.success) return invalid(parsed.error.issues);
      return importBundle(s, preset.bundle, parsed.data.dryRun);
    }
    if (method === 'GET' && path === '/admin/config/export') return json(200, buildExport(s));
    if (method === 'POST' && path === '/admin/config/import') {
      const parsed = BundleImportSchema.safeParse(body);
      if (!parsed.success) return invalid(parsed.error.issues);
      return importBundle(s, parsed.data.bundle, parsed.data.dryRun);
    }
    return null;
  }

  /* ---- saved reports -------------------------------------------------------------------- */
  if (path.startsWith('/reports/saved')) {
    if (!has(req, 'report.view')) return err(403, 'FORBIDDEN', 'Forbidden');
    const admin = has(req, 'config.manage');
    const toReport = (r: StoredReport): SavedReport => {
      const { ownerId, ...rest } = r;
      return { ...rest, canEdit: ownerId === account.id || (r.tenantWide && admin) };
    };
    if (method === 'GET' && path === '/reports/saved') {
      const items = s.reports
        .filter((r) => r.ownerId === account.id || r.isShared || r.tenantWide)
        .map(toReport);
      return json(200, { items });
    }
    if (method === 'POST' && path === '/reports/saved') {
      const parsed = SavedReportUpsertSchema.safeParse(body);
      if (!parsed.success) return invalid(parsed.error.issues);
      if (parsed.data.tenantWide && !admin) return err(403, 'FORBIDDEN', 'Forbidden');
      if (
        s.reports.some(
          (r) =>
            r.ownerId === account.id && r.name.toLowerCase() === parsed.data.name.toLowerCase(),
        )
      ) {
        return err(409, 'SAVED_REPORT_NAME_TAKEN', 'Name taken');
      }
      const created: StoredReport = {
        id: uid(),
        ...parsed.data,
        ownerName: account.name,
        ownerId: account.id,
        updatedAt: nowIso(),
      };
      s.reports.push(created);
      save(s);
      return json(201, toReport(created));
    }
    const one = m(/^\/reports\/saved\/([^/]+)$/);
    if (one) {
      const r = s.reports.find(
        (x) => x.id === one[1] && (x.ownerId === account.id || x.isShared || x.tenantWide),
      );
      if (!r) return err(404, 'SAVED_REPORT_NOT_FOUND', 'Not found');
      if (!toReport(r).canEdit) return err(403, 'SAVED_REPORT_NOT_OWNER', 'Not the owner');
      if (method === 'PUT') {
        const parsed = SavedReportUpsertSchema.safeParse(body);
        if (!parsed.success) return invalid(parsed.error.issues);
        if (parsed.data.tenantWide && !admin) return err(403, 'FORBIDDEN', 'Forbidden');
        if (
          s.reports.some(
            (x) =>
              x.id !== r.id &&
              x.ownerId === r.ownerId &&
              x.name.toLowerCase() === parsed.data.name.toLowerCase(),
          )
        ) {
          return err(409, 'SAVED_REPORT_NAME_TAKEN', 'Name taken');
        }
        Object.assign(r, parsed.data, { updatedAt: nowIso() });
        save(s);
        return json(200, toReport(r));
      }
      if (method === 'DELETE') {
        s.reports = s.reports.filter((x) => x.id !== r.id);
        save(s);
        return new Response(null, { status: 204 });
      }
    }
    return null;
  }

  return null;
}
