/**
 * @file scheduler-timing.spec.ts
 * @module scheduler
 *
 * Unit tests of the scheduler's time arithmetic (ADR-034): nightly run planning across days and
 * zones, overstay slots (the dedupe key that stops double planning), retry backoff and the
 * final failure, local clock facts and quiet-hour windows.
 */
import { describe, expect, it } from 'vitest';
import {
  BASE_RETRY_DELAY_MS,
  MAX_RETRY_DELAY_MS,
  afterFailure,
  inWindow,
  localClock,
  nextNightlyRun,
  overstaySlot,
  retryDelayMs,
} from './scheduler-timing.js';

describe('nextNightlyRun', () => {
  it('plans today at the hour when it is still ahead (IST)', () => {
    // 2026-12-18 00:30 IST = 2026-12-17 19:00Z; 02:00 IST = 20:30Z.
    const r = nextNightlyRun(new Date('2026-12-17T19:00:00Z'), 'Asia/Kolkata', 2);
    expect(r).toEqual({ runAt: new Date('2026-12-17T20:30:00Z'), date: '2026-12-18' });
  });

  it('plans tomorrow once the hour has passed, and never "now"', () => {
    const now = new Date('2026-12-17T20:30:00Z'); // exactly 02:00 IST
    const r = nextNightlyRun(now, 'Asia/Kolkata', 2);
    expect(r).toEqual({ runAt: new Date('2026-12-18T20:30:00Z'), date: '2026-12-19' });
  });

  it('keeps the local hour across a DST change', () => {
    // Europe/London switches to BST on 2027-03-28 at 01:00Z.
    const r = nextNightlyRun(new Date('2027-03-28T00:30:00Z'), 'Europe/London', 3);
    expect(r.runAt.toISOString()).toBe('2027-03-28T02:00:00.000Z');
  });
});

describe('overstaySlot', () => {
  it('maps every instant of a 5-minute slot to the same run time and dedupe key', () => {
    const a = overstaySlot(new Date('2026-12-18T05:01:10Z'));
    const b = overstaySlot(new Date('2026-12-18T05:04:59.999Z'));
    expect(a).toEqual(b);
    expect(a.runAt.toISOString()).toBe('2026-12-18T05:00:00.000Z');
    expect(a.dedupeKey).toBe('OVERSTAY_SCAN:2026-12-18T05:00:00.000Z');
    expect(overstaySlot(new Date('2026-12-18T05:05:00Z')).dedupeKey).not.toBe(a.dedupeKey);
  });
});

describe('retries', () => {
  it('doubles the delay from 30 s and caps it at an hour', () => {
    expect(retryDelayMs(1)).toBe(BASE_RETRY_DELAY_MS);
    expect(retryDelayMs(2)).toBe(2 * BASE_RETRY_DELAY_MS);
    expect(retryDelayMs(3)).toBe(4 * BASE_RETRY_DELAY_MS);
    expect(retryDelayMs(50)).toBe(MAX_RETRY_DELAY_MS);
  });

  it('retries until maxAttempts, then fails for good', () => {
    const now = new Date('2026-12-18T05:00:00Z');
    expect(afterFailure(1, 3, now)).toEqual({ status: 'PENDING', runAt: new Date(now.getTime() + BASE_RETRY_DELAY_MS) });
    expect(afterFailure(3, 3, now)).toEqual({ status: 'FAILED' });
    expect(afterFailure(1, 1, now)).toEqual({ status: 'FAILED' });
  });
});

describe('local clock and windows', () => {
  it('gives the local hour and ISO weekday', () => {
    // Fri 2026-12-18 05:00Z = 10:30 IST, Friday.
    expect(localClock(new Date('2026-12-18T05:00:00Z'), 'Asia/Kolkata')).toEqual({ hour: 10, minute: 30, dayOfWeek: 5 });
    // Sun 2026-12-20 18:30Z = Mon 00:00 IST.
    expect(localClock(new Date('2026-12-20T18:30:00Z'), 'Asia/Kolkata').dayOfWeek).toBe(1);
  });

  it('handles windows inside a day, across midnight, and empty windows', () => {
    expect(inWindow({ hour: 10, minute: 0 }, '09:00', '18:00')).toBe(true);
    expect(inWindow({ hour: 18, minute: 0 }, '09:00', '18:00')).toBe(false);
    expect(inWindow({ hour: 23, minute: 30 }, '22:00', '06:00')).toBe(true);
    expect(inWindow({ hour: 5, minute: 59 }, '22:00', '06:00')).toBe(true);
    expect(inWindow({ hour: 12, minute: 0 }, '22:00', '06:00')).toBe(false);
    expect(inWindow({ hour: 12, minute: 0 }, '08:00', '08:00')).toBe(false);
  });
});
