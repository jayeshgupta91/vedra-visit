/**
 * @file config/time-format.spec.ts
 * @module shared/config
 *
 * Times in both formats: padding, noon and midnight, the time zone, and the chart hours.
 */
import { describe, expect, it } from 'vitest';
import { formatClockTime, formatHour } from './time-format.js';

const IST = 'Asia/Kolkata';

describe('formatClockTime', () => {
  it.each([
    ['2026-12-17T09:05:00Z', '02:35 pm', '14:35'],
    ['2026-12-17T03:35:00Z', '09:05 am', '09:05'],
    ['2026-12-17T06:30:00Z', '12:00 pm', '12:00'],
    ['2026-12-17T18:30:00Z', '12:00 am', '00:00'],
  ])('%s is %s or %s in India', (iso, twelve, twentyFour) => {
    expect(formatClockTime(iso, '12h', IST)).toBe(twelve);
    expect(formatClockTime(new Date(iso), '24h', IST)).toBe(twentyFour);
  });

  it('follows the zone', () => {
    expect(formatClockTime('2026-12-17T09:05:00Z', '24h', 'UTC')).toBe('09:05');
  });
});

describe('formatHour', () => {
  it('labels the hours of a day', () => {
    expect([0, 9, 12, 14].map((h) => formatHour(h, '12h'))).toEqual([
      '12 am',
      '9 am',
      '12 pm',
      '2 pm',
    ]);
    expect([0, 9, 14].map((h) => formatHour(h, '24h'))).toEqual(['0', '9', '14']);
  });
});
