/**
 * @file offline/insideCopy.spec.ts
 * @module web/offline
 *
 * The offline "Inside now" copy (SYSTEM_DESIGN §9.2): only names, type, host, badge and check-in
 * time are kept (no photo id, phone number or QR token), the save is throttled, the copy survives
 * a restart for the same user, belongs to one user, and is cleared on logout.
 */
import { describe, expect, it } from 'vitest';
import type { VisitSummary } from '@entrygate/shared';
import {
  COPY_REFRESH_MS,
  createInsideCopy,
  toInsideRows,
  type InsideCopyRecord,
} from './insideCopy';
import { createMemoryStore } from './recordStore';

/** A visit as the API returns it, with the personal fields the copy must drop. */
function visit(id: string, name: string, badgeNo: string | null): VisitSummary {
  return {
    id,
    status: 'CHECKED_IN',
    badgeNo,
    qrToken: 'q'.repeat(32),
    visitor: {
      id: 'v-' + id,
      fullName: name,
      mobileMasked: 'XXXXXX3210',
      // Full number as an admin/host receives it (ADR-049): must never reach the copy.
      mobile: '9876543210',
      photoFileId: 'photo-' + id,
    },
    visitorType: { id: 't1', code: 'GUEST', name: 'Guest', color: '#1677ff' },
    host: { id: 'h1', name: 'Asha Rao', department: null },
    purpose: 'Meeting',
    gateIn: null,
    gateOut: null,
    createdAt: '2026-12-18T09:00:00.000Z',
    checkInAt: '2026-12-18T09:05:00.000Z',
    checkOutAt: null,
    expectedOutAt: null,
    overstay: false,
    approvalRequestedAt: null,
  };
}

describe('toInsideRows', () => {
  it('keeps name, type, host, badge and time; drops photo, QR token and phone', () => {
    const [row] = toInsideRows([visit('1', 'Ravi Kumar', '7')]);
    expect(row).toEqual({
      id: '1',
      fullName: 'Ravi Kumar',
      typeName: 'Guest',
      typeColor: '#1677ff',
      hostName: 'Asha Rao',
      badgeNo: '7',
      checkInAt: '2026-12-18T09:05:00.000Z',
      overstay: false,
    });
    expect(JSON.stringify(row)).not.toMatch(/photo|XXXXXX|qrToken/);
  });

  it('adds the masked mobile only for the live printout', () => {
    expect(toInsideRows([visit('1', 'Ravi', null)], true)[0]?.mobileMasked).toBe('XXXXXX3210');
  });

  it('never copies the full mobile, not even for the live printout (ADR-049)', () => {
    for (const withMobile of [false, true]) {
      expect(JSON.stringify(toInsideRows([visit('1', 'Ravi', null)], withMobile))).not.toContain(
        '9876543210',
      );
    }
  });
});

describe('inside copy keeper', () => {
  const clockAt = (ms: number) => () => new Date(Date.parse('2026-12-18T10:00:00Z') + ms);

  it('saves and reloads the copy for the same user after a restart', async () => {
    const store = createMemoryStore<InsideCopyRecord>();
    const first = createInsideCopy({ store, now: clockAt(0) });
    await first.save('u1', toInsideRows([visit('1', 'Ravi Kumar', '7')]));
    const restarted = createInsideCopy({ store });
    const copy = await restarted.load('u1');
    expect(copy?.rows.map((r) => r.fullName)).toEqual(['Ravi Kumar']);
    expect(copy?.savedAt).toBe('2026-12-18T10:00:00.000Z');
  });

  it('does not show or keep another user’s copy', async () => {
    const store = createMemoryStore<InsideCopyRecord>();
    await createInsideCopy({ store }).save('u1', toInsideRows([visit('1', 'Ravi', null)]));
    const other = createInsideCopy({ store });
    expect(await other.load('u2')).toBeNull();
    expect(await store.getAll()).toHaveLength(0);
  });

  it('skips a save of the same people within the refresh interval, but not a changed list', async () => {
    const store = createMemoryStore<InsideCopyRecord>();
    let t = 0;
    const keeper = createInsideCopy({ store, now: () => clockAt(t)() });
    await keeper.save('u1', toInsideRows([visit('1', 'Ravi', null)]));
    t = 5000;
    await keeper.save('u1', toInsideRows([visit('1', 'Ravi', null)]));
    expect(keeper.store.get()?.savedAt).toBe('2026-12-18T10:00:00.000Z');
    await keeper.save('u1', toInsideRows([visit('1', 'Ravi', null), visit('2', 'Sita', null)]));
    expect(keeper.store.get()?.rows).toHaveLength(2);
    t = 5000 + COPY_REFRESH_MS;
    await keeper.save('u1', toInsideRows([visit('1', 'Ravi', null), visit('2', 'Sita', null)]));
    expect(keeper.store.get()?.savedAt).toBe(new Date(clockAt(t)()).toISOString());
  });

  it('is removed on logout', async () => {
    const store = createMemoryStore<InsideCopyRecord>();
    const keeper = createInsideCopy({ store });
    await keeper.save('u1', toInsideRows([visit('1', 'Ravi', null)]));
    await keeper.clear();
    expect(keeper.store.get()).toBeNull();
    expect(await keeper.loadAny()).toBeNull();
    expect(await store.getAll()).toHaveLength(0);
  });
});
