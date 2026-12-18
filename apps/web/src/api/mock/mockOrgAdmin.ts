/**
 * @file api/mock/mockOrgAdmin.ts
 * @module web/api/mock
 *
 * DEV ONLY. Mock of the organisation set-up API (packages/shared/src/contracts/org-admin.ts,
 * ADR-027): the sites & gates tree, roles & permissions and the users CSV import (ADR-041). Like the real
 * API it checks the caller's permission (403), validates bodies with the SAME shared Zod schemas,
 * applies the business rules (SITE_HAS_ACTIVE_VISITS, LAST_ACTIVE_SITE, LAST_ACTIVE_GATE,
 * ROLE_LOCKED, ROLE_IN_USE, CANNOT_GRANT_PERMISSION, ...) and writes an audit record per change
 * (codes and flags only, no personal data). Counts come from the other mocks' state: hosts from
 * `mockAdminUsers`, visitors inside from `mockVisits`. It also answers the guard's `GET /gates`
 * from the site tree, so a gate added or switched off here shows at the gate. Imported rows become users who receive visitors (role HOST, no password). Reached only through `mockServer.ts` (DEV).
 */
import {
  CreateGateSchema,
  CreateRoleSchema,
  CreateSiteSchema,
  DEFAULT_ROLE_PERMISSIONS,
  EmployeeImportRequestSchema,
  EmployeeImportRowSchema,
  PERMISSIONS,
  SetActiveSchema,
  UpdateGateSchema,
  UpdateRoleSchema,
  UpdateSiteSchema,
  isPermission,
  type EmployeeImportResult,
  type EmployeeImportRowResult,
  type Permission,
  type RoleAdmin,
  type RoleCode,
  type SiteAdmin,
} from '@entrygate/shared';
import { load as loadUsers, save as saveUsers, type MockUser } from './mockAdminUsers';
import { activeGates, loadOrg, saveOrg, type OrgRole, type OrgSite } from './mockOrgStore';
import { addAudit, load as loadVisits, save as saveVisits, type MockRequest } from './mockVisits';

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const err = (status: number, code: string, message: string) => json(status, { code, message });
const forbidden = () => err(403, 'FORBIDDEN', 'You do not have permission');

/** 400 VALIDATION_FAILED with the Zod issues (same shape as the real API). */
const invalid = (issues: readonly { path: readonly PropertyKey[]; message: string }[]) =>
  json(400, {
    code: 'VALIDATION_FAILED',
    message: 'Validation failed',
    details: issues.map((i) => ({ path: i.path.map(String).join('.'), message: i.message })),
  });

const held = (req: MockRequest): readonly Permission[] =>
  DEFAULT_ROLE_PERMISSIONS[req.account.roleCode as RoleCode] ?? [];
const can = (req: MockRequest, permission: Permission) => held(req).includes(permission);

const uuid = () =>
  `00000000-0000-4000-8000-${String(Math.floor(Math.random() * 1e12)).padStart(12, '0')}`;

