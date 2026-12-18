/**
 * @file features/approvals/approvalChainModel.spec.ts
 * @module web/features/approvals
 *
 * Unit tests of the approval chain grouping: any-of steps, outcomes, the open step and due time.
 */
import { describe, expect, it } from 'vitest';
import type { ApprovalChainStep } from '@entrygate/shared';
import {
  callerCanDecide,
  currentStep,
  groupChainSteps,
  secondsUntil,
  stepOutcome,
  waitingDeadline,
} from './approvalChainModel';

let n = 0;
const row = (over: Partial<ApprovalChainStep>): ApprovalChainStep => ({
  id: `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`,
  stepIndex: 0,
  approverType: 'HOST',
  approverLabel: 'Asha Rao',
  status: 'PENDING',
  dueAt: null,
  decidedAt: null,
  canDecide: false,
  ...over,
});

describe('stepOutcome', () => {
  it('lets a decision win over skipped siblings', () => {
    expect(stepOutcome([row({ status: 'APPROVED' }), row({ status: 'SKIPPED' })])).toBe('APPROVED');
    expect(stepOutcome([row({ status: 'SKIPPED' }), row({ status: 'REJECTED' })])).toBe('REJECTED');
  });
  it('is pending while any row is open', () => {
    expect(stepOutcome([row({ status: 'TIMED_OUT' }), row({ status: 'PENDING' })])).toBe('PENDING');
  });
  it('reports steps that ended without an answer', () => {
    expect(stepOutcome([row({ status: 'TIMED_OUT' })])).toBe('TIMED_OUT');
    expect(stepOutcome([row({ status: 'SKIPPED' })])).toBe('SKIPPED');
    expect(stepOutcome([row({ status: 'CANCELLED' })])).toBe('CANCELLED');
  });
});

describe('groupChainSteps', () => {
  const steps = [
    row({
      stepIndex: 1,
      status: 'PENDING',
      approverType: 'HOST_MANAGER',
      dueAt: '2026-12-18T10:10:00Z',
    }),
    row({ stepIndex: 0, status: 'TIMED_OUT', dueAt: '2026-12-18T10:05:00Z' }),
    row({
      stepIndex: 1,
      status: 'PENDING',
      approverType: 'ROLE',
      dueAt: '2026-12-18T10:08:00Z',
      canDecide: true,
    }),
  ];
  const groups = groupChainSteps({ steps });

  it('orders steps and groups any-of rows', () => {
    expect(groups.map((g) => [g.stepIndex, g.rows.length, g.outcome])).toEqual([
      [0, 1, 'TIMED_OUT'],
      [1, 2, 'PENDING'],
    ]);
  });
  it('takes the earliest open due time and finds the open step', () => {
    expect(groups[1]?.dueAt).toBe('2026-12-18T10:08:00Z');
    expect(currentStep(groups)?.stepIndex).toBe(1);
    expect(callerCanDecide(groups)).toBe(true);
  });
  it('handles an empty chain', () => {
    expect(groupChainSteps({ steps: [] })).toEqual([]);
    expect(currentStep([])).toBeNull();
    expect(callerCanDecide([])).toBe(false);
  });
});

describe('secondsUntil', () => {
  it('counts down, goes negative and treats no timer as null', () => {
    const now = Date.parse('2026-12-18T10:00:00Z');
    expect(secondsUntil('2026-12-18T10:01:30Z', now)).toBe(90);
    expect(secondsUntil('2026-12-18T09:59:00Z', now)).toBe(-60);
    expect(secondsUntil(null, now)).toBeNull();
  });
});

describe('waitingDeadline', () => {
  const base = {
    approvals: [] as { decision: string; dueAt?: string | null }[],
    approvalRequestedAt: '2026-12-18T10:00:00.000Z',
    createdAt: '2026-12-18T09:59:00.000Z',
  };
  it('prefers the open chain step, then the pending row, then the configured default', () => {
    expect(waitingDeadline('2026-12-18T10:05:00Z', base, 3)).toBe('2026-12-18T10:05:00Z');
    expect(
      waitingDeadline(
        null,
        { ...base, approvals: [{ decision: 'PENDING', dueAt: '2026-12-18T10:02:00Z' }] },
        3,
      ),
    ).toBe('2026-12-18T10:02:00Z');
    expect(waitingDeadline(null, base, 3)).toBe('2026-12-18T10:03:00.000Z');
  });
  it('has no deadline without any timer', () => {
    expect(waitingDeadline(null, base, null)).toBeNull();
  });
});
