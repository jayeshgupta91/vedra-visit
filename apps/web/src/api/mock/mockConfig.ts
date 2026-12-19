/**
 * @file api/mock/mockConfig.ts
 * @module web/api/mock
 *
 * DEV ONLY. A mock of the Config Core and Config Studio API (ADR-032, SYSTEM_DESIGN §8.3,
 * contracts in packages/shared/src/contracts/config.ts, flows.ts, badges.ts, lookups.ts,
 * labels.ts, rules.ts): the config snapshot with ETag, registry settings with scopes and
 * inheritance, history and rollback, the rule tester, forms with draft / publish / versions,
 * check-in flows, badge templates, lookup lists, label overrides and the live-stream ticket.
 *
 * It validates like the real server: values with the registry schema, bodies with the shared Zod
 * schemas, definitions with the same guardrails, and answers with the contract error codes. Every
 * write appends a history row and bumps the config version, and the wrapper in `mockServer.ts`
 * broadcasts `config.changed` so open screens refresh. State lives in localStorage
 * (`eg.mock.config`, demo data only) so two browser windows see the same configuration.
 * Reached only through `mockServer.ts` (DEV).
 */
import {
  BadgeTemplateStatusSchema,
  BadgeTemplateUpsertSchema,
  CONFIG_REGISTRY,
  ConfigResetSchema,
  ConfigRollbackSchema,
  ConfigSetSchema,
  CreateCheckinFlowSchema,
  CreateLookupItemSchema,
  CreateLookupListSchema,
  DEFAULT_BADGE_DEFINITION,
  DEFAULT_CHECKIN_FLOW,
  DEFAULT_ROLE_PERMISSIONS,
  FlowStatusSchema,
  SaveFlowDraftSchema,
  SaveFormDraftSchema,
  SetLabelSchema,
  UpdateLookupItemSchema,
  UpdateLookupListSchema,
  evaluateRule,
  resolveOverride,
  ruleTruthy,
  validateRule,
  RuleTestRequestSchema,
  type BadgeTemplate,
  type CheckinFlow,
  type ConfigAdminItem,
  type ConfigHistoryItem,
  type ConfigOverride,
  type ConfigScopeType,
  type ConfigSnapshot,
  type FormDefinition,
  type FormVersionItem,
  type LabelOverride,
  type LookupList,
  type Permission,
  type RoleCode,
} from '@entrygate/shared';
import { MOCK_TENANT } from './mockData';
import { loadOrg } from './mockOrgStore';
import { addAudit, load as loadVisits, save as saveVisits, type MockRequest } from './mockVisits';

const KEY = 'eg.mock.config';

interface StoredOverride {
  key: string;
  scopeType: ConfigScopeType;
  scopeId: string;
  value: unknown;
  version: number;
  updatedAt: string;
  updatedByName: string;
}

interface MockConfigState {
  version: number;
  overrides: StoredOverride[];
  history: ConfigHistoryItem[];
  flows: CheckinFlow[];
  badges: BadgeTemplate[];
  lookups: LookupList[];
  labels: LabelOverride[];
  formDrafts: Record<
    string,
    { definition: FormDefinition; updatedAt: string; updatedByName: string }
  >;
  /** Superseded form versions per visitor type (the published one is in the visitor type). */
  formVersions: Record<string, FormVersionItem[]>;
}

const uid = (): string =>
  typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `00000000-0000-4000-8000-${Math.floor(Math.random() * 1e12)
        .toString()
        .padStart(12, '0')}`;
const nowIso = (): string => new Date().toISOString();
const json = (status: number, body: unknown, headers: Record<string, string> = {}): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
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

function seedLookups(): LookupList[] {
  const list = (code: string, name: string, items: [string, string][], isSystem: boolean) => {
    const id = uid();
    return {
      id,
      code,
      name,
      description: null,
      isSystem,
      isActive: true,
      itemCount: items.length,
      items: items.map(([c, label], i) => ({
        id: uid(),
        code: c,
        label,
        sortOrder: (i + 1) * 10,
        isActive: true,
        meta: {},
      })),
    } satisfies LookupList;
  };
  return [
    list(
      'PURPOSE',
      'Visit purpose',
      [
        ['MEETING', 'Meeting'],
        ['DELIVERY', 'Delivery'],
        ['INTERVIEW', 'Interview'],
        ['MAINTENANCE', 'Maintenance'],
        ['OTHER', 'Other'],
      ],
      true,
    ),
    list(
      'DEPARTMENT',
      'Departments',
      [
        ['HR', 'Human Resources'],
        ['ENG', 'Engineering'],
        ['FIN', 'Finance'],
      ],
      true,
    ),
    list(
      'ID_TYPE',
      'ID proof types',
      [
        ['AADHAAR', 'Aadhaar'],
        ['PAN', 'PAN card'],
        ['DL', 'Driving licence'],
      ],
      true,
    ),
  ];
}

function seed(): MockConfigState {
  const badgeId = uid();
  return {
    version: 1,
    overrides: [],
    history: [],
    flows: [],
    badges: [
      {
        id: badgeId,
        name: 'Standard badge',
        paper: 'THERMAL_80',
        copies: 1,
        definition: DEFAULT_BADGE_DEFINITION,
        isDefault: true,
        isActive: true,
        version: 1,
        updatedAt: nowIso(),
      },
    ],
    lookups: seedLookups(),
    labels: [],
    formDrafts: {},
    formVersions: {},
  };
}

function load(): MockConfigState {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) return JSON.parse(raw) as MockConfigState;
  } catch {
    // fall through to the seed
  }
  const s = seed();
  save(s);
  return s;
}

function save(s: MockConfigState): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(s));
  } catch {
    // storage full or blocked: the mock just forgets
  }
}

const held = (req: MockRequest): readonly Permission[] =>
  DEFAULT_ROLE_PERMISSIONS[req.account.roleCode as RoleCode] ?? [];

