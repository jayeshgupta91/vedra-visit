/**
 * @file visit-state.spec.ts
 * @module visits
 *
 * Unit tests of the visit state machine (SYSTEM_DESIGN §15: "state machine" coverage).
 */
import { VISIT_STATUSES, VisitStatus } from '@entrygate/shared';
import { describe, expect, it } from 'vitest';
import {
  InvalidTransitionError,
  assertTransition,
  canTransition,
  isOverstay,
  pendingExpiryCutoff,
} from './visit-state.js';

describe('visit state machine', () => {
  it('lets a new visit start pending, checked in or blocked only', () => {
    expect(canTransition(null, VisitStatus.PENDING_APPROVAL)).toBe(true);
    expect(canTransition(null, VisitStatus.CHECKED_IN)).toBe(true);
    expect(canTransition(null, VisitStatus.BLOCKED)).toBe(true);
    expect(canTransition(null, VisitStatus.CHECKED_OUT)).toBe(false);
    expect(canTransition(null, VisitStatus.REJECTED)).toBe(false);
  });

  it('pending → checked in, rejected or expired', () => {
    expect(canTransition(VisitStatus.PENDING_APPROVAL, VisitStatus.EXPIRED)).toBe(true);
    // Only a waiting request can expire.
    for (const from of VISIT_STATUSES.filter((s) => s !== VisitStatus.PENDING_APPROVAL)) {
      expect(canTransition(from, VisitStatus.EXPIRED)).toBe(false);
    }
    expect(canTransition(null, VisitStatus.EXPIRED)).toBe(false);
    expect(canTransition(VisitStatus.PENDING_APPROVAL, VisitStatus.CHECKED_IN)).toBe(true);
    expect(canTransition(VisitStatus.PENDING_APPROVAL, VisitStatus.REJECTED)).toBe(true);
    expect(canTransition(VisitStatus.PENDING_APPROVAL, VisitStatus.CHECKED_OUT)).toBe(false);
  });

  it('checked in → checked out only', () => {
    for (const to of VISIT_STATUSES) {
      expect(canTransition(VisitStatus.CHECKED_IN, to)).toBe(to === VisitStatus.CHECKED_OUT);
    }
  });

  it('final states allow nothing', () => {
    for (const from of [
      VisitStatus.CHECKED_OUT,
      VisitStatus.REJECTED,
      VisitStatus.BLOCKED,
      VisitStatus.CANCELLED,
      VisitStatus.NO_SHOW,
      VisitStatus.EXPIRED,
    ]) {
      for (const to of VISIT_STATUSES) expect(canTransition(from, to)).toBe(false);
    }
  });

  it('invited → arrival (pending / checked in / blocked), cancelled or no-show only', () => {
    const allowed = new Set<string>([
      VisitStatus.PENDING_APPROVAL,
      VisitStatus.CHECKED_IN,
      VisitStatus.BLOCKED,
      VisitStatus.CANCELLED,
      VisitStatus.NO_SHOW,
    ]);
    for (const to of VISIT_STATUSES) {
      expect(canTransition(VisitStatus.INVITED, to)).toBe(allowed.has(to));
    }
    // A walk-in can never start cancelled / no-show: those exist only for invited people.
    expect(canTransition(null, VisitStatus.CANCELLED)).toBe(false);
    expect(canTransition(null, VisitStatus.NO_SHOW)).toBe(false);
  });

  it('assertTransition throws InvalidTransitionError', () => {
    expect(() => assertTransition(VisitStatus.CHECKED_OUT, VisitStatus.CHECKED_IN)).toThrow(
      InvalidTransitionError,
    );
    expect(() => assertTransition(VisitStatus.CHECKED_IN, VisitStatus.CHECKED_OUT)).not.toThrow();
  });

  it('derives overstay', () => {
    const now = new Date('2026-12-18T10:00:00Z');
    const past = new Date('2026-12-18T09:00:00Z');
    expect(isOverstay({ status: 'CHECKED_IN', expectedOutAt: past }, now)).toBe(true);
    expect(isOverstay({ status: 'CHECKED_OUT', expectedOutAt: past }, now)).toBe(false);
    expect(isOverstay({ status: 'CHECKED_IN', expectedOutAt: null }, now)).toBe(false);
  });
});

describe('pendingExpiryCutoff', () => {
  const tz = 'Asia/Kolkata';
  /** Whether a request made at `requested` is over at `now` (both site-local, +05:30). */
  const over = (requested: string, now: string) =>
    new Date(`${requested}+05:30`) < pendingExpiryCutoff(new Date(`${now}+05:30`), tz);

  it('keeps every request of the site’s current day, however long it waits', () => {
    expect(over('2026-12-20T00:00:00', '2026-12-20T23:59:59')).toBe(false);
    expect(over('2026-12-20T09:00:00', '2026-12-20T23:55:00')).toBe(false);
  });

  it('ends yesterday’s requests right after local midnight, not UTC midnight', () => {
    expect(over('2026-12-20T18:00:00', '2026-12-21T00:00:00')).toBe(true);
    // 04:00 IST on the 21st is still the 20th in UTC; 05:30 IST is UTC midnight.
    expect(over('2026-12-20T18:00:00', '2026-12-21T04:00:00')).toBe(true);
    expect(over('2026-12-21T00:05:00', '2026-12-21T06:00:00')).toBe(false);
  });

  it('lets a late request wait at least 60 minutes', () => {
    expect(over('2026-12-20T23:50:00', '2026-12-21T00:05:00')).toBe(false);
    expect(over('2026-12-20T23:50:00', '2026-12-21T00:49:59')).toBe(false);
    expect(over('2026-12-20T23:50:00', '2026-12-21T00:50:00')).toBe(true);
  });

  it('uses the timezone of the site', () => {
    const now = new Date('2026-12-20T19:30:00Z'); // 01:00 on the 21st in India, 20th in London
    const requested = new Date('2026-12-20T17:00:00Z');
    expect(requested < pendingExpiryCutoff(now, tz)).toBe(true);
    expect(requested < pendingExpiryCutoff(now, 'Europe/London')).toBe(false);
  });
});
