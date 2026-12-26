/**
 * @file features/security/WatchlistStatusModal.tsx
 * @module web/features/security
 *
 * The "Deactivate" / "Reactivate" dialog of a watchlist entry. Removing or restoring someone is a
 * security decision, so a reason is mandatory (3 to 300 characters, validated with the shared
 * `SetWatchlistStatusSchema`) and goes into the audit trail. The dialog explains what changes at
 * the gate. Props: `entry` (null = closed), `onClose`, `onDone`. Governing permission:
 * watchlist.manage (the page).
 */
import { useState } from 'react';
import { Alert, Button, Flex, Input, Modal, Typography } from 'antd';
import type { WatchlistEntry } from '@entrygate/shared';
import { errorLabelKey } from '@/api/errors';
import { useSetWatchlistStatus } from '@/api/security';
import type { LabelKey } from '@/i18n/en';
import { useLabels } from '@/i18n/labels';
import { validateWatchlistStatus, watchlistServerError } from './watchlistModel';
import { useFormInProgress } from '@/pwa/busy';

/** Props of {@link WatchlistStatusModal}. */
export interface WatchlistStatusModalProps {
  /** The entry to deactivate (when active) or reactivate (when inactive); null closes the dialog. */
  entry: WatchlistEntry | null;
  onClose: () => void;
  /** After the change succeeded. */
  onDone: (entry: WatchlistEntry) => void;
  /** "View existing entry" when reactivating is refused because another active entry matches. */
  onViewExisting?: (entryId: string) => void;
}

/** Status dialog. */
export function WatchlistStatusModal({
  entry,
  onClose,
  onDone,
  onViewExisting,
}: WatchlistStatusModalProps) {
  return (
    <Modal open={entry !== null} onCancel={onClose} footer={null} destroyOnHidden closable>
      {entry && (
        <StatusForm
          entry={entry}
          onClose={onClose}
          onDone={onDone}
          onViewExisting={onViewExisting}
        />
      )}
    </Modal>
  );
}

function StatusForm({
  entry,
  onClose,
  onDone,
  onViewExisting,
}: {
  entry: WatchlistEntry;
  onClose: () => void;
  onDone: (entry: WatchlistEntry) => void;
  onViewExisting?: (entryId: string) => void;
}) {
  const t = useLabels();
  const mutation = useSetWatchlistStatus();
  const [reason, setReason] = useState('');
  useFormInProgress(reason !== '');
  const [error, setError] = useState<LabelKey | undefined>();
  const [existingId, setExistingId] = useState<string | undefined>();
  // The dialog flips the CURRENT state: an active entry is deactivated, an inactive one reactivated.
  const activate = !entry.isActive;

  const submit = () => {
    const body = validateWatchlistStatus(activate, reason);
    if (!body.ok) return setError(body.errors.reason ?? 'error.VALIDATION_FAILED');
    mutation.mutate(
      { id: entry.id, body: body.data },
      {
        onSuccess: (saved) => {
          onDone(saved);
          onClose();
        },
        onError: (e) => {
          const mapped = watchlistServerError(e, errorLabelKey(e));
          // Reactivating while another active entry has the same mobile or ID is refused.
          setError(
            mapped.entryId || mapped.key === 'error.WATCHLIST_DUPLICATE'
              ? 'error.WATCHLIST_DUPLICATE.reactivate'
              : mapped.key,
          );
          setExistingId(mapped.entryId);
        },
      },
    );
  };

  return (
    <>
      <Typography.Title level={4} style={{ marginTop: 0 }}>
        {t(activate ? 'watchlist.reactivate.title' : 'watchlist.deactivate.title', {
          name: entry.name,
        })}
      </Typography.Title>
      <Typography.Paragraph>
        {t(activate ? 'watchlist.reactivate.text' : 'watchlist.deactivate.text')}
      </Typography.Paragraph>
      <label htmlFor="wl-status-reason" style={{ fontWeight: 600 }}>
        {t('watchlist.status.reason')}
      </label>
      <Input.TextArea
        id="wl-status-reason"
        autoFocus
        rows={3}
        maxLength={300}
        showCount
        value={reason}
        status={error === 'watchlist.err.reason' ? 'error' : undefined}
        onChange={(e) => {
          setReason(e.target.value);
          setError(undefined);
        }}
      />
      {existingId && onViewExisting && (
        <Button type="link" style={{ paddingLeft: 0 }} onClick={() => onViewExisting(existingId)}>
          {t('watchlist.viewExisting')}
        </Button>
      )}
      {error && <Alert type="error" showIcon title={t(error)} style={{ marginTop: 12 }} />}
      <Flex gap={8} justify="flex-end" style={{ marginTop: 16 }}>
        <Button size="large" onClick={onClose}>
          {t('common.cancel')}
        </Button>
        <Button
          size="large"
          type="primary"
          danger={!activate}
          loading={mutation.isPending}
          onClick={submit}
        >
          {t(activate ? 'watchlist.reactivate' : 'watchlist.deactivate')}
        </Button>
      </Flex>
    </>
  );
}