/** Appends a history row; returns it. */
function record(
  s: MockConfigState,
  req: MockRequest,
  h: Pick<ConfigHistoryItem, 'entity' | 'entityId' | 'action'> &
    Partial<Omit<ConfigHistoryItem, 'id' | 'at' | 'version'>>,
): ConfigHistoryItem {
  const version =
    s.history.filter((x) => x.entity === h.entity && x.entityId === h.entityId).length + 1;
  const row: ConfigHistoryItem = {
    configKey: null,
    scopeType: null,
    scopeId: null,
    before: null,
    after: null,
    changedByName: req.account.name,
    reason: null,
    rollbackOfId: null,
    canRollback: false,
    ...h,
    id: uid(),
    version,
    at: nowIso(),
  };
  const encrypted = JSON.stringify(row.after).includes('"encrypted":true');
  row.canRollback =
    ['ConfigEntry', 'LabelOverride', 'CheckinFlow', 'BadgeTemplate'].includes(row.entity) &&
    row.action !== 'DRAFT_SAVED' &&
    !encrypted;
  s.history.unshift(row);
  s.version += 1;
  return row;
}

/** Name of a scope for display. */
function scopeLabel(type: ConfigScopeType, id: string, s: MockConfigState): string {
  const org = loadOrg();
  if (type === 'TENANT') return MOCK_TENANT.name;
  if (type === 'SITE') return org.sites.find((x) => x.id === id)?.name ?? id;
  if (type === 'GATE') {
    for (const site of org.sites) {
      const gate = site.gates.find((g) => g.id === id);
      if (gate) return `${site.name} / ${gate.name}`;
    }
    return id;
  }
  if (type === 'ROLE') return org.roles.find((r) => r.id === id)?.name ?? id;
  void s;
  return loadVisits().types.find((t) => t.id === id)?.name ?? id;
}

/** Does this scope id exist? (404 CONFIG_SCOPE_NOT_FOUND otherwise.) */
function scopeExists(type: ConfigScopeType, id: string): boolean {
  const org = loadOrg();
  switch (type) {
    case 'TENANT':
      return id === MOCK_TENANT.id;
    case 'SITE':
      return org.sites.some((x) => x.id === id);
    case 'GATE':
      return org.sites.some((x) => x.gates.some((g) => g.id === id));
    case 'ROLE':
      return org.roles.some((r) => r.id === id);
    case 'VISITOR_TYPE':
      return loadVisits().types.some((t) => t.id === id);
  }
}

function siteOfGate(gateId: string | null): string | null {
  if (!gateId) return null;
  return loadOrg().sites.find((x) => x.gates.some((g) => g.id === gateId))?.id ?? null;
}

function overridesOf(s: MockConfigState, key: string): ConfigOverride[] {
  return s.overrides
    .filter((o) => o.key === key)
    .map((o) => ({ scopeType: o.scopeType, scopeId: o.scopeId, value: o.value }));
}

function adminItem(
  s: MockConfigState,
  def: (typeof CONFIG_REGISTRY)[number],
  scope: {
    siteId?: string | null;
    gateId?: string | null;
    visitorTypeId?: string | null;
    roleId?: string | null;
  },
): ConfigAdminItem {
  const resolved = resolveOverride(
    overridesOf(s, def.key),
    {
      tenantId: MOCK_TENANT.id,
      siteId: scope.siteId ?? siteOfGate(scope.gateId ?? null),
      gateId: scope.gateId,
      visitorTypeId: scope.visitorTypeId,
      roleId: scope.roleId,
    },
    def.scopes,
    def.default as unknown,
  );
  const show = (value: unknown) =>
    def.sensitive ? { isSet: value !== null && value !== undefined } : { value };
  return {
    key: def.key,
    sensitive: def.sensitive,
    effective: show(resolved.value),
    source: resolved.source === 'DEFAULT' ? 'DEFAULT' : { ...resolved.source },
    overrides: s.overrides
      .filter((o) => o.key === def.key)
      .map((o) => ({
        scopeType: o.scopeType,
        scopeId: o.scopeId,
        scopeLabel: scopeLabel(o.scopeType, o.scopeId, s),
        shown: show(o.value),
        version: o.version,
        updatedAt: o.updatedAt,
        updatedByName: o.updatedByName,
      })),
  };
}

/**
 * The effective value of a registry key for the mock tenant's first site (no gate or role
 * override), for other mock handlers: e.g. "Met host" in mockVisits.ts (ADR-050) follows
 * `visit.hostConfirmsMeeting` as set in the mock Config Studio.
 *
 * @param key - Registry key.
 * @returns The value, or undefined for an unknown key.
 */
export function mockSettingValue(key: string): unknown {
  const def = CONFIG_REGISTRY.find((d) => d.key === key);
  if (!def) return undefined;
  return resolveOverride(
    overridesOf(load(), key),
    {
      tenantId: MOCK_TENANT.id,
      siteId: loadOrg().sites[0]?.id ?? null,
      gateId: null,
      roleId: null,
    },
    def.scopes,
    def.default as unknown,
  ).value;
}

function snapshot(s: MockConfigState, req: MockRequest): ConfigSnapshot {
  const org = loadOrg();
  const gateId = req.headers.get('x-gate-id');
  const siteId = siteOfGate(gateId) ?? org.sites[0]?.id ?? null;
  const roleId = org.roles.find((r) => r.code === req.account.roleCode)?.id ?? null;
  const values: Record<string, unknown> = {};
  for (const def of CONFIG_REGISTRY) {
    if (def.sensitive) continue;
    values[def.key] = resolveOverride(
      overridesOf(s, def.key),
      { tenantId: MOCK_TENANT.id, siteId, gateId, roleId },
      def.scopes,
      def.default as unknown,
    ).value;
  }
  const labels: Record<string, Record<string, string>> = {};
  for (const l of s.labels) (labels[l.locale] ??= {})[l.key] = l.text;
  return {
    version: s.version,
    scope: { siteId, gateId, roleCode: req.account.roleCode },
    values,
    visitorTypeValues: {},
    labels,
    lookups: s.lookups
      .filter((l) => l.isActive)
      .map((l) => ({
        id: l.id,
        code: l.code,
        name: l.name,
        items: (l.items ?? [])
          .filter((i) => i.isActive)
          .sort((a, b) => a.sortOrder - b.sortOrder)
          .map((i) => ({ id: i.id, code: i.code, label: i.label, meta: i.meta })),
      })),
  };
}

/* ------------------------------------------------------------------------------ settings -- */

