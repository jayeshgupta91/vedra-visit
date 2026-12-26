/**
 * @file features/reports/ExportButton.tsx
 * @module web/features/reports
 *
 * "Export Excel" of the Reports page: the same dates and filters as the screen, and the button
 * says how many visits the file will hold (never more than the API's cap). Failures are shown in
 * plain language through `onError`. Props: `query`, `total` (undefined while unknown), `disabled`, `onError`.
 * Governing permission: report.export (nothing is rendered without it).
 */
import { useState } from 'react';
import { Button } from 'antd';
import { DownloadOutlined } from '@ant-design/icons';
import type { ReportQuery } from '@entrygate/shared';
import { errorLabelKey } from '@/api/errors';
import { downloadReportExport } from '@/api/reports';
import { Can } from '@/auth/Can';
import { useLabels } from '@/i18n/labels';
import { MAX_EXPORT_ROWS } from './reportModel';

/** Props of {@link ExportButton}. */
export interface ExportButtonProps {
  query: ReportQuery;
  total: number | undefined;
  disabled: boolean;
  /** The failure as text, or null when a new attempt starts. */
  onError: (message: string | null) => void;
}

/** The download button. */
export function ExportButton({ query, total, disabled, onError }: ExportButtonProps) {
  const t = useLabels();
  const [busy, setBusy] = useState(false);
  const inFile = total === undefined ? undefined : Math.min(total, MAX_EXPORT_ROWS);

  const download = async () => {
    setBusy(true);
    onError(null);
    try {
      await downloadReportExport(query);
    } catch (error) {
      onError(t(errorLabelKey(error)));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Can permission="report.export">
      <Button
        type="primary"
        size="large"
        icon={<DownloadOutlined />}
        loading={busy}
        disabled={disabled || total === 0}
        onClick={() => void download()}
      >
        {inFile === undefined
          ? t('reports.export')
          : inFile === 1
            ? t('reports.exportOne')
            : t('reports.exportCount', { count: inFile })}
      </Button>
    </Can>
  );
}
