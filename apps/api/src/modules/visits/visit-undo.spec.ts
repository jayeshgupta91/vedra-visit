/**
 * @file visit-undo.spec.ts
 * @module visits
 *
 * Unit tests of the check-out helpers added in ROADMAP Step 6 (ADR-034): the undo window and
 * the bounds on an offline device's `clientCheckedOutAt`.
 */
import { VisitStatus } from '@entrygate/shared';
import { describe, expect, it } from 'vitest';
import { CLIENT_CLOCK_SKEW_MS, checkoutUndoWindow, effectiveCheckoutTime } from './visit-state.js';

const OUT = new Date('2026-12-18T05:00:00Z');

describe('checkoutUndoWindow', () => {
  it('is check-out time + the configured seconds', () => {
    expect(checkoutUndoWindow({ status: VisitStatus.CHECKED_OUT, checkOutAt: OUT }, 120)?.toISOString()).toBe(
      '2026-12-18T05:02:00.000Z',
    );
  });

  it('is null when undo is off or the visit is not checked out', () => {
    expect(checkoutUndoWindow({ status: VisitStatus.CHECKED_OUT, checkOutAt: OUT }, 0)).toBeNull();
    expect(checkoutUndoWindow({ status: VisitStatus.CHECKED_IN, checkOutAt: null }, 120)).toBeNull();
    expect(checkoutUndoWindow({ status: VisitStatus.CHECKED_OUT, checkOutAt: null }, 120)).toBeNull();
  });
});

describe('effectiveCheckoutTime', () => {
  const serverNow = new Date('2026-12-18T10:00:00Z');
  const checkInAt = new Date('2026-12-18T04:00:00Z');

  it('uses a plausible device time (offline queue)', () => {
    const clientAt = new Date('2026-12-18T09:15:00Z');
    expect(effectiveCheckoutTime({ serverNow, checkInAt, clientAt, maxHours: 24 })).toEqual({ at: clientAt, usedClientTime: true });
  });

  it('clamps a device clock slightly ahead to the server time', () => {
    const clientAt = new Date(serverNow.getTime() + CLIENT_CLOCK_SKEW_MS - 1000);
    expect(effectiveCheckoutTime({ serverNow, checkInAt, clientAt, maxHours: 24 })).toEqual({ at: serverNow, usedClientTime: true });
  });

  it('falls back to the server time for absurd claims', () => {
    const cases = [
      new Date(serverNow.getTime() + CLIENT_CLOCK_SKEW_MS + 1000), // far future
      new Date('2026-12-18T03:59:00Z'), // before check-in
      new Date('2026-12-16T09:00:00Z'), // older than maxHours
      new Date('invalid'),
      null,
    ];
    for (const clientAt of cases) {
      expect(effectiveCheckoutTime({ serverNow, checkInAt, clientAt, maxHours: 24 })).toEqual({ at: serverNow, usedClientTime: false });
    }
  });
});