function handleSettings(req: MockRequest, s: MockConfigState): Response | null {
  const { method, path, query, body } = req;

  if (method === 'GET' && path === '/config/snapshot') {
    const etag = `"v${s.version}-${req.headers.get('x-gate-id') ?? 'none'}-${req.account.id}"`;
    if (req.headers.get('If-None-Match') === etag) {
      return new Response(null, { status: 304, headers: { ETag: etag } });
    }
    return json(200, snapshot(s, req), { ETag: etag, 'Cache-Control': 'private, no-cache' });
  }

  if (method === 'POST' && path === '/events/ticket') {
    return json(200, { ticket: 'mock-ticket', expiresIn: 30 });
  }

  if (!path.startsWith('/admin/config') && !path.startsWith('/admin/rules')) return null;
  if (!held(req).includes('config.manage'))
    return err(403, 'FORBIDDEN', 'You do not have permission');

  if (method === 'POST' && path === '/admin/rules/test') {
    const parsed = RuleTestRequestSchema.safeParse(body);
    if (!parsed.success) return invalid(parsed.error.issues);
    const { rule, context, formKeys, data } = parsed.data;
    const issues = validateRule(rule, { context, formKeys });
    if (issues.length > 0) return json(200, { valid: false, issues, result: null, matches: null });
    try {
      const result = evaluateRule(rule, data);
      return json(200, {
        valid: true,
        issues: [],
        result: result ?? null,
        matches: ruleTruthy(result),
      });
    } catch (e) {
      return json(200, {
        valid: false,
        issues: [{ path: '', code: 'RULE_INVALID', message: (e as Error).message }],
        result: null,
        matches: null,
      });
    }
  }

  if (method === 'GET' && path === '/admin/config') {
    const scope = {
      siteId: query.get('siteId'),
      gateId: query.get('gateId'),
      visitorTypeId: query.get('visitorTypeId'),
      roleId: query.get('roleId'),
    };
    return json(200, {
      version: s.version,
      items: CONFIG_REGISTRY.map((def) => adminItem(s, def, scope)),
    });
  }

  if (method === 'GET' && path === '/admin/config/history') {
    const entity = query.get('entity');
    const entityId = query.get('entityId');
    const key = query.get('key');
    const cursor = query.get('cursor');
    const limit = Number(query.get('limit') ?? 50);
    let rows = s.history.filter(
      (h) =>
        (!entity || h.entity === entity) &&
        (!entityId || h.entityId === entityId) &&
        (!key || h.configKey === key),
    );
    if (cursor) rows = rows.slice(rows.findIndex((h) => h.id === cursor) + 1);
    const items = rows.slice(0, limit);
    return json(200, {
      items,
      nextCursor: rows.length > limit ? (items[items.length - 1]?.id ?? null) : null,
    });
  }

  if (method === 'POST' && path === '/admin/config/rollback') {
    const parsed = ConfigRollbackSchema.safeParse(body);
    if (!parsed.success) return invalid(parsed.error.issues);
    const row = s.history.find((h) => h.id === parsed.data.historyId);
    if (!row) return err(404, 'CONFIG_HISTORY_NOT_FOUND', 'History row not found');
    if (JSON.stringify(row.after).includes('"encrypted":true')) {
      return err(409, 'CONFIG_SECRET_NOT_RESTORABLE', 'Secrets are entered again, not restored');
    }
    if (!row.canRollback)
      return err(400, 'ROLLBACK_NOT_SUPPORTED', 'Not supported', { entity: row.entity });
    const reason = parsed.data.reason;
    let created: ConfigHistoryItem | null = null;
    if (row.entity === 'ConfigEntry' && row.configKey && row.scopeType && row.scopeId) {
      const i = s.overrides.findIndex(
        (o) =>
          o.key === row.configKey && o.scopeType === row.scopeType && o.scopeId === row.scopeId,
      );
      const current = i >= 0 ? s.overrides[i]?.value : null;
      if (JSON.stringify(current ?? null) === JSON.stringify(row.after ?? null)) {
        return err(409, 'CONFIG_UNCHANGED', 'Already the same');
      }
      if (row.after === null) {
        if (i >= 0) s.overrides.splice(i, 1);
      } else if (i >= 0) {
        s.overrides[i] = {
          ...(s.overrides[i] as StoredOverride),
          value: row.after,
          version: (s.overrides[i]?.version ?? 0) + 1,
          updatedAt: nowIso(),
          updatedByName: req.account.name,
        };
      } else {
        s.overrides.push({
          key: row.configKey,
          scopeType: row.scopeType,
          scopeId: row.scopeId,
          value: row.after,
          version: 1,
          updatedAt: nowIso(),
          updatedByName: req.account.name,
        });
      }
      created = record(s, req, {
        entity: 'ConfigEntry',
        entityId: row.entityId,
        action: 'ROLLED_BACK',
        configKey: row.configKey,
        scopeType: row.scopeType,
        scopeId: row.scopeId,
        before: current ?? null,
        after: row.after,
        reason,
        rollbackOfId: row.id,
      });
    } else if (row.entity === 'LabelOverride') {
      const [locale = '', ...rest] = row.entityId.split(':');
      const labelKey = rest.join(':');
      const i = s.labels.findIndex((l) => l.locale === locale && l.key === labelKey);
      const before = i >= 0 ? s.labels[i] : undefined;
      const text = (row.after as { text?: string } | null)?.text;
      if (before?.text === text) return err(409, 'CONFIG_UNCHANGED', 'Already the same');
      if (text === undefined) {
        if (i >= 0) s.labels.splice(i, 1);
      } else if (i >= 0) {
        s.labels[i] = { ...(before as LabelOverride), text, updatedAt: nowIso() };
      } else {
        s.labels.push({
          locale,
          key: labelKey,
          text,
          updatedAt: nowIso(),
          updatedByName: req.account.name,
        });
      }
      created = record(s, req, {
        entity: 'LabelOverride',
        entityId: row.entityId,
        action: 'ROLLED_BACK',
        before: before ? { text: before.text } : null,
        after: row.after,
        reason,
        rollbackOfId: row.id,
      });
    } else if (row.entity === 'CheckinFlow') {
      const flow = s.flows.find((f) => f.id === row.entityId);
      const definition = (row.after as { definition?: CheckinFlow['definition'] } | null)
        ?.definition;
      if (!flow || !definition) return err(404, 'FLOW_NOT_FOUND', 'Flow not found');
      if (JSON.stringify(flow.definition) === JSON.stringify(definition)) {
        return err(409, 'CONFIG_UNCHANGED', 'Already the same');
      }
      const before = flow.definition;
      flow.definition = definition;
      flow.version += 1;
      flow.draftDefinition = null;
      created = record(s, req, {
        entity: 'CheckinFlow',
        entityId: flow.id,
        action: 'ROLLED_BACK',
        before: { definition: before },
        after: { definition },
        reason,
        rollbackOfId: row.id,
      });
    } else if (row.entity === 'BadgeTemplate') {
      const badge = s.badges.find((b) => b.id === row.entityId);
      const after = row.after as Partial<BadgeTemplate> | null;
      if (!badge || !after?.definition) return err(404, 'BADGE_TEMPLATE_NOT_FOUND', 'Not found');
      const before = {
        name: badge.name,
        paper: badge.paper,
        copies: badge.copies,
        definition: badge.definition,
      };
      Object.assign(badge, {
        name: after.name ?? badge.name,
        paper: after.paper ?? badge.paper,
        copies: after.copies ?? badge.copies,
        definition: after.definition,
        version: badge.version + 1,
        updatedAt: nowIso(),
      });
      created = record(s, req, {
        entity: 'BadgeTemplate',
        entityId: badge.id,
        action: 'ROLLED_BACK',
        before,
        after,
        reason,
        rollbackOfId: row.id,
      });
    }
    if (!created)
      return err(400, 'ROLLBACK_NOT_SUPPORTED', 'Not supported', { entity: row.entity });
    addAudit(
      s_visits(),
      {
        action: 'CONFIG.ROLLED_BACK',
        entity: row.entity,
        entityId: row.entityId,
        entityLabel: row.entity,
        changes: null,
        reason,
      },
      req,
    );
    save(s);
    return json(200, { history: created });
  }

  const keyMatch = /^\/admin\/config\/([\w.]+?)(\/reset)?$/.exec(path);
  if (keyMatch && (method === 'PUT' || (method === 'POST' && keyMatch[2]))) {
    const def = CONFIG_REGISTRY.find((d) => d.key === keyMatch[1]);
    if (!def) return err(404, 'CONFIG_KEY_UNKNOWN', 'Unknown setting');
    const isReset = method === 'POST';
    const parsedReset = ConfigResetSchema.safeParse(body);
    const parsedSet = ConfigSetSchema.safeParse(body);
    const parsed = isReset ? parsedReset : parsedSet;
    if (!parsed.success) return invalid(parsed.error.issues);
    const { scopeType } = parsed.data;
    if (!def.scopes.includes(scopeType)) {
      return err(400, 'CONFIG_SCOPE_NOT_ALLOWED', 'Not allowed at this level', {
        allowedScopes: def.scopes,
      });
    }
    const scopeId = scopeType === 'TENANT' ? MOCK_TENANT.id : (parsed.data.scopeId as string);
    if (!scopeExists(scopeType, scopeId))
      return err(404, 'CONFIG_SCOPE_NOT_FOUND', 'Scope not found');
    const i = s.overrides.findIndex(
      (o) => o.key === def.key && o.scopeType === scopeType && o.scopeId === scopeId,
    );
    const before = i >= 0 ? (s.overrides[i]?.value ?? null) : null;
    const reason = parsed.data.reason ?? null;
    if (isReset) {
      if (i < 0) return err(404, 'CONFIG_OVERRIDE_NOT_FOUND', 'No override at this level');
      s.overrides.splice(i, 1);
      record(s, req, {
        entity: 'ConfigEntry',
        entityId: `${def.key}:${scopeType}:${scopeId}`,
        action: 'DELETED',
        configKey: def.key,
        scopeType,
        scopeId,
        before: def.sensitive ? { encrypted: true } : before,
        after: null,
        reason,
      });
      addAudit(
        s_visits(),
        {
          action: 'CONFIG.SETTING_RESET',
          entity: 'ConfigEntry',
          entityId: def.key,
          entityLabel: def.key,
          changes: null,
        },
        req,
      );
    } else {
      const value = parsedSet.success ? parsedSet.data.value : undefined;
      const check = def.schema.safeParse(value);
      if (!check.success) {
        return invalid(
          check.error.issues.map((x) => ({ path: ['value', ...x.path], message: x.message })),
        );
      }
      if (!def.sensitive && i >= 0 && JSON.stringify(before) === JSON.stringify(check.data)) {
        return err(409, 'CONFIG_UNCHANGED', 'Same as the current value');
      }
      const stored: StoredOverride = {
        key: def.key,
        scopeType,
        scopeId,
        value: check.data,
        version: (i >= 0 ? (s.overrides[i]?.version ?? 0) : 0) + 1,
        updatedAt: nowIso(),
        updatedByName: req.account.name,
      };
      if (i >= 0) s.overrides[i] = stored;
      else s.overrides.push(stored);
      record(s, req, {
        entity: 'ConfigEntry',
        entityId: `${def.key}:${scopeType}:${scopeId}`,
        action: i >= 0 ? 'UPDATED' : 'CREATED',
        configKey: def.key,
        scopeType,
        scopeId,
        before: def.sensitive ? (i >= 0 ? { encrypted: true } : null) : i >= 0 ? before : null,
        after: def.sensitive ? { encrypted: true } : check.data,
        reason,
      });
      addAudit(
        s_visits(),
        {
          action: 'CONFIG.SETTING_CHANGED',
          entity: 'ConfigEntry',
          entityId: def.key,
          entityLabel: def.key,
          changes: def.sensitive
            ? { value: '[redacted]' }
            : { value: { from: before, to: check.data } },
        },
        req,
      );
    }
    save(s);
    return json(200, adminItem(s, def, {}));
  }
  return null;
}

