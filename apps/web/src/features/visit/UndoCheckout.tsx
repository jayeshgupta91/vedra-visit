/**
 * @file features/visit/UndoCheckout.tsx
 * @module web/features/visit
 *
 * "Undo check-out" (ROADMAP Step 6, ADR-034): after a check-out made by mistake the guard can take
 * it back until `VisitDetail.checkoutUndoUntil` (`visit.checkoutUndoSeconds` after the check-out,
 * default 2 minutes). The button counts the time left; it asks for a reason of 5 to 300
 * characters (recorded in the audit trail as `VISIT.CHECKOUT_UNDONE`) and calls
 * `POST /visits/:id/checkout/undo`. The visit becomes CHECKED_IN again and its badge works.
 *
 * Failures are explained, not retried: 409 UNDO_WINDOW_PASSED ("too late, check the visitor in
 * again") and 409 INVALID_STATE (someone already changed the visit) hide the button, because
 * pressing it again cannot succeed. Props: `visitId`, `visitorName` (for the text), `until` (ISO
 * time or null), `onUndone`. Governing permission: `visit.checkout` (the caller shows it only then).
 */
import { useState } from 'react';
import { Alert, Button, Input, Modal, Typography } from 'antd';
import { UndoOutlined } from '@ant-design/icons';
import type { VisitSummary } from '@entrygate/shared';
import { ApiRequestError } from '@/api/client';
import { errorLabelKey } from '@/api/errors';
import { UNDO_REASON_MAX, UNDO_REASON_MIN, useUndoCheckout } from '@/api/checkoutUndo';
import { useLabels } from '@/i18n/labels';
import { formatClock } from '@/lib/format';
import { useNow } from '@/lib/useNow';
import { useFormInProgress } from '@/pwa/busy';

/** Props of {@link UndoCheckoutButton}. */
export interface UndoCheckoutButtonProps {
  visitId: string;
  /** Shown in the dialog text. */
  visitorName: string;
  /** End of the undo window (ISO), or null when undo is not available. */
  until: string | null;
  /** Called with the restored visit after a successful undo. */
  onUndone?: (visit: VisitSummary) => void;
}

/** Errors after which pressing the button again can never work. */
function isFinalUndoError(error: unknown): boolean {
  return (
    error instanceof ApiRequestError &&
    (error.code === 'UNDO_WINDOW_PASSED' || error.code === 'INVALID_STATE')
  );
}

/** The Undo button with its countdown and reason dialog (renders nothing once the time is up). */
export function UndoCheckoutButton({
  visitId,
  visitorName,
  until,
  onUndone,
}: UndoCheckoutButtonProps) {
  const t = useLabels();
  const undo = useUndoCheckout();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  useFormInProgress(open && reason !== '');
  const now = useNow(until ? 1000 : null);
  const left = until ? Math.ceil((new Date(until).getTime() - now) / 1000) : 0;
  const closedForGood = undo.isError && isFinalUndoError(undo.error);
  const valid = reason.trim().length >= UNDO_REASON_MIN;

  // Time is up (or undo is off): the dialog may still be open with an error to read.
  if ((left <= 0 || closedForGood) && !open) return null;

  return (
    <>
      <Button
        size="large"
        icon={<UndoOutlined />}
        style={{ minHeight: 56 }}
        disabled={left <= 0}
        onClick={() => {
          undo.reset();
          setOpen(true);
        }}
      >
        {t('undo.button.timer', { time: formatClock(Math.max(0, left)) })}
      </Button>
      <Modal
        open={open}
        title={t('undo.title')}
        onCancel={() => setOpen(false)}
        okText={t('undo.confirm')}
        cancelText={t('common.cancel')}
        okButtonProps={{
          disabled: !valid || closedForGood,
          loading: undo.isPending,
          size: 'large',
        }}
        cancelButtonProps={{ size: 'large' }}
        onOk={() =>
          undo.mutate(
            { id: visitId, reason: reason.trim() },
            {
              onSuccess: (visit) => {
                setOpen(false);
                setReason('');
                onUndone?.(visit);
              },
            },
          )
        }
      >
        <Typography.Paragraph>{t('undo.text', { name: visitorName })}</Typography.Paragraph>
        <Input.TextArea
          autoFocus
          rows={3}
          maxLength={UNDO_REASON_MAX}
          showCount
          value={reason}
          placeholder={t('undo.reason')}
          aria-label={t('undo.reason')}
          onChange={(e) => setReason(e.target.value)}
        />
        {reason.length > 0 && !valid && (
          <Typography.Text type="secondary">{t('undo.tooShort')}</Typography.Text>
        )}
        {undo.isError && (
          <Alert
            type="error"
            showIcon
            style={{ marginTop: 12 }}
            title={t(errorLabelKey(undo.error))}
          />
        )}
      </Modal>
    </>
  );
}
