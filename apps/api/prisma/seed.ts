/**
 * @file prisma/seed.ts
 * @module api/prisma
 *
 * Demo data seed (`npm run db:seed` → `prisma db seed` → this file, via tsx).
 * Runs as the schema owner (MIGRATION_DATABASE_URL, loaded by prisma.config.ts), like the
 * migrations, because seeding is part of setting up a database, not normal API traffic.
 *
 * Creates (SYSTEM_DESIGN §7, ROADMAP §3 Step 1):
 *   - tenant `demo` ("Demo Corp"), site HQ (Asia/Kolkata), gates G1 "Main Gate" and G2 "Back Gate";
 *   - the tenant-level system roles with DEFAULT_ROLE_PERMISSIONS from @entrygate/shared;
 *   - users admin / security / guard / auditor @demo.local (guard also by mobile 9820011010);
 *   - hosts E001–E005 (department, email and mobile 9820011001–005), each a HOST user who signs
 *     in with email or mobile + the demo password (ADR-041), and the director D001
 *     (director@demo.local / 9820011006): ADMIN role AND receives visitors;
 *   - the visit demo data (visitor types + forms, visitors, ~66 visits, approvals, badge
 *     counters, avatar photos of the repeat visitor and the people inside now): see
 *     seed-visits.ts and seed-photos.ts (docs/DEMO_PLAN.md, wave D1);
 *   - two watchlist entries (ALERT 9000000001, BLOCK 9000000002): see seed-watchlist.ts (ADR-026);
 *   - default configuration equivalent to today's behaviour (lookup lists, badge template,
 *     check-in flows, host approval policy, notification rules/templates, channels): see
 *     seed-config.ts (ADR-029);
 *   - three demo invites (2 people today, 1 later today, 3 tomorrow 10:00–12:00) with one
 *     INVITED visit per person: see seed-invites.ts (Phase 2 Step 8, ADR-038).
 * Credentials are listed in docs/SETUP.md "Demo accounts (local only)".
 *
 * IDEMPOTENT: every row is upserted on its natural key (slug, tenant+code, tenant+email…),
 * so the seed can be re-run on an existing database. Re-running resets the demo accounts'
 * credentials and lockout state and re-syncs system role permissions to the defaults.
 *
 * NO AUDIT ROWS: the seed deliberately writes nothing to audit_logs. Every audit record is part
 * of a per-tenant SHA-256 hash chain whose seq/prev_hash/hash are assigned by AuditService under
 * an advisory lock (SYSTEM_DESIGN §11.3, wave 3). Hand-written rows here would either duplicate
 * that logic or start a chain AuditService did not compute, and the append-only trigger makes
 * such rows impossible to remove later. The chain starts with the first real event at runtime.
 */
import { DEFAULT_ROLE_PERMISSIONS, RoleCode } from '@entrygate/shared';
import { PrismaPg } from '@prisma/adapter-pg';
import argon2 from 'argon2';
import { v7 as uuidv7 } from 'uuid';
import { PrismaClient } from '../src/generated/prisma/client.js';
import { seedConfig } from './seed-config.js';
import { seedInvites } from './seed-invites.js';
import { seedVisits } from './seed-visits.js';
import { seedWatchlist } from './seed-watchlist.js';

// DEV/DEMO ONLY. These well-known credentials exist only in local and demo databases and are
// published in docs/SETUP.md. Never run this seed against a production database.
const DEMO_PASSWORD = 'Demo@1234';

/**
 * argon2id parameters (OWASP minimum: 19 MiB memory, 2 iterations, 1 lane). The hash string
 * embeds its parameters, so the auth service can verify these even if it later hashes with
 * stronger settings.
 */
const ARGON2_OPTIONS = {
  type: argon2.argon2id,
  memoryCost: 19_456,
  timeCost: 2,
  parallelism: 1,
} as const;

/**
 * Display names and descriptions of the system roles seeded per tenant. Permissions are NOT
 * listed here: they come from DEFAULT_ROLE_PERMISSIONS (single source of truth).
 *
 * SUPER_ADMIN is intentionally absent: it is the Vedra Tech operator role that manages tenants,
 * not a tenant role. Seeding it into a tenant would let a tenant ADMIN (who has user.manage)
 * assign it to anyone.
 */