/** The visits mock state, whose audit list also receives the CONFIG.* records (saved by the caller of `save`). */
let auditState: ReturnType<typeof loadVisits> | null = null;
function s_visits(): ReturnType<typeof loadVisits> {
  auditState ??= loadVisits();
  return auditState;
}
function flushAudit(): void {
  if (auditState) saveVisits(auditState);
  auditState = null;
}

/* ------------------------------------------------------------------------------- forms -- */

function handleForms(req: MockRequest, s: MockConfigState): Response | null {
  const { method, path, body } = req;
  const m = /^\/admin\/forms\/([\w-]+)(?:\/(draft|publish|versions))?$/.exec(path);
  if (!m) return null;
  const typeId = m[1] as string;
  const sub = m[2];
  const visits = s_visits();
  const type = visits.types.find((t) => t.id === typeId);
  if (!type) return err(404, 'VISITOR_TYPE_NOT_FOUND', 'Visitor type not found');

  const view = () => {
    const draft = s.formDrafts[typeId];
    return {
      visitorTypeId: typeId,
      formId: typeId,
      name: type.name,
      published: {
        versionId: type.form.versionId,
        version: type.form.version,
        definition: type.form.definition,
        publishedAt: nowIso(),
      },
      draft: draft
        ? {
            definition: draft.definition,
            updatedAt: draft.updatedAt,
            updatedByName: draft.updatedByName,
          }
        : null,
    };
  };

  if (method === 'GET' && !sub) return json(200, view());
  if (method === 'PUT' && sub === 'draft') {
    const parsed = SaveFormDraftSchema.safeParse(body);
    if (!parsed.success) return invalid(parsed.error.issues);
    if (JSON.stringify(parsed.data.definition) === JSON.stringify(type.form.definition)) {
      return err(409, 'FORM_UNCHANGED', 'Same as the published version');
    }
    s.formDrafts[typeId] = {
      definition: parsed.data.definition,
      updatedAt: nowIso(),
      updatedByName: req.account.name,
    };
    record(s, req, {
      entity: 'Form',
      entityId: typeId,
      action: 'DRAFT_SAVED',
      after: { fields: parsed.data.definition.fields.length },
    });
    addAudit(
      visits,
      {
        action: 'CONFIG.FORM_DRAFT_SAVED',
        entity: 'Form',
        entityId: typeId,
        entityLabel: type.name,
        changes: null,
      },
      req,
    );
    save(s);
    return json(200, view());
  }
  if (method === 'DELETE' && sub === 'draft') {
    if (!s.formDrafts[typeId]) return err(409, 'FORM_NO_DRAFT', 'There is no draft');
    delete s.formDrafts[typeId];
    addAudit(
      visits,
      {
        action: 'CONFIG.FORM_DRAFT_DISCARDED',
        entity: 'Form',
        entityId: typeId,
        entityLabel: type.name,
        changes: null,
      },
      req,
    );
    save(s);
    return json(200, view());
  }
  if (method === 'POST' && sub === 'publish') {
    const draft = s.formDrafts[typeId];
    if (!draft) return err(409, 'FORM_NO_DRAFT', 'There is no draft');
    (s.formVersions[typeId] ??= []).unshift({
      id: type.form.versionId,
      version: type.form.version,
      definition: type.form.definition,
      createdAt: nowIso(),
      createdByName: null,
      isPublished: false,
    });
    type.form = {
      versionId: uid(),
      version: type.form.version + 1,
      definition: draft.definition,
    };
    delete s.formDrafts[typeId];
    record(s, req, {
      entity: 'Form',
      entityId: typeId,
      action: 'PUBLISHED',
      after: { version: type.form.version },
    });
    addAudit(
      visits,
      {
        action: 'CONFIG.FORM_PUBLISHED',
        entity: 'Form',
        entityId: typeId,
        entityLabel: type.name,
        changes: { version: { from: type.form.version - 1, to: type.form.version } },
      },
      req,
    );
    saveVisits(visits);
    save(s);
    return json(200, view());
  }
  if (method === 'GET' && sub === 'versions') {
    const current: FormVersionItem = {
      id: type.form.versionId,
      version: type.form.version,
      definition: type.form.definition,
      createdAt: nowIso(),
      createdByName: null,
      isPublished: true,
    };
    const older = (s.formVersions[typeId] ?? []).filter((v) => v.version !== current.version);
    return json(200, { items: [current, ...older] });
  }
  return null;
}

