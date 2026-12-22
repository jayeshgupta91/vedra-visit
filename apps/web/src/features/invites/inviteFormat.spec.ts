/**
 * @file features/invites/inviteFormat.spec.ts
 * @module web/features/invites
 *
 * Unit tests of the invite people-count line: "1 person" vs "N people", and only the parts that
 * are not zero (an expired invite reads "2 people · 2 did not come", not "0 arrived · 0 waiting").
 */
import { describe, expect, it } from 'vitest';
import type { LabelKey } from '@/i18n/en';
import { type LabelVars, resolveLabel } from '@/i18n/labels';
import { fmtWindow, inviteCountsText, toIso } from './inviteFormat';

const t = (key: LabelKey, vars?: LabelVars) => resolveLabel('en', key, vars);

const counts = (
  over: Partial<Record<'total' | 'invited' | 'arrived' | 'cancelled' | 'noShow', number>>,
) => ({
  total: 0,
  invited: 0,
  arrived: 0,
  cancelled: 0,
  noShow: 0,
  ...over,
});

describe('inviteCountsText', () => {
  it('says "1 person" for one and "N people" for more', () => {
    expect(inviteCountsText(t, counts({ total: 1, invited: 1 }))).toBe('1 person · 1 waiting');
    expect(inviteCountsText(t, counts({ total: 3, invited: 3 }))).toBe('3 people · 3 waiting');
  });

  it('shows only the parts that are not zero', () => {
    expect(inviteCountsText(t, counts({ total: 2, noShow: 2 }))).toBe('2 people · 2 did not come');
    expect(
      inviteCountsText(t, counts({ total: 4, arrived: 1, invited: 1, noShow: 1, cancelled: 1 })),
    ).toBe('4 people · 1 arrived · 1 waiting · 1 did not come · 1 removed');
  });
});

describe('fmtWindow', () => {
  it('shows "Any time" for a whole-day window, times otherwise (ADR-057)', () => {
    const day = '2026-12-22';
    expect(fmtWindow(toIso(day, '00:00'), toIso(day, '23:59'), 'कभी भी')).toMatch(
      /22 Dec · कभी भी$/,
    );
    expect(fmtWindow(toIso(day, '00:00'), toIso(day, '23:59'))).toMatch(/· Any time$/);
    expect(fmtWindow(toIso(day, '10:00'), toIso(day, '12:00'))).not.toMatch(/Any time/);
  });
});