/** True when the browser knows `zone` (the real API checks the IANA database). */
function validZone(zone: string): boolean {
  try {
    new Intl.DateTimeFormat('en', { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

/** Writes one audit record into the visits mock's audit log. */
function audit(
  req: MockRequest,
  action: string,
  entity: string,
  entityId: string,
  entityLabel: string,
  changes: Record<string, unknown>,
): void {
  const s = loadVisits();
  addAudit(s, { action, entity, entityId, entityLabel, changes }, req);
  saveVisits(s);
}

/* --------------------------------------------------------------------------- sites & gates -- */

function toSite(site: OrgSite): SiteAdmin {
  const users = loadUsers().users;
  const visits = loadVisits().visits;
  const first = loadOrg().sites[0];
  const gateIds = new Set(site.gates.map((g) => g.id));
  const inside = visits.filter((v) => {
    if (v.status !== 'PENDING_APPROVAL' && v.status !== 'CHECKED_IN') return false;
    // The mock visits do not carry a site: attribute by entry gate, unknown gates to the first site.
    if (v.gateInId && gateIds.has(v.gateInId)) return true;
    return (
      site.id === first?.id &&
      !loadOrg().sites.some((s) => s.gates.some((g) => g.id === v.gateInId))
    );
  });
  return {
    id: site.id,
    code: site.code,
    name: site.name,
    address: site.address,
    timezone: site.timezone,
    isActive: site.isActive,
    gates: site.gates.map((g) => ({ ...g, siteId: site.id })),
    employeeCount: users.filter((u) => u.receivesVisitors && u.isActive && u.homeSiteId === site.id)
      .length,
    activeVisitCount: inside.length,
    createdAt: site.createdAt,
  };
}

function handleSites(req: MockRequest): Response | null {
  const { method, path, body } = req;
  const isGatePath = /^\/admin\/gates\/[\w-]+(\/status)?$/.test(path);
  const isSitePath =
    path === '/admin/sites/tree' ||
    (method !== 'GET' && /^\/admin\/sites(\/[\w-]+(\/(status|gates))?)?$/.test(path));
  if (!isGatePath && !isSitePath) return null;
  if (!can(req, 'org.manage')) return forbidden();
  const org = loadOrg();

  if (method === 'GET' && path === '/admin/sites/tree') {
    return json(200, { items: org.sites.map(toSite) });
  }

  if (method === 'POST' && path === '/admin/sites') {
    const parsed = CreateSiteSchema.safeParse(body);
    if (!parsed.success) return invalid(parsed.error.issues);
    const v = parsed.data;
    if (!validZone(v.timezone)) return err(400, 'INVALID_TIMEZONE', 'Unknown timezone');
    if (org.sites.some((s) => s.code === v.code)) {
      return err(409, 'SITE_CODE_TAKEN', 'Site code already used');
    }
    const site: OrgSite = {
      id: uuid(),
      code: v.code,
      name: v.name,
      address: v.address ?? null,
      timezone: v.timezone,
      isActive: true,
      createdAt: new Date().toISOString(),
      gates: [],
    };
    org.sites.push(site);
    saveOrg(org);
    audit(req, 'ADMIN.SITE_CREATED', 'site', site.id, `Site ${site.code}`, {
      code: site.code,
      timezone: site.timezone,
    });
    return json(201, toSite(site));
  }

  const siteMatch = /^\/admin\/sites\/([\w-]+)(?:\/(status|gates))?$/.exec(path);
  if (siteMatch) {
    const site = org.sites.find((s) => s.id === siteMatch[1]);
    if (!site) return err(404, 'NOT_FOUND', 'Site not found');
    const sub = siteMatch[2];

    if (method === 'PUT' && !sub) {
      const parsed = UpdateSiteSchema.safeParse(body);
      if (!parsed.success) return invalid(parsed.error.issues);
      if (!validZone(parsed.data.timezone)) {
        return err(400, 'INVALID_TIMEZONE', 'Unknown timezone');
      }
      Object.assign(site, {
        name: parsed.data.name,
        address: parsed.data.address ?? null,
        timezone: parsed.data.timezone,
      });
      saveOrg(org);
      audit(req, 'ADMIN.SITE_UPDATED', 'site', site.id, `Site ${site.code}`, {
        fields: ['name', 'address', 'timezone'],
      });
      return json(200, toSite(site));
    }

    if (method === 'POST' && sub === 'status') {
      const parsed = SetActiveSchema.safeParse(body);
      if (!parsed.success) return invalid(parsed.error.issues);
      if (!parsed.data.isActive) {
        if (toSite(site).activeVisitCount > 0) {
          return err(409, 'SITE_HAS_ACTIVE_VISITS', 'Visitors are still inside this site');
        }
        if (org.sites.filter((s) => s.isActive).length <= 1 && site.isActive) {
          return err(409, 'LAST_ACTIVE_SITE', 'This is the last active site');
        }
      }
      site.isActive = parsed.data.isActive;
      saveOrg(org);
      audit(
        req,
        site.isActive ? 'ADMIN.SITE_ACTIVATED' : 'ADMIN.SITE_DEACTIVATED',
        'site',
        site.id,
        `Site ${site.code}`,
        { isActive: site.isActive },
      );
      return json(200, toSite(site));
    }

    if (method === 'POST' && sub === 'gates') {
      const parsed = CreateGateSchema.safeParse(body);
      if (!parsed.success) return invalid(parsed.error.issues);
      if (org.sites.some((s) => s.gates.some((g) => g.code === parsed.data.code))) {
        return err(409, 'GATE_CODE_TAKEN', 'Gate code already used');
      }
      const gate = {
        id: uuid(),
        code: parsed.data.code,
        name: parsed.data.name,
        isActive: true,
        createdAt: new Date().toISOString(),
      };
      site.gates.push(gate);
      saveOrg(org);
      audit(req, 'ADMIN.GATE_CREATED', 'gate', gate.id, `Gate ${gate.code}`, {
        code: gate.code,
        siteCode: site.code,
      });
      return json(201, { ...gate, siteId: site.id });
    }
    return null;
  }

  const gateMatch = /^\/admin\/gates\/([\w-]+)(?:\/(status))?$/.exec(path);
  if (gateMatch) {
    const site = org.sites.find((s) => s.gates.some((g) => g.id === gateMatch[1]));
    const gate = site?.gates.find((g) => g.id === gateMatch[1]);
    if (!site || !gate) return err(404, 'NOT_FOUND', 'Gate not found');

    if (method === 'PUT' && !gateMatch[2]) {
      const parsed = UpdateGateSchema.safeParse(body);
      if (!parsed.success) return invalid(parsed.error.issues);
      gate.name = parsed.data.name;
      saveOrg(org);
      audit(req, 'ADMIN.GATE_UPDATED', 'gate', gate.id, `Gate ${gate.code}`, { fields: ['name'] });
      return json(200, { ...gate, siteId: site.id });
    }

    if (method === 'POST' && gateMatch[2] === 'status') {
      const parsed = SetActiveSchema.safeParse(body);
      if (!parsed.success) return invalid(parsed.error.issues);
      if (
        !parsed.data.isActive &&
        site.isActive &&
        gate.isActive &&
        site.gates.filter((g) => g.isActive).length <= 1
      ) {
        return err(409, 'LAST_ACTIVE_GATE', 'This is the last active gate of an active site');
      }
      gate.isActive = parsed.data.isActive;
      saveOrg(org);
      audit(
        req,
        gate.isActive ? 'ADMIN.GATE_ACTIVATED' : 'ADMIN.GATE_DEACTIVATED',
        'gate',
        gate.id,
        `Gate ${gate.code}`,
        { isActive: gate.isActive },
      );
      return json(200, { ...gate, siteId: site.id });
    }
  }
  return null;
}

/* ---------------------------------------------------------------- roles & permissions -- */

function toRole(role: OrgRole): RoleAdmin {
  return { ...role, userCount: loadUsers().users.filter((u) => u.roleId === role.id).length };
}

function handleRoles(req: MockRequest): Response | null {
  const { method, path, body } = req;
  const idMatch = /^\/admin\/roles\/([\w-]+)$/.exec(path);
  const isRolePath =
    path === '/admin/permissions' ||
    path === '/admin/roles/all' ||
    (method !== 'GET' && (path === '/admin/roles' || idMatch !== null));
  if (!isRolePath) return null;
  if (!can(req, 'user.manage')) return forbidden();

  if (method === 'GET' && path === '/admin/permissions') {
    return json(
      200,
      PERMISSIONS.map(({ code, group, label, description }) => ({
        code,
        group,
        label,
        description,
      })),
    );
  }
  const org = loadOrg();
  if (method === 'GET' && path === '/admin/roles/all') {
    return json(200, { items: org.roles.map(toRole) });
  }

  /** The permissions the caller tries to add that they do not hold themselves. */
  const unknownOf = (perms: readonly string[]) => perms.filter((p) => !isPermission(p));
  const notHeld = (perms: readonly string[], current: readonly string[]) =>
    perms.filter((p) => !current.includes(p) && !held(req).includes(p as Permission));

  if (method === 'POST' && path === '/admin/roles') {
    const parsed = CreateRoleSchema.safeParse(body);
    if (!parsed.success) return invalid(parsed.error.issues);
    const v = parsed.data;
    if (unknownOf(v.permissions).length > 0) {
      return err(400, 'UNKNOWN_PERMISSION', 'Unknown permission');
    }
    if (org.roles.some((r) => r.code === v.code)) {
      return err(409, 'ROLE_CODE_TAKEN', 'Role code already used');
    }
    if (notHeld(v.permissions, []).length > 0) {
      return err(403, 'CANNOT_GRANT_PERMISSION', 'You cannot grant a permission you do not have');
    }
    const role: OrgRole = {
      id: uuid(),
      code: v.code,
      name: v.name,
      description: v.description ?? null,
      isSystem: false,
      isLocked: false,
      permissions: [...new Set(v.permissions)],
    };
    org.roles.push(role);
    saveOrg(org);
    audit(req, 'ADMIN.ROLE_CREATED', 'role', role.id, `Role ${role.code}`, {
      code: role.code,
      permissionsAdded: role.permissions,
    });
    return json(201, toRole(role));
  }

  if (idMatch) {
    const role = org.roles.find((r) => r.id === idMatch[1]);
    if (!role) return err(404, 'NOT_FOUND', 'Role not found');

    if (method === 'PUT') {
      const parsed = UpdateRoleSchema.safeParse(body);
      if (!parsed.success) return invalid(parsed.error.issues);
      const v = parsed.data;
      if (role.isLocked) return err(409, 'ROLE_LOCKED', 'This role cannot be edited');
      if (unknownOf(v.permissions).length > 0) {
        return err(400, 'UNKNOWN_PERMISSION', 'Unknown permission');
      }
      if (notHeld(v.permissions, role.permissions).length > 0) {
        return err(403, 'CANNOT_GRANT_PERMISSION', 'You cannot grant a permission you do not have');
      }
      const next = [...new Set(v.permissions)];
      const added = next.filter((p) => !role.permissions.includes(p));
      const removed = role.permissions.filter((p) => !next.includes(p));
      Object.assign(role, {
        name: v.name,
        description: v.description ?? null,
        permissions: next,
      });
      saveOrg(org);
      audit(req, 'ADMIN.ROLE_UPDATED', 'role', role.id, `Role ${role.code}`, {
        permissionsAdded: added,
        permissionsRemoved: removed,
      });
      return json(200, toRole(role));
    }

    if (method === 'DELETE') {
      if (role.isSystem) return err(409, 'ROLE_IS_SYSTEM', 'System roles cannot be deleted');
      if (toRole(role).userCount > 0) {
        return err(409, 'ROLE_IN_USE', 'People still have this role');
      }
      org.roles = org.roles.filter((r) => r.id !== role.id);
      saveOrg(org);
      audit(req, 'ADMIN.ROLE_DELETED', 'role', role.id, `Role ${role.code}`, { code: role.code });
      return new Response(null, { status: 204 });
    }
  }
  return null;
}

/* --------------------------------------------------------------------------- CSV import -- */

function handleImport(req: MockRequest): Response | null {
  if (req.method !== 'POST' || req.path !== '/admin/employees/import') return null;
  if (!can(req, 'user.manage')) return forbidden();
  const parsedReq = EmployeeImportRequestSchema.safeParse(req.body);
  if (!parsedReq.success) {
    const tooMany = parsedReq.error.issues.some(
      (i) => i.path[0] === 'rows' && i.code === 'too_big',
    );
    return tooMany
      ? err(400, 'IMPORT_TOO_LARGE', 'Too many rows')
      : invalid(parsedReq.error.issues);
  }
  const { mode, dryRun, rows } = parsedReq.data;
  const state = loadUsers();
  const sites = loadOrg().sites;
  const hostRoleId = loadOrg().roles.find((r) => r.code === 'HOST')?.id as string;
  const existingByCode = new Map(
    state.users.filter((u) => u.employeeCode).map((u) => [u.employeeCode as string, u]),
  );
  const fileCodes = new Set<string>();

  const results: EmployeeImportRowResult[] = [];
  const valid: {
    row: ReturnType<typeof EmployeeImportRowSchema.parse>;
    status: 'create' | 'update';
  }[] = [];
  // Codes the file itself defines, so a manager may be listed later in the same file.
  const codesInFile = new Set(rows.map((r) => (r.code ?? '').trim().toUpperCase()));

  rows.forEach((raw, i) => {
    const errors: { field: string; message: string }[] = [];
    const parsed = EmployeeImportRowSchema.safeParse(
      Object.fromEntries(Object.entries(raw).filter(([, v]) => v.trim() !== '')),
    );
    if (!parsed.success) {
      for (const issue of parsed.error.issues) {
        errors.push({ field: String(issue.path[0] ?? 'row'), message: issue.message });
      }
    }
    const data = parsed.success ? parsed.data : undefined;
    const code = (data?.code ?? raw.code ?? '').trim().toUpperCase();
    if (data) {
      const site = sites.find((s) => s.code === data.siteCode);
      if (!site) errors.push({ field: 'siteCode', message: `Unknown site ${data.siteCode}` });
      else if (!site.isActive)
        errors.push({ field: 'siteCode', message: `Site ${site.code} is inactive` });
      if (
        data.managerCode &&
        !existingByCode.has(data.managerCode) &&
        !codesInFile.has(data.managerCode)
      ) {
        errors.push({ field: 'managerCode', message: `Unknown manager ${data.managerCode}` });
      }
      if (data.managerCode === data.code) {
        errors.push({ field: 'managerCode', message: 'A user cannot be their own manager' });
      }
      if (fileCodes.has(data.code)) {
        errors.push({ field: 'code', message: `Duplicate code ${data.code} in the file` });
      }
      fileCodes.add(data.code);
      if (mode === 'create' && existingByCode.has(data.code)) {
        errors.push({ field: 'code', message: `User ${data.code} already exists` });
      }
      // An email used by another user is a row error (the API's rule too).
      if (
        data.email &&
        state.users.some((u) => u.email === data.email && u.employeeCode !== data.code)
      ) {
        errors.push({ field: 'email', message: 'This email is used by another user' });
      }
      if (
        data.phone &&
        state.users.some((u) => u.phone === data.phone && u.employeeCode !== data.code)
      ) {
        errors.push({ field: 'phone', message: 'This mobile number is used by another user' });
      }
    }
    const status: EmployeeImportRowResult['status'] =
      errors.length > 0 || !data ? 'error' : existingByCode.has(data.code) ? 'update' : 'create';
    results.push({ row: i + 1, code, status, errors });
    if (data && status !== 'error') valid.push({ row: data, status });
  });

  const counts = {
    create: results.filter((r) => r.status === 'create').length,
    update: results.filter((r) => r.status === 'update').length,
    error: results.filter((r) => r.status === 'error').length,
  };
  const applied = !dryRun && counts.error === 0;

  if (applied) {
    const byCode = new Map<string, MockUser>(existingByCode);
    const siteOf = (code: string) => sites.find((s) => s.code === code)?.id as string;
    // Two passes so a manager defined later in the file can be linked.
    for (const { row } of valid) {
      const current = byCode.get(row.code);
      const base = {
        name: row.name,
        phone: row.phone ?? null,
        email: row.email ?? null,
        department: row.department ?? null,
        homeSiteId: siteOf(row.siteCode),
        isActive: true,
        receivesVisitors: true,
      };
      if (current) {
        Object.assign(current, base);
        current.employeeId ??= uuid();
        if (!current.siteIds.includes(base.homeSiteId)) current.siteIds.push(base.homeSiteId);
      } else {
        const created: MockUser = {
          id: uuid(),
          employeeCode: row.code,
          ...base,
          roleId: hostRoleId,
          siteIds: [base.homeSiteId],
          hasPassword: false,
          isLocked: false,
          lastLoginAt: null,
          employeeId: uuid(),
          managerId: null,
          createdAt: new Date().toISOString(),
        };
        state.users.push(created);
        byCode.set(row.code, created);
      }
    }
    for (const { row } of valid) {
      const target = byCode.get(row.code);
      if (target)
        target.managerId = row.managerCode
          ? (byCode.get(row.managerCode)?.employeeId ?? null)
          : null;
    }
    saveUsers(state);
    audit(req, 'ADMIN.EMPLOYEES_IMPORTED', 'user', uuid(), 'User import', {
      mode,
      created: counts.create,
      updated: counts.update,
    });
  }

  const result: EmployeeImportResult = { dryRun, applied, counts, rows: results };
  return json(200, result);
}

/**
 * Handles one organisation set-up request (and the guard's gate list).
 *
 * @returns A Response, or `null` when the path is not part of this mock.
 */
export function handleOrgAdminApi(req: MockRequest): Response | null {
  if (req.method === 'GET' && req.path === '/gates') return json(200, { items: activeGates() });
  if (!req.path.startsWith('/admin/')) return null;
  return handleImport(req) ?? handleSites(req) ?? handleRoles(req);
}