/* ------------------------------------------------------------------------------- flows -- */

/** The flow a device runs: most specific active match, else the built-in default. */
function resolveFlow(s: MockConfigState, gateId: string | null, typeId: string | null) {
  const siteId = siteOfGate(gateId);
  const active = s.flows.filter((f) => f.isActive);
  const tiers: ((f: CheckinFlow) => boolean)[] = [
    (f) => !!typeId && f.visitorTypeId === typeId && !!gateId && f.gateId === gateId,
    (f) => !!typeId && f.visitorTypeId === typeId && !!siteId && f.siteId === siteId && !f.gateId,
    (f) => !!typeId && f.visitorTypeId === typeId && !f.siteId && !f.gateId,
    (f) => !f.visitorTypeId && !!gateId && f.gateId === gateId,
    (f) => !f.visitorTypeId && !!siteId && f.siteId === siteId && !f.gateId,
    (f) => !f.visitorTypeId && !f.siteId && !f.gateId,
  ];
  for (const match of tiers) {
    const hit = active.find(match);
    if (hit)
      return { flowId: hit.id, name: hit.name, version: hit.version, definition: hit.definition };
  }
  return { flowId: null, name: 'Default', version: null, definition: DEFAULT_CHECKIN_FLOW };
}

function handleFlows(req: MockRequest, s: MockConfigState): Response | null {
  const { method, path, query, body, headers } = req;
  if (method === 'GET' && path === '/checkin-flow') {
    if (!held(req).includes('visit.checkin'))
      return err(403, 'FORBIDDEN', 'You do not have permission');
    return json(200, resolveFlow(s, headers.get('x-gate-id'), query.get('visitorTypeId')));
  }
  if (!path.startsWith('/admin/checkin-flows')) return null;
  if (!held(req).includes('config.manage'))
    return err(403, 'FORBIDDEN', 'You do not have permission');
  const visits = s_visits();

  if (method === 'GET' && path === '/admin/checkin-flows') return json(200, { items: s.flows });
  if (method === 'POST' && path === '/admin/checkin-flows') {
    const parsed = CreateCheckinFlowSchema.safeParse(body);
    if (!parsed.success) return invalid(parsed.error.issues);
    const b = parsed.data;
    if (b.gateId && siteOfGate(b.gateId) !== b.siteId) {
      return err(400, 'FLOW_SCOPE_INVALID', 'The gate is not at that site');
    }
    const taken = s.flows.find(
      (f) =>
        f.isActive &&
        f.visitorTypeId === b.visitorTypeId &&
        f.siteId === b.siteId &&
        f.gateId === b.gateId,
    );
    if (taken)
      return err(409, 'FLOW_SCOPE_TAKEN', 'Another active flow has this scope', {
        flowId: taken.id,
      });
    const flow: CheckinFlow = {
      id: uid(),
      name: b.name,
      visitorTypeId: b.visitorTypeId,
      siteId: b.siteId,
      gateId: b.gateId,
      definition: b.definition,
      version: 1,
      draftDefinition: null,
      isActive: true,
      publishedAt: nowIso(),
      publishedByName: req.account.name,
    };
    s.flows.push(flow);
    record(s, req, {
      entity: 'CheckinFlow',
      entityId: flow.id,
      action: 'CREATED',
      after: { definition: flow.definition },
    });
    addAudit(
      visits,
      {
        action: 'CONFIG.FLOW_CREATED',
        entity: 'CheckinFlow',
        entityId: flow.id,
        entityLabel: flow.name,
        changes: null,
      },
      req,
    );
    saveVisits(visits);
    save(s);
    return json(201, flow);
  }
  const m = /^\/admin\/checkin-flows\/([\w-]+)\/(draft|publish|status|versions)$/.exec(path);
  if (!m) return null;
  const flow = s.flows.find((f) => f.id === m[1]);
  if (!flow) return err(404, 'FLOW_NOT_FOUND', 'Flow not found');
  const sub = m[2];

  if (method === 'PUT' && sub === 'draft') {
    const parsed = SaveFlowDraftSchema.safeParse(body);
    if (!parsed.success) return invalid(parsed.error.issues);
    if (
      JSON.stringify(parsed.data.definition) === JSON.stringify(flow.definition) &&
      (parsed.data.name ?? flow.name) === flow.name
    ) {
      return err(409, 'FLOW_UNCHANGED', 'Same as the published flow');
    }
    flow.draftDefinition = parsed.data.definition;
    if (parsed.data.name) flow.name = parsed.data.name;
    record(s, req, {
      entity: 'CheckinFlow',
      entityId: flow.id,
      action: 'DRAFT_SAVED',
      after: { definition: parsed.data.definition },
    });
    addAudit(
      visits,
      {
        action: 'CONFIG.FLOW_DRAFT_SAVED',
        entity: 'CheckinFlow',
        entityId: flow.id,
        entityLabel: flow.name,
        changes: null,
      },
      req,
    );
  } else if (method === 'DELETE' && sub === 'draft') {
    if (!flow.draftDefinition) return err(409, 'FLOW_NO_DRAFT', 'There is no draft');
    flow.draftDefinition = null;
    addAudit(
      visits,
      {
        action: 'CONFIG.FLOW_DRAFT_DISCARDED',
        entity: 'CheckinFlow',
        entityId: flow.id,
        entityLabel: flow.name,
        changes: null,
      },
      req,
    );
  } else if (method === 'POST' && sub === 'publish') {
    if (!flow.draftDefinition) return err(409, 'FLOW_NO_DRAFT', 'There is no draft');
    const before = flow.definition;
    flow.definition = flow.draftDefinition;
    flow.draftDefinition = null;
    flow.version += 1;
    flow.publishedAt = nowIso();
    flow.publishedByName = req.account.name;
    record(s, req, {
      entity: 'CheckinFlow',
      entityId: flow.id,
      action: 'PUBLISHED',
      before: { definition: before },
      after: { definition: flow.definition },
    });
    addAudit(
      visits,
      {
        action: 'CONFIG.FLOW_PUBLISHED',
        entity: 'CheckinFlow',
        entityId: flow.id,
        entityLabel: flow.name,
        changes: { version: { from: flow.version - 1, to: flow.version } },
      },
      req,
    );
  } else if (method === 'POST' && sub === 'status') {
    const parsed = FlowStatusSchema.safeParse(body);
    if (!parsed.success) return invalid(parsed.error.issues);
    if (parsed.data.isActive === flow.isActive)
      return err(409, 'FLOW_UNCHANGED', 'Already in that state');
    if (parsed.data.isActive) {
      const taken = s.flows.find(
        (f) =>
          f.id !== flow.id &&
          f.isActive &&
          f.visitorTypeId === flow.visitorTypeId &&
          f.siteId === flow.siteId &&
          f.gateId === flow.gateId,
      );
      if (taken)
        return err(409, 'FLOW_SCOPE_TAKEN', 'Another active flow has this scope', {
          flowId: taken.id,
        });
    }
    flow.isActive = parsed.data.isActive;
    addAudit(
      visits,
      {
        action: flow.isActive ? 'CONFIG.FLOW_ACTIVATED' : 'CONFIG.FLOW_DEACTIVATED',
        entity: 'CheckinFlow',
        entityId: flow.id,
        entityLabel: flow.name,
        changes: null,
      },
      req,
    );
  } else if (method === 'GET' && sub === 'versions') {
    const rows = s.history.filter(
      (h) =>
        h.entity === 'CheckinFlow' &&
        h.entityId === flow.id &&
        ['CREATED', 'PUBLISHED', 'ROLLED_BACK'].includes(h.action),
    );
    return json(200, {
      items: rows.map((h, i) => ({
        version: flow.version - i,
        definition: (h.after as { definition: CheckinFlow['definition'] }).definition,
        publishedAt: h.at,
        publishedByName: h.changedByName,
        isCurrent: i === 0,
      })),
    });
  } else return null;
  saveVisits(visits);
  save(s);
  return json(200, flow);
}