const TENANT_ROLES: ReadonlyArray<{ code: RoleCode; name: string; description: string }> = [
  { code: RoleCode.ADMIN, name: 'Administrator', description: 'Configures the organisation.' },
  {
    code: RoleCode.SECURITY_ADMIN,
    name: 'Security admin',
    description: 'Oversees guards, the watchlist and reports.',
  },
  { code: RoleCode.GUARD, name: 'Guard', description: 'Checks visitors in and out at the gate.' },
  { code: RoleCode.HOST, name: 'Host', description: 'Receives and approves visitors.' },
  { code: RoleCode.AUDITOR, name: 'Auditor', description: 'Read-only access to the audit trail.' },
];

/** Demo users who do not receive visitors (email login; the guard also by mobile). */
const PASSWORD_USERS: ReadonlyArray<{
  email: string;
  name: string;
  role: RoleCode;
  phone?: string;
}> = [
  { email: 'admin@demo.local', name: 'Demo Admin', role: RoleCode.ADMIN },
  { email: 'security@demo.local', name: 'Demo Security Admin', role: RoleCode.SECURITY_ADMIN },
  { email: 'guard@demo.local', name: 'Demo Guard', role: RoleCode.GUARD, phone: '9820011010' },
  { email: 'auditor@demo.local', name: 'Demo Auditor', role: RoleCode.AUDITOR },
];

/**
 * Demo hosts: users who receive visitors (host record + user, ADR-041). They sign in with their
 * email or mobile. E001 manages E002–E005, to exercise the manager relation. D001 is a director:
 * ADMIN role, so they land on the admin screens and can switch to the host screens. Mobiles
 * 98200110xx stay clear of the seeded visitor (9876543210) and watchlist (900000000x) numbers.
 */
const EMPLOYEES: ReadonlyArray<{
  code: string;
  name: string;
  department: string;
  phone: string;
  email: string;
  role: RoleCode;
}> = [
  {
    code: 'E001',
    name: 'Asha Rao',
    department: 'Management',
    phone: '9820011001',
    email: 'asha@demo.local',
    role: RoleCode.HOST,
  },
  {
    code: 'E002',
    name: 'Vikram Singh',
    department: 'Engineering',
    phone: '9820011002',
    email: 'vikram@demo.local',
    role: RoleCode.HOST,
  },
  {
    code: 'E003',
    name: 'Priya Nair',
    department: 'Finance',
    phone: '9820011003',
    email: 'priya@demo.local',
    role: RoleCode.HOST,
  },
  {
    code: 'E004',
    name: 'Rahul Mehta',
    department: 'Human Resources',
    phone: '9820011004',
    email: 'rahul@demo.local',
    role: RoleCode.HOST,
  },
  {
    code: 'E005',
    name: 'Neha Kapoor',
    department: 'Sales',
    phone: '9820011005',
    email: 'neha@demo.local',
    role: RoleCode.HOST,
  },
  {
    code: 'D001',
    name: 'Demo Director',
    department: 'Management',
    phone: '9820011006',
    email: 'director@demo.local',
    role: RoleCode.ADMIN,
  },
];

