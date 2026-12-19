/**
 * @file test/helpers.ts
 * @module api/test
 *
 * Integration-test helpers:
 *   - {@link createTestApp}: the real AppModule with the production HTTP setup
 *     (`configureApp`), connected to entrygate_test as `entrygate_app`. The auth rate limits and
 *     the general API rate limit are raised so normal tests don't trip them
 *     (rate-limit.int-spec.ts and security-hardening.int-spec.ts use low ones).
 *   - {@link createTenantFixture}: a brand-new tenant (unique slug and emails) with a site, two
 *     gates, ADMIN/GUARD/HOST roles and one user each. Needed because audit rows can never be
 *     deleted: every run works on its own tenants, so tests are re-runnable and chains start at
 *     seq 1. Fixture rows are plain test setup and are not audited.
 *   - cookie and audit-row helpers.
 */
import { randomBytes } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import type { Server } from 'node:http';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { getOptionsToken } from '@nestjs/throttler';
import { authThrottlerOptions } from '../src/modules/auth/auth-throttlers.js';
import { DEFAULT_ROLE_PERMISSIONS, REFRESH_COOKIE_NAME, RoleCode } from '@entrygate/shared';
import argon2 from 'argon2';
import type { Response } from 'supertest';
import { v7 as uuidv7 } from 'uuid';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/app.setup.js';
import { loadEnv } from '../src/common/config/env.js';
import { PrismaService } from '../src/common/prisma/prisma.service.js';
import { AuditService } from '../src/modules/audit/audit.service.js';
import {
  API_RATE_LIMIT_OPTIONS,
  type ApiRateLimitOptions,
} from '../src/modules/auth/api-rate-limit.guard.js';
import { ARGON2_OPTIONS, type AuthThrottlerName } from '../src/modules/auth/auth.constants.js';

/** A running test application. */
export interface TestApp {
  app: INestApplication;
  /** The HTTP server, for supertest. */
  http: Server;
  prisma: PrismaService;
  audit: AuditService;
}

/**
 * Builds and initialises the API against the test database.
 *
 * @param authRateLimit - Requests per minute of every auth throttler (login per IP and per
 *                        account, refresh, logout), or one limit per throttler (default:
 *                        effectively off).
 * @param apiRateLimit  - General per-IP / per-user limits (default: effectively off).
 * @returns The app and handles to its services. Call `app.close()` in afterAll.
 */
export async function createTestApp(
  authRateLimit: number | Record<AuthThrottlerName, number> = 10_000,
  apiRateLimit: ApiRateLimitOptions = { ipPerMinute: 1_000_000, userPerMinute: 1_000_000 },
): Promise<TestApp> {
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(getOptionsToken())
    .useValue(
      authThrottlerOptions(
        typeof authRateLimit === 'number'
          ? {
              login: authRateLimit,
              loginAccount: authRateLimit,
              refresh: authRateLimit,
              logout: authRateLimit,
            }
          : authRateLimit,
      ),
    )
    .overrideProvider(API_RATE_LIMIT_OPTIONS)
    .useValue(apiRateLimit)
    .compile();
  const app = moduleRef.createNestApplication<NestExpressApplication>();
  configureApp(app, loadEnv());
  await app.init();
  return {
    app,
    http: app.getHttpServer(),
    prisma: app.get(PrismaService),
    audit: app.get(AuditService),
  };
}

/** The password of every fixture user (test data only). */
export const FIXTURE_PASSWORD = 'Test@12345';

/** A fresh tenant with one user per role. */
export interface TenantFixture {
  tenantId: string;
  slug: string;
  siteId: string;
  gateId: string;
  /** A gate of a second site the users are NOT assigned to. */
  foreignGateId: string;
  admin: { id: string; email: string };
  guard: { id: string; email: string };
  /** A HOST user who receives visitors; signs in with `email` or `phone` (ADR-041). */
  host: { id: string; employeeCode: string; employeeId: string; email: string; phone: string };
}

/**
 * Creates a tenant fixture.
 *
 * @param prisma - The app's client (role entrygate_app).
 * @param options.adminEmail - Override the admin email (for the ambiguous-email test).
 * @returns Ids and credentials.
 */