/* ------------------------------------------------------------------------------ badges -- */

function handleBadges(req: MockRequest, s: MockConfigState): Response | null {
  const { method, path, query, body } = req;
  if (method === 'GET' && path === '/badge-template') {
    const canSee = held(req).includes('visit.checkin') || held(req).includes('visit.view');
    if (!canSee) return err(403, 'FORBIDDEN', 'You do not have permission');
    const t = s.badges.find((b) => b.isDefault && b.isActive);
    void query;
    return json(
      200,
      t
        ? {
            id: t.id,
            name: t.name,
            paper: t.paper,
            copies: t.copies,
            definition: t.definition,
            version: t.version,
          }
        : {
            id: null,
            name: 'Built-in',
            paper: 'THERMAL_80',
            copies: 1,
            definition: DEFAULT_BADGE_DEFINITION,
            version: null,
          },
    );
  }
  if (!path.startsWith('/admin/badge-templates')) return null;
  if (!held(req).includes('config.manage'))
    return err(403, 'FORBIDDEN', 'You do not have permission');
  const visits = s_visits();

  if (method === 'GET' && path === '/admin/badge-templates') return json(200, { items: s.badges });
  if (method === 'POST' && path === '/admin/badge-templates') {
    const parsed = BadgeTemplateUpsertSchema.safeParse(body);
    if (!parsed.success) return invalid(parsed.error.issues);
    if (s.badges.some((b) => b.name.toLowerCase() === parsed.data.name.toLowerCase())) {
      return err(409, 'BADGE_TEMPLATE_NAME_TAKEN', 'That name is taken');
    }
    const badge: BadgeTemplate = {
      id: uid(),
      ...parsed.data,
      isDefault: s.badges.length === 0,
      isActive: true,
      version: 1,
      updatedAt: nowIso(),
    };
    s.badges.push(badge);
    record(s, req, {
      entity: 'BadgeTemplate',
      entityId: badge.id,
      action: 'CREATED',
      after: parsed.data,
    });
    addAudit(
      visits,
      {
        action: 'CONFIG.BADGE_TEMPLATE_CREATED',
        entity: 'BadgeTemplate',
        entityId: badge.id,
        entityLabel: badge.name,
        changes: null,
      },
      req,
    );
    saveVisits(visits);
    save(s);
    return json(201, badge);
  }
  const m = /^\/admin\/badge-templates\/([\w-]+)(?:\/(default|status))?$/.exec(path);
  if (!m) return null;
  const badge = s.badges.find((b) => b.id === m[1]);
  if (!badge) return err(404, 'BADGE_TEMPLATE_NOT_FOUND', 'Template not found');
  if (method === 'PUT' && !m[2]) {
    const parsed = BadgeTemplateUpsertSchema.safeParse(body);
    if (!parsed.success) return invalid(parsed.error.issues);
    if (
      s.badges.some(
        (b) => b.id !== badge.id && b.name.toLowerCase() === parsed.data.name.toLowerCase(),
      )
    ) {
      return err(409, 'BADGE_TEMPLATE_NAME_TAKEN', 'That name is taken');
    }
    const before = {
      name: badge.name,
      paper: badge.paper,
      copies: badge.copies,
      definition: badge.definition,
    };
    if (JSON.stringify(before) === JSON.stringify(parsed.data)) {
      return err(409, 'BADGE_TEMPLATE_UNCHANGED', 'Nothing changed');
    }
    Object.assign(badge, parsed.data, { version: badge.version + 1, updatedAt: nowIso() });
    record(s, req, {
      entity: 'BadgeTemplate',
      entityId: badge.id,
      action: 'UPDATED',
      before,
      after: parsed.data,
    });
    addAudit(
      visits,
      {
        action: 'CONFIG.BADGE_TEMPLATE_UPDATED',
        entity: 'BadgeTemplate',
        entityId: badge.id,
        entityLabel: badge.name,
        changes: null,
      },
      req,
    );
  } else if (method === 'POST' && m[2] === 'default') {
    if (!badge.isActive) return err(409, 'BADGE_TEMPLATE_INACTIVE', 'Inactive');
    s.badges.forEach((b) => (b.isDefault = b.id === badge.id));
    addAudit(
      visits,
      {
        action: 'CONFIG.BADGE_TEMPLATE_DEFAULT_CHANGED',
        entity: 'BadgeTemplate',
        entityId: badge.id,
        entityLabel: badge.name,
        changes: null,
      },
      req,
    );
    s.version += 1;
  } else if (method === 'POST' && m[2] === 'status') {
    const parsed = BadgeTemplateStatusSchema.safeParse(body);
    if (!parsed.success) return invalid(parsed.error.issues);
    if (!parsed.data.isActive && badge.isDefault) {
      return err(409, 'BADGE_TEMPLATE_IS_DEFAULT', 'The default template stays active');
    }
    badge.isActive = parsed.data.isActive;
    addAudit(
      visits,
      {
        action: badge.isActive
          ? 'CONFIG.BADGE_TEMPLATE_ACTIVATED'
          : 'CONFIG.BADGE_TEMPLATE_DEACTIVATED',
        entity: 'BadgeTemplate',
        entityId: badge.id,
        entityLabel: badge.name,
        changes: null,
      },
      req,
    );
    s.version += 1;
  } else return null;
  saveVisits(visits);
  save(s);
  return json(200, badge);
}

