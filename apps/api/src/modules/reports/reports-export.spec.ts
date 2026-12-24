/**
 * @file reports-export.spec.ts
 * @module reports
 *
 * Unit test of the streamed visitor-register export (SECURITY_PLAN A3). The database is mocked so
 * the test can prove the memory contract without seeding thousands of visits: rows are read in
 * batches of at most EXPORT_BATCH (never one 50 000-row query), the keyset continues after the
 * last (checkInAt, id) so equal check-in times are not lost at a boundary, the audit row count
 * matches the file, and the produced workbook opens with every row in order.
 */
import { PassThrough } from 'node:stream';
import ExcelJS from 'exceljs';
import type { Response } from 'express';
import { describe, expect, it, vi } from 'vitest';
import { RequestContext, createContextStore } from '../../common/context/request-context.js';
import type { TenantPrismaService } from '../../common/prisma/tenant-prisma.service.js';
import type { AuditService } from '../audit/audit.service.js';
import type { ConfigService } from '../config/config.service.js';
import { EXPORT_BATCH, ReportsService } from './reports.service.js';

/** A visit row as the export's findMany returns it. */
interface FakeVisit {
  id: string;
  badgeNo: string;
  checkInAt: Date;
  checkOutAt: Date | null;
  purpose: string;
  status: string;
  visitor: { fullName: string; mobile: string };
  visitorType: { name: string };
  host: { name: string; department: string | null };
  checkInGate: { name: string } | null;
  checkOutGate: { name: string } | null;
}

/** Keyset filter as built by the service: `{ AND: [range, { OR: [...] } | {}] }`. */
type Where = {
  AND: [unknown, { OR?: [{ checkInAt: { gt: Date } }, { checkInAt: Date; id: { gt: string } }] }];
};

describe('ReportsService.exportXlsx (streamed)', () => {
  it('reads in bounded keyset batches and streams every row once, in order', async () => {
    const total = EXPORT_BATCH * 2 + 37;
    // Three visits share each check-in minute, so batch boundaries fall inside ties.
    const base = Date.parse('2026-12-01T04:00:00Z');
    const visits: FakeVisit[] = Array.from({ length: total }, (_, i) => ({
      id: `00000000-0000-7000-8000-${String(i).padStart(12, '0')}`,
      badgeNo: `HQ-${i}`,
      checkInAt: new Date(base + Math.floor(i / 3) * 60_000),
      checkOutAt: null,
      purpose: 'Meeting',
      status: 'CHECKED_IN',
      visitor: { fullName: `Visitor ${i}`, mobile: '9876543210' },
      visitorType: { name: 'Guest' },
      host: { name: 'Host', department: null },
      checkInGate: { name: 'Main Gate' },
      checkOutGate: null,
    }));
    const takes: number[] = [];
    const findMany = vi.fn((args: { where: Where; take: number }) => {
      takes.push(args.take);
      const or = args.where.AND[1].OR;
      const rest = or
        ? visits.filter(
            (v) =>
              v.checkInAt > or[0].checkInAt.gt ||
              (v.checkInAt.getTime() === or[1].checkInAt.getTime() && v.id > or[1].id.gt),
          )
        : visits;
      return Promise.resolve(rest.slice(0, args.take));
    });
    const db = {
      client: {
        site: { findFirst: vi.fn(() => Promise.resolve({ timezone: 'Asia/Kolkata' })) },
        visit: { count: vi.fn(() => Promise.resolve(total)), findMany },
      },
    } as unknown as TenantPrismaService;
    const recordOutcome = vi.fn(() => Promise.resolve(1n));
    const audit = { recordOutcome } as unknown as AuditService;
    const service = new ReportsService(db, audit, {
      resolve: () => Promise.resolve('12h'),
    } as unknown as ConfigService);

    const sink = new PassThrough();
    const chunks: Buffer[] = [];
    sink.on('data', (c: Buffer) => chunks.push(c));
    const res = Object.assign(sink, { setHeader: vi.fn() }) as unknown as Response;
    const store = createContextStore({ tenantId: '00000000-0000-7000-8000-000000000001' });
    store.principal = {
      userId: 'u',
      tenantId: store.tenantId ?? '',
      name: 'Admin',
      roleCode: 'ADMIN',
      permissions: new Set(['visit.view_all_sites']),
      siteIds: [],
      sessionId: 's',
    };
    await RequestContext.run(store, () =>
      service.exportXlsx({ from: '2026-12-01', to: '2026-12-01' }, res),
    );
    await new Promise((resolve) => setImmediate(resolve));

    // Bounded batches, never one big read.
    expect(takes.length).toBe(3);
    expect(Math.max(...takes)).toBeLessThanOrEqual(EXPORT_BATCH);
    expect(recordOutcome).toHaveBeenCalledWith(
      expect.objectContaining({ meta: expect.objectContaining({ rowCount: total }) }),
    );

    const book = new ExcelJS.Workbook();
    await book.xlsx.load(Buffer.concat(chunks) as unknown as Parameters<typeof book.xlsx.load>[0]);
    const sheet = book.getWorksheet('Visitor register');
    expect(sheet?.rowCount).toBe(total + 1);
    const badges = sheet?.getColumn(1).values.slice(2) ?? [];
    expect(badges).toEqual(visits.map((v) => v.badgeNo));
    // Mobile numbers stay masked in the file.
    expect(sheet?.getRow(2).getCell(7).text).not.toContain('9876543210');
  });
});
