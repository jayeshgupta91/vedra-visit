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
} from './visit-state.js';

describe('visit state machine', () => {
  it('lets a new visit start pending, checked in or blocked only', () => {
    expect(canTransition(null, VisitStatus.PENDING_APPROVAL)).toBe(true);
    expect(canTransition(null, VisitStatus.CHECKED_IN)).toBe(true);
    expect(canTransition(null, VisitStatus.BLOCKED)).toBe(true);
    expect(canTransition(null, VisitStatus.CHECKED_OUT)).toBe(false);
    expect(canTransition(null, VisitStatus.REJECTED)).toBe(false);
  });

  it('pending → checked in or rejected', () => {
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