/* ----------------------------------------------------------------------------- lookups -- */

const withCount = (l: LookupList): LookupList => ({ ...l, itemCount: l.items?.length ?? 0 });

function handleLookups(req: MockRequest, s: MockConfigState): Response | null {
  const { method, path, body } = req;
  if (!path.startsWith('/admin/lookups')) return null;
  if (!held(req).includes('config.manage'))
    return err(403, 'FORBIDDEN', 'You do not have permission');
  const visits = s_visits();

  if (method === 'GET' && path === '/admin/lookups') {
    return json(200, { items: s.lookups.map((l) => ({ ...withCount(l), items: undefined })) });
  }
  if (method === 'POST' && path === '/admin/lookups') {
    const parsed = CreateLookupListSchema.safeParse(body);
    if (!parsed.success) return invalid(parsed.error.issues);
    if (s.lookups.some((l) => l.code === parsed.data.code))
      return err(409, 'LOOKUP_CODE_TAKEN', 'Code taken');
    const list: LookupList = {
      id: uid(),
      ...parsed.data,
      isSystem: false,
      isActive: true,
      itemCount: 0,
      items: [],
    };
    s.lookups.push(list);
    record(s, req, {
      entity: 'LookupList',
      entityId: list.id,
      action: 'CREATED',
      after: { code: list.code, name: list.name },
    });
    addAudit(
      visits,
      {
        action: 'CONFIG.LOOKUP_LIST_CREATED',
        entity: 'LookupList',
        entityId: list.id,
        entityLabel: list.name,
        changes: null,
      },
      req,
    );
    saveVisits(visits);
    save(s);
    return json(201, withCount(list));
  }
  const m = /^\/admin\/lookups\/([\w-]+)(?:\/items(?:\/([\w-]+))?)?$/.exec(path);
  if (!m) return null;
  const list = s.lookups.find((l) => l.id === m[1]);
  if (!list) return err(404, 'LOOKUP_NOT_FOUND', 'List not found');
  const isItems = path.includes('/items');
  const items = (list.items ??= []);

  if (method === 'GET' && !isItems) return json(200, withCount(list));
  if (method === 'PUT' && !isItems) {
    const parsed = UpdateLookupListSchema.safeParse(body);
    if (!parsed.success) return invalid(parsed.error.issues);
    if (list.isSystem && !parsed.data.isActive)
      return err(409, 'LOOKUP_IS_SYSTEM', 'A system list stays active');
    if (
      parsed.data.name === list.name &&
      parsed.data.description === list.description &&
      parsed.data.isActive === list.isActive
    ) {
      return err(409, 'LOOKUP_UNCHANGED', 'Nothing changed');
    }
    Object.assign(list, parsed.data);
    record(s, req, {
      entity: 'LookupList',
      entityId: list.id,
      action: 'UPDATED',
      after: parsed.data,
    });
    addAudit(
      visits,
      {
        action: 'CONFIG.LOOKUP_LIST_UPDATED',
        entity: 'LookupList',
        entityId: list.id,
        entityLabel: list.name,
        changes: null,
      },
      req,
    );
  } else if (method === 'POST' && isItems) {
    const parsed = CreateLookupItemSchema.safeParse(body);
    if (!parsed.success) return invalid(parsed.error.issues);
    if (items.some((i) => i.code === parsed.data.code))
      return err(409, 'LOOKUP_ITEM_CODE_TAKEN', 'Code taken');
    items.push({ id: uid(), ...parsed.data, isActive: true });
    record(s, req, {
      entity: 'LookupItem',
      entityId: list.id,
      action: 'CREATED',
      after: { code: parsed.data.code },
    });
    addAudit(
      visits,
      {
        action: 'CONFIG.LOOKUP_ITEM_CREATED',
        entity: 'LookupItem',
        entityId: list.id,
        entityLabel: parsed.data.label,
        changes: null,
      },
      req,
    );
  } else if (method === 'PUT' && isItems && m[2]) {
    const item = items.find((i) => i.id === m[2]);
    if (!item) return err(404, 'LOOKUP_ITEM_NOT_FOUND', 'Item not found');
    const parsed = UpdateLookupItemSchema.safeParse(body);
    if (!parsed.success) return invalid(parsed.error.issues);
    if (JSON.stringify({ ...item, ...parsed.data }) === JSON.stringify(item)) {
      return err(409, 'LOOKUP_UNCHANGED', 'Nothing changed');
    }
    Object.assign(item, parsed.data);
    record(s, req, {
      entity: 'LookupItem',
      entityId: list.id,
      action: 'UPDATED',
      after: { code: item.code },
    });
    addAudit(
      visits,
      {
        action: 'CONFIG.LOOKUP_ITEM_UPDATED',
        entity: 'LookupItem',
        entityId: list.id,
        entityLabel: item.label,
        changes: null,
      },
      req,
    );
  } else return null;
  saveVisits(visits);
  save(s);
  return json(200, withCount(list));
}

