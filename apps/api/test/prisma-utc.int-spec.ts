/**
 * @file test/prisma-utc.int-spec.ts
 * @module api/test
 *
 * Risk covered (ADR-018): Prisma 7's pg adapter parses `timestamptz` without the offset, so on a
 * server whose zone is not UTC (the dev machine is Asia/Kolkata, +05:30) every Date read back
 * was hours off, which silently broke the audit hash chain and lockout expiry. PrismaService
 * pins the session to UTC. These tests prove a timestamp round-trips to the exact millisecond
 * (written by Prisma, written by SQL, compared as text) and that "now" written by the database
 * reads back as now. A regression shows up as an offset of 19 800 000 ms.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  type TenantFixture,
  type TestApp,
  createTenantFixture,
  createTestApp,
  retireFixtures,
} from './helpers.js';

let t: TestApp;
let tenant: TenantFixture;

beforeAll(async () => {
  t = await createTestApp();
  tenant = await createTenantFixture(t.prisma);
});

afterAll(async () => {
  await retireFixtures(t.prisma, tenant);
  await t.app.close();
});

describe('Prisma timestamps are UTC (ADR-018)', () => {
  it('runs the session in UTC', async () => {
    const rows = await t.prisma.$queryRaw<{ TimeZone: string }[]>`SHOW TimeZone`;
    expect(rows[0]?.TimeZone).toBe('UTC');
  });

  it.each([
    '2026-06-15T10:20:30.123Z',
    '2026-12-31T23:59:59.999Z', // near midnight: a zone shift would change the date
    '2026-03-29T00:30:00.000Z', // a DST-change date in Europe
    '1999-01-01T00:00:00.001Z',
  ])('writes %s through Prisma and reads the same instant back', async (iso) => {
    const written = new Date(iso);
    await t.prisma.user.update({
      where: { id: tenant.guard.id },
      data: { lockedUntil: written },
    });
    const user = await t.prisma.user.findUniqueOrThrow({ where: { id: tenant.guard.id } });
    expect(user.lockedUntil?.getTime()).toBe(written.getTime());

    // Independent view: what the database stored, as UTC text (no driver parsing involved).
    const stored = await t.prisma.$queryRaw<{ text: string }[]>`
      SELECT to_char(locked_until AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS text
      FROM users WHERE id = ${tenant.guard.id}::uuid`;
    expect(stored[0]?.text).toBe(iso);
  });

  it('reads back a value written by SQL as the right instant', async () => {
    await t.prisma.$executeRaw`
      UPDATE users SET locked_until = '2026-07-01T12:00:00+05:30'::timestamptz
      WHERE id = ${tenant.guard.id}::uuid`;
    const user = await t.prisma.user.findUniqueOrThrow({ where: { id: tenant.guard.id } });
    // 12:00 at +05:30 is 06:30 UTC.
    expect(user.lockedUntil?.toISOString()).toBe('2026-07-01T06:30:00.000Z');
  });

  it('a database-generated "now" is within seconds of the Node clock', async () => {
    const before = Date.now();
    const fresh = await t.prisma.tenant.findUniqueOrThrow({ where: { id: tenant.tenantId } });
    // createdAt was set by the DB default (now()) moments ago in beforeAll.
    expect(Math.abs(before - fresh.createdAt.getTime())).toBeLessThan(2 * 60_000);
  });
});
