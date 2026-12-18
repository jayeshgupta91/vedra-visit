/**
 * @file features/ring/decisionNotice.ts
 * @module web/features/ring
 *
 * A one-line notice after a host decision that is not the end of the story. In a SEQUENTIAL
 * approval chain (ADR-034) "Approve" answers only the host's own step: the visit stays
 * PENDING_APPROVAL and goes to the next approver (audit `APPROVAL.STEP_APPROVED`). The approvals
 * list drops the card at once, so the confirmation lives here, in a small store that the always
 * mounted `ApprovalRinger` shows for a few seconds. Holds a kind only, no personal data.
 */
import { createStore, useStore } from '@/pwa/store';

/** What the notice says. */
export type DecisionNoticeKind = 'NEXT_APPROVER';

/** A notice with its timestamp (a repeated notice restarts the timer). */
export interface DecisionNotice {
  kind: DecisionNoticeKind;
  at: number;
}

const store = createStore<DecisionNotice | null>(null);

/**
 * Whether a decision response means "recorded, now with the next approver": the host approved
 * but the visit is still waiting for approval.
 *
 * @param decision - What the host chose.
 * @param status - Visit status in the response.
 */
export function isSentToNextApprover(decision: 'APPROVE' | 'REJECT', status: string): boolean {
  return decision === 'APPROVE' && status === 'PENDING_APPROVAL';
}

/** Shows a notice. */
export function showDecisionNotice(kind: DecisionNoticeKind, now: number = Date.now()): void {
  store.set({ kind, at: now });
}

/** Hides the notice. */
export function clearDecisionNotice(): void {
  store.set(null);
}

/** The current notice, or null. */
export function useDecisionNotice(): DecisionNotice | null {
  return useStore(store);
}
