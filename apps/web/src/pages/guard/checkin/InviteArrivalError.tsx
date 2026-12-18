/**
 * @file pages/guard/checkin/InviteArrivalError.tsx
 * @module web/pages/guard/checkin
 *
 * The message shown when the check-in of a pre-invited person is refused (ADR-038): the API's 409s
 * INVITE_MISMATCH (which field differs), INVITE_NOT_ARRIVABLE (too early or missed, with the time
 * the invite opens or closed), INVITE_NOT_ACTIVE and WATCHLIST_BLOCKED, in plain language, with a
 * button back to the expected list (and a walk-in hint where that is allowed). Any other error
 * falls back to the generic text. Props: `error`. Governing permission: visit.checkin.
 */
import { Alert, Button } from 'antd';
import { Link } from 'react-router';
import { ApiRequestError } from '@/api/client';
import { errorLabelKey } from '@/api/errors';
import { fmtTime } from '@/features/invites/inviteFormat';
import type { LabelKey } from '@/i18n/en';
import { useLabels } from '@/i18n/labels';

/** The refusal message with a way back to the list. */
export function InviteArrivalError({ error }: { error: unknown }) {
  const t = useLabels();
  let text: string;
  if (error instanceof ApiRequestError && error.code === 'INVITE_MISMATCH') {
    const field = (error.details as { field?: string } | undefined)?.field;
    const key: LabelKey =
      field === 'hostEmployeeId'
        ? 'inv.err.mismatch.hostEmployeeId'
        : field === 'visitorTypeId'
          ? 'inv.err.mismatch.visitorTypeId'
          : 'inv.err.mismatch.default';
    text = t(key);
  } else if (error instanceof ApiRequestError && error.code === 'INVITE_NOT_ARRIVABLE') {
    const d = (error.details ?? {}) as { state?: string; opensAt?: string; closesAt?: string };
    if (d.state === 'TOO_EARLY' && d.opensAt) {
      text = t('inv.err.notArrivable.TOO_EARLY', { time: fmtTime(d.opensAt) });
    } else if (d.state === 'MISSED' && d.closesAt) {
      text = t('inv.err.notArrivable.MISSED', { time: fmtTime(d.closesAt) });
    } else {
      text = t('inv.err.notArrivable.default');
    }
  } else {
    text = t(errorLabelKey(error));
  }
  return (
    <Alert
      type="error"
      showIcon
      role="alert"
      title={text}
      style={{ marginTop: 16 }}
      action={
        <Link to="/guard/expected">
          <Button size="large">{t('inv.arrive.backToList')}</Button>
        </Link>
      }
    />
  );
}
