/**
 * @file components/ErrorState.tsx
 * @module web/components
 *
 * The one "this could not be loaded" view of every list and page (SYSTEM_DESIGN §9.1: plain-
 * language errors with a way out). The text comes from `errorLabelKey(error)` so an offline
 * device, a time-out and a server error each get their own honest message (ADR-028), and a
 * "Try again" button refetches the failed query. Governing permission: none.
 */
import { Alert, Button } from 'antd';
import type { CSSProperties } from 'react';
import { errorLabelKey } from '@/api/errors';
import { useLabels } from '@/i18n/labels';

/** Props of {@link ErrorState}. */
export interface ErrorStateProps {
  /** Whatever the failed call threw. */
  error: unknown;
  /** Refetch; when given a "Try again" button is shown. */
  onRetry?: () => void;
  /** Disables the button while a retry is running. */
  retrying?: boolean;
  /** Optional spacing from the caller. */
  style?: CSSProperties;
}

/**
 * A plain-language error banner with a Try again action.
 *
 * @param props - See {@link ErrorStateProps}.
 */
export function ErrorState({ error, onRetry, retrying, style }: ErrorStateProps) {
  const t = useLabels();
  return (
    <Alert
      type="error"
      showIcon
      style={style}
      title={t(errorLabelKey(error))}
      action={
        onRetry && (
          <Button size="middle" loading={retrying} onClick={onRetry}>
            {t('common.retry')}
          </Button>
        )
      }
    />
  );
}