/* ------------------------------------------------------------------------------ labels -- */

function handleLabels(req: MockRequest, s: MockConfigState): Response | null {
  const { method, path, query, body } = req;
  if (!path.startsWith('/admin/labels')) return null;
  if (!held(req).includes('config.manage'))
    return err(403, 'FORBIDDEN', 'You do not have permission');
  const visits = s_visits();

  if (method === 'GET' && path === '/admin/labels') {
    const locale = query.get('locale');
    return json(200, { items: s.labels.filter((l) => !locale || l.locale === locale) });
  }
  if (method === 'PUT' && path === '/admin/labels') {
    const parsed = SetLabelSchema.safeParse(body);
    if (!parsed.success) return invalid(parsed.error.issues);
    const { locale, key, text } = parsed.data;
    const i = s.labels.findIndex((l) => l.locale === locale && l.key === key);
    if (i >= 0 && s.labels[i]?.text === text) return err(409, 'LABEL_UNCHANGED', 'Same text');
    const row: LabelOverride = {
      locale,
      key,
      text,
      updatedAt: nowIso(),
      updatedByName: req.account.name,
    };
    const before = i >= 0 ? { text: s.labels[i]?.text } : null;
    if (i >= 0) s.labels[i] = row;
    else s.labels.push(row);
    record(s, req, {
      entity: 'LabelOverride',
      entityId: `${locale}:${key}`,
      action: i >= 0 ? 'UPDATED' : 'CREATED',
      before,
      after: { text },
    });
    addAudit(
      visits,
      {
        action: 'CONFIG.LABEL_SET',
        entity: 'LabelOverride',
        entityId: `${locale}:${key}`,
        entityLabel: key,
        changes: null,
      },
      req,
    );
    saveVisits(visits);
    save(s);
    return json(200, row);
  }
  const m = /^\/admin\/labels\/([\w-]+)\/([\w.]+)$/.exec(path);
  if (method === 'DELETE' && m) {
    const i = s.labels.findIndex((l) => l.locale === m[1] && l.key === m[2]);
    if (i < 0) return err(404, 'LABEL_NOT_FOUND', 'No override for this label');
    const before = { text: s.labels[i]?.text };
    s.labels.splice(i, 1);
    record(s, req, {
      entity: 'LabelOverride',
      entityId: `${m[1]}:${m[2]}`,
      action: 'DELETED',
      before,
      after: null,
    });
    addAudit(
      visits,
      {
        action: 'CONFIG.LABEL_RESET',
        entity: 'LabelOverride',
        entityId: `${m[1]}:${m[2]}`,
        entityLabel: m[2] ?? null,
        changes: null,
      },
      req,
    );
    saveVisits(visits);
    save(s);
    return new Response(null, { status: 204 });
  }
  return null;
}

/**
 * Handles one Config Core / Config Studio request.
 *
 * @param req - The request with the signed-in mock account.
 * @returns A Response, or `null` when the path is not part of this mock.
 */
export function handleConfigApi(req: MockRequest): Response | null {
  const s = load();
  auditState = null;
  const response =
    handleSettings(req, s) ??
    handleForms(req, s) ??
    handleFlows(req, s) ??
    handleBadges(req, s) ??
    handleLookups(req, s) ??
    handleLabels(req, s);
  flushAudit();
  return response;
}
