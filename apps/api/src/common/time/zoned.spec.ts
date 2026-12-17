/**
 * @file zoned.spec.ts
 * @module common/time
 *
 * Unit tests of the site-timezone helpers (IST, +05:30, the demo site's zone).
 */
import { describe, expect, it } from 'vitest';
import { addDays, localDate, startOfLocalDay, zoneOffsetMs } from './zoned.js';

describe('zoned time helpers', () => {
  it('computes the IST offset and local date', () => {
    expect(zoneOffsetMs('Asia/Kolkata', new Date('2026-12-17T20:00:00Z'))).toBe(330 * 60_000);
    // 20:00 UTC is 01:30 the next day in IST.
    expect(localDate(new Date('2026-12-17T20:00:00Z'), 'Asia/Kolkata')).toBe('2026-12-18');
  });

  it('finds the UTC instant of local midnight', () => {
    expect(startOfLocalDay('2026-12-18', 'Asia/Kolkata').toISOString()).toBe(
      '2026-12-17T18:30:00.000Z',
    );
  });

  it('adds days across month ends', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
  });
});
