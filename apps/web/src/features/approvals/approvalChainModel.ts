/**
 * @file features/approvals/approvalChainModel.ts
 * @module web/features/approvals
 *
 * Pure helpers behind the approval chain view (SYSTEM_DESIGN §6.4/§6.5, ADR-034): the API returns
 * one row per approver; rows of the same `stepIndex` are an any-of step (the first answer decides,
 * the others become SKIPPED). This groups them into steps, derives one outcome per step and finds
 * the step that is open now and when it times out. No React, no network: unit-tested in
 * `approvalChainModel.spec.ts`.
 */
import type { ApprovalChain, ApprovalChainStep } from '@entrygate/shared';

/** Outcome of a whole step (all its approver rows together). */
export type StepOutcome =
  'APPROVED' | 'REJECTED' | 'PENDING' | 'TIMED_OUT' | 'SKIPPED' | 'CANCELLED';

/** One step of the chain: the approver rows that share a step index. */
export interface ChainStepGroup {
  /** 0-based step index. */
  stepIndex: number;
  /** The approver rows (any-of), in the order the server returned them. */
  rows: readonly ApprovalChainStep[];
  /** One outcome for the step. */
  outcome: StepOutcome;
  /** The step's due time: the earliest `dueAt` among its open rows, else the rows' shared `dueAt`. */
  dueAt: string | null;
  /** The row that decided the step (APPROVED or REJECTED), if any. */
  decidedRow: ApprovalChainStep | null;
}

/**
 * Derives a step's outcome from its rows. A decision beats everything; an open row means the step
 * is still waiting; otherwise the step ended without a decision (timeout, skipped, cancelled).
 *
 * @param rows - The approver rows of one step.
 */
export function stepOutcome(rows: readonly ApprovalChainStep[]): StepOutcome {
  if (rows.some((r) => r.status === 'REJECTED')) return 'REJECTED';
  if (rows.some((r) => r.status === 'APPROVED')) return 'APPROVED';
  if (rows.some((r) => r.status === 'PENDING')) return 'PENDING';
  if (rows.some((r) => r.status === 'TIMED_OUT')) return 'TIMED_OUT';
  if (rows.every((r) => r.status === 'SKIPPED')) return 'SKIPPED';
  return 'CANCELLED';
}

/**
 * Groups a chain's rows into ordered steps.
 *
 * @param chain - `GET /approvals/visit/:visitId`.
 * @returns Steps in index order; empty when the chain has no rows (no approval was needed).
 */
export function groupChainSteps(chain: Pick<ApprovalChain, 'steps'>): ChainStepGroup[] {
  const byIndex = new Map<number, ApprovalChainStep[]>();
  for (const row of chain.steps) {
    const list = byIndex.get(row.stepIndex) ?? [];
    list.push(row);
    byIndex.set(row.stepIndex, list);
  }
  return [...byIndex.entries()]
    .sort(([a], [b]) => a - b)
    .map(([stepIndex, rows]) => {
      const outcome = stepOutcome(rows);
      const open = rows.filter((r) => r.status === 'PENDING' && r.dueAt);
      const pool = open.length > 0 ? open : rows.filter((r) => r.dueAt);
      const dueAt =
        pool.map((r) => r.dueAt as string).sort((a, b) => a.localeCompare(b))[0] ?? null;
      const decidedRow =
        rows.find((r) => r.status === 'APPROVED' || r.status === 'REJECTED') ?? null;
      return { stepIndex, rows, outcome, dueAt, decidedRow };
    });
}

/**
 * The step that is waiting for an answer now.
 *
 * @param steps - Result of {@link groupChainSteps}.
 * @returns The first PENDING step, or null (decided, timed out for good, or no approval).
 */
export function currentStep(steps: readonly ChainStepGroup[]): ChainStepGroup | null {
  return steps.find((s) => s.outcome === 'PENDING') ?? null;
}

/**
 * Whether the signed-in user may decide one of the open rows right now (`canDecide` is computed by
 * the server for the caller).
 */
export function callerCanDecide(steps: readonly ChainStepGroup[]): boolean {
  const open = currentStep(steps);
  return !!open && open.rows.some((r) => r.status === 'PENDING' && r.canDecide);
}

/**
 * Seconds until a due time, negative once it has passed.
 *
 * @param dueAt - ISO time or null (no timer).
 * @param now - Current time in ms (injectable for tests).
 * @returns Whole seconds, or null without a timer.
 */
export function secondsUntil(dueAt: string | null, now: number = Date.now()): number | null {
  if (!dueAt) return null;
  return Math.ceil((new Date(dueAt).getTime() - now) / 1000);
}

/**
 * When the guard's waiting-screen countdown ends: the open approval step's due time from the
 * chain, else the earliest pending row's `dueAt` of the visit detail (Step 5+), else
 * `approval.defaultTimeoutMinutes` after the request, else null (no time limit: count up).
 *
 * @param stepDueAt - Due time of the open chain step, or null (chain not loaded or no timer).
 * @param visit - The visit's approval rows and request time.
 * @param defaultTimeoutMinutes - `approval.defaultTimeoutMinutes`, or null.
 * @returns An ISO time or null.
 */
export function waitingDeadline(
  stepDueAt: string | null,
  visit: {
    approvals: readonly { decision: string; dueAt?: string | null }[];
    approvalRequestedAt: string | null;
    createdAt: string;
  },
  defaultTimeoutMinutes: number | null,
): string | null {
  if (stepDueAt) return stepDueAt;
  const rowDue = visit.approvals
    .filter((a) => a.decision === 'PENDING' && a.dueAt)
    .map((a) => a.dueAt as string)
    .sort()[0];
  if (rowDue) return rowDue;
  if (defaultTimeoutMinutes === null) return null;
  const since = new Date(visit.approvalRequestedAt ?? visit.createdAt).getTime();
  return new Date(since + defaultTimeoutMinutes * 60_000).toISOString();
}
