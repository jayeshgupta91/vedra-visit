/**
 * @file features/audit/AuditExportModal.tsx
 * @module web/features/audit
 *
 * The "Export" dialog of the audit log (admin and auditor): a date range (default: the viewer's
 * current range, else the last 30 days), the viewer's current filters shown as chips, and a
 * format choice (Excel or CSV). "Download" fetches the file with the Bearer token and saves it
 * under the name the server chose (Content-Disposition). Server errors are explained in plain
 * language (`INVALID_RANGE`, `EXPORT_TOO_LARGE`). A note says the export itself is recorded in the
 * audit trail. The body is rendered only while open (`destroyOnHidden`).
 * Props: `open`, `onClose`, `filters`. Governing permission: audit.export (the caller shows the
 * button only with it; the API enforces it).
 */
import { useState } from 'react';
import { Alert, Button, Flex, Form, Input, Modal, Radio, Tag, Typography, message } from 'antd';
import { DownloadOutlined } from '@ant-design/icons';
import { errorLabelKey } from '@/api/errors';
import { downloadAuditExport, useRefreshAuditLog } from '@/api/security';
import type { LabelKey } from '@/i18n/en';
import { useLabels } from '@/i18n/labels';
import {
  buildExportRequest,
  defaultExportValues,
  validateExportRange,
  type ExportFilters,
  type ExportFormValues,
} from './auditExportModel';

/** Props of {@link AuditExportModal}. */
export interface AuditExportModalProps {
  open: boolean;
  onClose: () => void;
  /** The viewer's current filters; repeated in the export. */
  filters: ExportFilters;
}

/** Audit export dialog. */
export function AuditExportModal({ open, onClose, filters }: AuditExportModalProps) {
  const t = useLabels();
  return (
    <Modal
      open={open}
      onCancel={onClose}
      title={t('auditExport.title')}
      footer={null}
      destroyOnHidden
      width={520}
    >
      <ExportForm filters={filters} onClose={onClose} />
    </Modal>
  );
}

function ExportForm({ filters, onClose }: Omit<AuditExportModalProps, 'open'>) {
  const t = useLabels();
  const [messageApi, holder] = message.useMessage();
  const refresh = useRefreshAuditLog();
  const [values, setValues] = useState<ExportFormValues>(() => defaultExportValues(filters));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<LabelKey | undefined>();
  const rangeProblem = validateExportRange(values.from, values.to);

  const set = <K extends keyof ExportFormValues>(key: K, value: ExportFormValues[K]) => {
    setValues((v) => ({ ...v, [key]: value }));
    setError(undefined);
  };

  const submit = async () => {
    const built = buildExportRequest(values, filters);
    if (!built.ok) return setError(built.error);
    setBusy(true);
    setError(undefined);
    try {
      const name = await downloadAuditExport(built.data);
      void messageApi.success(t('auditExport.done', { name }));
      refresh();
      onClose();
    } catch (e) {
      setError(errorLabelKey(e));
    } finally {
      setBusy(false);
    }
  };

  const chips = [
    filters.category && `${t('audit.filter.category')}: ${filters.category}`,
    filters.action && `${t('audit.col.action')}: ${filters.action}`,
    filters.q && `${t('audit.filter.search')}: ${filters.q}`,
  ].filter((c): c is string => !!c);

  return (
    <Form layout="vertical" onFinish={() => void submit()} noValidate>
      {holder}
      <Flex gap={12} wrap>
        <Form.Item label={t('reports.from')} htmlFor="ax-from" style={{ flex: 1, minWidth: 160 }}>
          <Input
            id="ax-from"
            type="date"
            size="large"
            value={values.from}
            status={rangeProblem ? 'error' : undefined}
            onChange={(e) => set('from', e.target.value)}
          />
        </Form.Item>
        <Form.Item label={t('reports.to')} htmlFor="ax-to" style={{ flex: 1, minWidth: 160 }}>
          <Input
            id="ax-to"
            type="date"
            size="large"
            value={values.to}
            status={rangeProblem ? 'error' : undefined}
            onChange={(e) => set('to', e.target.value)}
          />
        </Form.Item>
      </Flex>
      {rangeProblem && (
        <Typography.Text type="danger" role="alert" style={{ display: 'block', marginBottom: 12 }}>
          {t(rangeProblem)}
        </Typography.Text>
      )}

      <Form.Item label={t('auditExport.format')}>
        <Radio.Group
          value={values.format}
          optionType="button"
          buttonStyle="solid"
          size="large"
          onChange={(e) => set('format', e.target.value as ExportFormValues['format'])}
          options={[
            { value: 'xlsx', label: t('auditExport.format.xlsx') },
            { value: 'csv', label: t('auditExport.format.csv') },
          ]}
        />
      </Form.Item>

      <Form.Item label={t('auditExport.filters')}>
        {chips.length > 0 ? (
          <Flex gap={6} wrap>
            {chips.map((c) => (
              <Tag key={c}>{c}</Tag>
            ))}
          </Flex>
        ) : (
          <Typography.Text type="secondary">{t('auditExport.filters.none')}</Typography.Text>
        )}
      </Form.Item>

      <Alert type="info" showIcon title={t('auditExport.note')} style={{ marginBottom: 16 }} />
      {error && <Alert type="error" showIcon title={t(error)} style={{ marginBottom: 16 }} />}

      <Flex gap={8} justify="flex-end">
        <Button size="large" onClick={onClose}>
          {t('common.cancel')}
        </Button>
        <Button
          type="primary"
          size="large"
          htmlType="submit"
          icon={<DownloadOutlined />}
          loading={busy}
          disabled={rangeProblem !== null}
        >
          {t('auditExport.download')}
        </Button>
      </Flex>
    </Form>
  );
}
