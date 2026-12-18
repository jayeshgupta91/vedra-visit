/**
 * @file features/ring/DecisionNoticeBanner.tsx
 * @module web/features/ring
 *
 * Shows the notice of `decisionNotice.ts` ("Approved. It has gone to the next approver.") as a
 * banner under the host header for 6 seconds. Mounted by `ApprovalRinger` (host layout), which
 * outlives the approval cards. Governing permission: approval.decide (host area).
 */
import { useEffect } from 'react';
import { Alert } from 'antd';
import { useLabels } from '@/i18n/labels';
import { clearDecisionNotice, useDecisionNotice } from './decisionNotice';

/** How long the banner stays (ms). */
const VISIBLE_MS = 6000;

/** The banner, or nothing. */
export function DecisionNoticeBanner() {
  const t = useLabels();
  const notice = useDecisionNotice();
  const at = notice?.at;
  useEffect(() => {
    if (at === undefined) return undefined;
    const id = window.setTimeout(clearDecisionNotice, VISIBLE_MS);
    return () => window.clearTimeout(id);
  }, [at]);
  if (!notice) return null;
  return (
    <div
      style={{
        position: 'fixed',
        top: 'max(8px, env(safe-area-inset-top))',
        insetInline: 12,
        zIndex: 1500,
      }}
    >
      <Alert
        type="success"
        showIcon
        closable={{ onClose: clearDecisionNotice }}
        role="status"
        title={t('approval.sentToNext')}
      />
    </div>
  );
}