/** Seeds the demo tenant. Each step depends on the ids of the previous one. */
async function seed(prisma: PrismaClient): Promise<void> {
  const tenant = await prisma.tenant.upsert({
    where: { slug: 'demo' },
    // settings = {}: a re-seed restores the default visitor identifier (MOBILE, ADR-024), so the
    // demo story works even after rehearsing the "switch identifier" scene.
    update: { name: 'Demo Corp', status: 'ACTIVE', settings: {} },
    create: { id: uuidv7(), slug: 'demo', name: 'Demo Corp', settings: {} },
  });
  const tenantId = tenant.id;

  const site = await prisma.site.upsert({
    where: { tenantId_code: { tenantId, code: 'HQ' } },
    update: { name: 'Head Office', timezone: 'Asia/Kolkata', isActive: true },
    create: {
      id: uuidv7(),
      tenantId,
      code: 'HQ',
      name: 'Head Office',
      timezone: 'Asia/Kolkata',
    },
  });

  const gateIds = new Map<string, string>();
  for (const gate of [
    { code: 'G1', name: 'Main Gate' },
    { code: 'G2', name: 'Back Gate' },
  ]) {
    const row = await prisma.gate.upsert({
      where: { tenantId_siteId_code: { tenantId, siteId: site.id, code: gate.code } },
      update: { name: gate.name, isActive: true },
      create: { id: uuidv7(), tenantId, siteId: site.id, ...gate },
    });
    gateIds.set(gate.code, row.id);
  }

  const roleIds = new Map<RoleCode, string>();
  for (const def of TENANT_ROLES) {
    const role = await prisma.role.upsert({
      where: { tenantId_code: { tenantId, code: def.code } },
      update: { name: def.name, description: def.description, isSystem: true },
      create: { id: uuidv7(), tenantId, ...def, isSystem: true },
    });
    roleIds.set(def.code, role.id);

    // Sync to the defaults: remove grants that are no longer in the default set, add missing ones.
    const permissions = DEFAULT_ROLE_PERMISSIONS[def.code];
    await prisma.rolePermission.deleteMany({
      where: { roleId: role.id, permission: { notIn: [...permissions] } },
    });
    await prisma.rolePermission.createMany({
      data: permissions.map((permission) => ({ tenantId, roleId: role.id, permission })),
      skipDuplicates: true,
    });
  }

  /** Looks up a seeded role id; every RoleCode used below is in TENANT_ROLES. */
  const roleId = (code: RoleCode): string => {
    const id = roleIds.get(code);
    if (!id) throw new Error(`Role ${code} was not seeded`);
    return id;
  };

  // Everyone in the demo works at HQ. Site access is explicit rather than "empty = all".
  const siteIds = [site.id];

  const passwordUserIds = new Map<string, string>();
  for (const u of PASSWORD_USERS) {
    const credentials = {
      passwordHash: await argon2.hash(DEMO_PASSWORD, ARGON2_OPTIONS),
      failedLoginCount: 0,
      lockedUntil: null,
      isActive: true,
    };
    const phone = u.phone ?? null;
    const user = await prisma.user.upsert({
      where: { tenantId_email: { tenantId, email: u.email } },
      update: { name: u.name, phone, roleId: roleId(u.role), siteIds, ...credentials },
      create: {
        id: uuidv7(),
        tenantId,
        email: u.email,
        phone,
        name: u.name,
        roleId: roleId(u.role),
        siteIds,
        ...credentials,
      },
    });
    passwordUserIds.set(u.email, user.id);
  }

  // Employees first (without manager), then the manager links, so E001 exists before others point to it.
  const employeeIds = new Map<string, string>();
  for (const e of EMPLOYEES) {
    const record = {
      name: e.name,
      department: e.department,
      phone: e.phone,
      email: e.email,
      siteId: site.id,
      isActive: true,
    };
    const employee = await prisma.employee.upsert({
      where: { tenantId_code: { tenantId, code: e.code } },
      update: record,
      create: { id: uuidv7(), tenantId, code: e.code, ...record },
    });
    employeeIds.set(e.code, employee.id);
  }
  const managerId = employeeIds.get('E001');
  await prisma.employee.updateMany({
    where: {
      tenantId,
      code: { in: EMPLOYEES.map((e) => e.code).filter((c) => c.startsWith('E') && c !== 'E001') },
    },
    data: { managerId },
  });

  // Host users: email or mobile + password, linked to their host record. `employee_code`
  // mirrors the record's code (audit labels; not a login, ADR-041); `pin_hash` is cleared so a
  // re-seeded old database keeps no PIN.
  const hostUserIds = new Map<string, string>();
  for (const e of EMPLOYEES) {
    const fields = {
      name: e.name,
      email: e.email,
      phone: e.phone,
      roleId: roleId(e.role),
      siteIds,
      employeeId: employeeIds.get(e.code),
      passwordHash: await argon2.hash(DEMO_PASSWORD, ARGON2_OPTIONS),
      pinHash: null,
      failedLoginCount: 0,
      lockedUntil: null,
      isActive: true,
    };
    const hostUser = await prisma.user.upsert({
      where: { tenantId_employeeCode: { tenantId, employeeCode: e.code } },
      update: fields,
      create: { id: uuidv7(), tenantId, employeeCode: e.code, ...fields },
    });
    hostUserIds.set(e.code, hostUser.id);
  }

  const guardUserId = passwordUserIds.get('guard@demo.local');
  if (!guardUserId) throw new Error('The demo guard was not seeded');
  const visitStats = await seedVisits(prisma, {
    tenantId,
    siteId: site.id,
    siteCode: site.code,
    gateIds,
    employeeIds,
    hostUserIds,
    guardUserId,
  });

  const securityUserId = passwordUserIds.get('security@demo.local');
  if (!securityUserId) throw new Error('The demo security admin was not seeded');
  const watchlistActive = await seedWatchlist(prisma, tenantId, securityUserId);
  // After the visit seed: flows and the approval policy link the visitor types it created.
  const cfg = await seedConfig(prisma, tenantId);
  // Pre-registrations (Step 8, ADR-038): after the visitor types and employees exist.
  const inviteStats = await seedInvites(prisma, {
    tenantId,
    siteId: site.id,
    gateIds,
    employeeIds,
    hostUserIds,
  });

  const [roles, permissions, users, employees] = await Promise.all([
    prisma.role.count({ where: { tenantId } }),
    prisma.rolePermission.count({ where: { tenantId } }),
    prisma.user.count({ where: { tenantId } }),
    prisma.employee.count({ where: { tenantId } }),
  ]);
  console.log(
    `Seed OK: tenant "${tenant.slug}", site ${site.code}, 2 gates, ${roles} roles ` +
      `(${permissions} permissions), ${users} users, ${employees} employees, ` +
      `${visitStats.types} visitor types, ${visitStats.visitors} visitors, ${visitStats.visits} visits ` +
      `(${visitStats.insideNow} inside now; repeat visitor 9876543210), ${visitStats.photos} ` +
      `seeded visitor photos, ${watchlistActive} active ` +
      `watchlist entries (ALERT 9000000001, BLOCK 9000000002). No audit rows (by design).`,
  );
  console.log(
    `Config OK: ${cfg.lookupLists} lookup lists (${cfg.lookupItems} items), ` +
      `${cfg.badgeTemplates} badge template(s), ${cfg.checkinFlows} active check-in flows, ` +
      `${cfg.approvalPolicies} approval policy, ${cfg.notificationRules} notification rules, ` +
      `${cfg.notificationTemplates} templates, ${cfg.channels} channels. ` +
      `Invites OK: ${inviteStats.invites} invites, ${inviteStats.people} expected people (today + tomorrow).`,
  );
}

async function main(): Promise<void> {
  const url = process.env.MIGRATION_DATABASE_URL;
  if (!url) throw new Error('MIGRATION_DATABASE_URL is not set (see docs/SETUP.md §2)');
  if (process.env.NODE_ENV === 'production') {
    throw new Error('The demo seed uses published credentials and never runs in production');
  }
  const prisma = new PrismaClient({
    adapter: new PrismaPg({
      connectionString: url,
      // Same UTC session as PrismaService (ADR-018): the Prisma 7 pg adapter drops the offset
      // when parsing `timestamptz` text, so a non-UTC session would shift every Date read.
      // db-setup.mjs also makes UTC the database default; this keeps the seed correct even on a
      // database that was not set up by it. Kept as a literal rather than imported because
      // PrismaService is a Nest provider whose module pulls in decorators and env validation.
      options: '-c TimeZone=UTC',
    }),
  });
  try {
    await seed(prisma);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err: unknown) => {
  console.error('Seed failed:', err instanceof Error ? err.message : err);
  process.exit(1);
});