export async function createTenantFixture(
  prisma: PrismaService,
  options: { adminEmail?: string } = {},
): Promise<TenantFixture> {
  const suffix = randomBytes(4).toString('hex');
  const slug = `t-${suffix}`;
  const tenantId = uuidv7();
  await prisma.tenant.create({ data: { id: tenantId, slug, name: `Test ${suffix}` } });

  const siteId = uuidv7();
  const otherSiteId = uuidv7();
  await prisma.site.createMany({
    data: [
      { id: siteId, tenantId, code: 'HQ', name: 'Head Office', timezone: 'Asia/Kolkata' },
      { id: otherSiteId, tenantId, code: 'B2', name: 'Branch', timezone: 'Asia/Kolkata' },
    ],
  });
  const gateId = uuidv7();
  const foreignGateId = uuidv7();
  await prisma.gate.createMany({
    data: [
      { id: gateId, tenantId, siteId, code: 'G1', name: 'Main Gate' },
      { id: foreignGateId, tenantId, siteId: otherSiteId, code: 'G1', name: 'Branch Gate' },
    ],
  });

  const roleIds: Partial<Record<RoleCode, string>> = {};
  for (const code of [RoleCode.ADMIN, RoleCode.GUARD, RoleCode.HOST]) {
    const id = uuidv7();
    roleIds[code] = id;
    await prisma.role.create({ data: { id, tenantId, code, name: code, isSystem: true } });
    await prisma.rolePermission.createMany({
      data: DEFAULT_ROLE_PERMISSIONS[code].map((permission) => ({
        tenantId,
        roleId: id,
        permission,
      })),
    });
  }
  const role = (code: RoleCode): string => {
    const id = roleIds[code];
    if (!id) throw new Error(`role ${code} missing`);
    return id;
  };

  const passwordHash = await argon2.hash(FIXTURE_PASSWORD, ARGON2_OPTIONS);
  const admin = { id: uuidv7(), email: options.adminEmail ?? `admin@${slug}.test` };
  const guard = { id: uuidv7(), email: `guard@${slug}.test` };
  const employeeId = uuidv7();
  // A mobile of its own per fixture: login looks mobiles up across tenants, and a number shared
  // by the fixtures of parallel test files would answer 409 TENANT_REQUIRED.
  const phone = `9${String(randomBytes(4).readUInt32BE(0) % 1_000_000_000).padStart(9, '0')}`;
  const host = {
    id: uuidv7(),
    employeeCode: 'E001',
    employeeId,
    email: `host@${slug}.test`,
    phone,
  };
  await prisma.employee.create({
    data: { id: employeeId, tenantId, code: 'E001', name: 'Host One', siteId },
  });
  await prisma.user.createMany({
    data: [
      {
        id: admin.id,
        tenantId,
        name: 'Test Admin',
        email: admin.email,
        passwordHash,
        roleId: role(RoleCode.ADMIN),
        siteIds: [siteId],
      },
      {
        id: guard.id,
        tenantId,
        name: 'Test Guard',
        email: guard.email,
        passwordHash,
        roleId: role(RoleCode.GUARD),
        siteIds: [siteId],
      },
      {
        id: host.id,
        tenantId,
        name: 'Host One',
        email: host.email,
        phone: host.phone,
        employeeCode: 'E001',
        employeeId,
        passwordHash,
        roleId: role(RoleCode.HOST),
        siteIds: [siteId],
      },
    ],
  });
  return { tenantId, slug, siteId, gateId, foreignGateId, admin, guard, host };
}

/**
 * Adds a password user with one more system role (e.g. SECURITY_ADMIN, AUDITOR) to a fixture
 * tenant, with that role's default permissions. The base fixture only has ADMIN/GUARD/HOST.
 *
 * @param prisma - Client.
 * @param f      - The fixture tenant.
 * @param code   - Role to create (once per tenant).
 * @returns The user's id and email (password FIXTURE_PASSWORD, site = the fixture's HQ).
 */
export async function addRoleUser(
  prisma: PrismaService,
  f: TenantFixture,
  code: RoleCode,
): Promise<{ id: string; email: string }> {
  const roleId = uuidv7();
  await prisma.role.create({
    data: { id: roleId, tenantId: f.tenantId, code, name: code, isSystem: true },
  });
  await prisma.rolePermission.createMany({
    data: DEFAULT_ROLE_PERMISSIONS[code].map((permission) => ({
      tenantId: f.tenantId,
      roleId,
      permission,
    })),
  });
  const user = { id: uuidv7(), email: `${code.toLowerCase()}@${f.slug}.test` };
  await prisma.user.create({
    data: {
      id: user.id,
      tenantId: f.tenantId,
      name: `Test ${code}`,
      email: user.email,
      passwordHash: await argon2.hash(FIXTURE_PASSWORD, ARGON2_OPTIONS),
      roleId,
      siteIds: [f.siteId],
    },
  });
  return user;
}

/**
 * Suspends fixture tenants after a test file, so they stop being "active" (keeps the
 * per-tenant boot event and email lookups of later runs small). Rows stay; audit rows can't go.
 *
 * @param prisma  - Client.
 * @param tenants - Fixtures to retire.
 */
export async function retireFixtures(
  prisma: PrismaService,
  ...tenants: TenantFixture[]
): Promise<void> {
  await prisma.tenant.updateMany({
    where: { id: { in: tenants.map((t) => t.tenantId) } },
    data: { status: 'SUSPENDED' },
  });
}

/** One parsed Set-Cookie header. */
export interface ParsedCookie {
  value: string;
  attributes: Record<string, string | true>;
}

/**
 * Finds the `eg_refresh` cookie in a response.
 *
 * @param res - Supertest response.
 * @returns The cookie, or undefined when the response set none.
 */
export function refreshCookie(res: Response): ParsedCookie | undefined {
  const header = res.headers['set-cookie'] as unknown;
  const list = Array.isArray(header)
    ? (header as string[])
    : typeof header === 'string'
      ? [header]
      : [];
  const line = list.find((c) => c.startsWith(`${REFRESH_COOKIE_NAME}=`));
  if (!line) return undefined;
  const [pair = '', ...attrs] = line.split(';').map((s) => s.trim());
  const attributes: Record<string, string | true> = {};
  for (const attr of attrs) {
    const eq = attr.indexOf('=');
    if (eq === -1) attributes[attr.toLowerCase()] = true;
    else attributes[attr.slice(0, eq).toLowerCase()] = attr.slice(eq + 1);
  }
  return { value: decodeURIComponent(pair.slice(REFRESH_COOKIE_NAME.length + 1)), attributes };
}

/**
 * @param value - Raw refresh token.
 * @returns A `Cookie` request header value.
 */
export function cookieHeader(value: string): string {
  return `${REFRESH_COOKIE_NAME}=${encodeURIComponent(value)}`;
}

/**
 * Audit rows of a tenant in chain order.
 *
 * @param prisma   - Client.
 * @param tenantId - Tenant.
 * @returns All rows.
 */
export function auditRows(prisma: PrismaService, tenantId: string) {
  return prisma.auditLog.findMany({ where: { tenantId }, orderBy: { seq: 'asc' } });
}
