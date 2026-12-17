/**
 * @file features/admin/import/ImportPreview.tsx
 * @module web/features/admin/import
 *
 * Step 2 of the employee import: what the dry run found. Count chips (to create, to update, with
 * errors, PIN logins), a "Show errors only" switch and the rows: a table on wide screens, cards
 * that lead with the errors on a phone. Long files are shown 50 rows at a time ("Show more").
 * Every status has an icon and a word, never colour alone. Pure presentation: the wizard owns the
 * data (`EmployeeImportModal.tsx`); row mapping and filtering are in `importModel.ts`.
 * Governing permission: org.manage (the Employees tab).
 */
import { useState } from 'react';
import { Alert, Button, Card, Empty, Flex, Grid, Switch, Table, Tag, Typography } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import {
  CheckCircleOutlined,
  CloseCircleOutlined,
  EditOutlined,
  PlusCircleOutlined,
} from '@ant-design/icons';
import type { EmployeeImportResult } from '@entrygate/shared';
import { useLabels } from '@/i18n/labels';
import { filterPreview, type PreviewRow } from './importModel';

const PAGE = 50;

/** Chip of a row's outcome. */
export function ImportStatusTag({ status }: { status: PreviewRow['status'] }) {
  const t = useLabels();
  switch (status) {
    case 'create':
      return (
        <Tag color="green" icon={<PlusCircleOutlined />}>
          {t('import.status.create')}
        </Tag>
      );
    case 'update':
      return (
        <Tag color="blue" icon={<EditOutlined />}>
          {t('import.status.update')}
        </Tag>
      );
    default:
      return (
        <Tag color="red" icon={<CloseCircleOutlined />}>
          {t('import.status.error')}
        </Tag>
      );
  }
}

/** One count chip of the summary. */
function Count({ label, value, tone }: { label: string; value: number; tone?: 'error' }) {
  return (
    <Card
      size="small"
      style={{ flex: '1 1 120px', minWidth: 120 }}
      styles={{ body: { padding: '8px 12px' } }}
    >
      <Typography.Text type="secondary" style={{ fontSize: 13 }}>
        {label}
      </Typography.Text>
      <div
        style={{ fontSize: 24, fontWeight: 600 }}
        role="status"
        aria-label={`${label}: ${value}`}
      >
        {tone === 'error' && value > 0 ? (
          <Typography.Text type="danger">{value}</Typography.Text>
        ) : (
          value
        )}
      </div>
    </Card>
  );
}

/** The error lines of one row ("siteCode: Unknown site HQ2"). */
function Problems({ row }: { row: PreviewRow }) {
  if (row.errors.length === 0) return <CheckCircleOutlined aria-hidden style={{ opacity: 0.4 }} />;
  return (
    <ul style={{ margin: 0, paddingLeft: 18 }}>
      {row.errors.map((e, i) => (
        <li key={`${e.field}-${i}`}>
          <strong>{e.field}</strong>: {e.message}
        </li>
      ))}
    </ul>
  );
}

/** Props of {@link ImportPreview}. */
export interface ImportPreviewProps {
  counts: EmployeeImportResult['counts'];
  rows: readonly PreviewRow[];
}

/** Counts, the errors-only switch and the row list of a dry run. */
export function ImportPreview({ counts, rows }: ImportPreviewProps) {
  const t = useLabels();
  const screens = Grid.useBreakpoint();
  const narrow = !screens.md;
  const [errorsOnly, setErrorsOnly] = useState(false);
  const [limit, setLimit] = useState(PAGE);
  const filtered = filterPreview(rows, errorsOnly);
  const shown = filtered.slice(0, limit);

  const columns: ColumnsType<PreviewRow> = [
    { title: t('import.col.row'), dataIndex: 'row', width: 70 },
    { title: t('users.col.code'), dataIndex: 'code', width: 110 },
    { title: t('users.col.name'), dataIndex: 'name', width: 200 },
    {
      title: t('users.col.status'),
      width: 140,
      render: (_, r) => <ImportStatusTag status={r.status} />,
    },
    { title: t('import.col.problems'), render: (_, r) => <Problems row={r} /> },
  ];

  return (
    <Flex vertical gap={12}>
      <Flex gap={8} wrap>
        <Count label={t('import.count.create')} value={counts.create} />
        <Count label={t('import.count.update')} value={counts.update} />
        <Count label={t('import.count.error')} value={counts.error} tone="error" />
        <Count label={t('import.count.pin')} value={counts.pinLogins} />
      </Flex>

      {counts.error > 0 ? (
        <Alert
          type="error"
          showIcon
          title={t('import.errors.title', { n: counts.error, total: rows.length })}
          description={t('import.errors.text')}
        />
      ) : (
        <Alert type="success" showIcon title={t('import.ok')} />
      )}

      <Flex align="center" gap={8}>
        <Switch
          checked={errorsOnly}
          onChange={(v) => {
            setErrorsOnly(v);
            setLimit(PAGE);
          }}
          aria-label={t('import.errorsOnly')}
        />
        <Typography.Text>{t('import.errorsOnly')}</Typography.Text>
      </Flex>

      {filtered.length === 0 ? (
        <Empty description={t('import.noErrors')} />
      ) : narrow ? (
        <Flex vertical gap={8}>
          {shown.map((r) => (
            <Card key={r.id} size="small" styles={{ body: { padding: 12 } }}>
              <Flex justify="space-between" align="start" gap={8}>
                <div style={{ minWidth: 0 }}>
                  <strong>{r.code || t('import.noCode')}</strong>
                  <div>
                    <Typography.Text type="secondary">
                      {t('import.rowN', { n: r.row })}
                      {r.name ? ` · ${r.name}` : ''}
                    </Typography.Text>
                  </div>
                </div>
                <ImportStatusTag status={r.status} />
              </Flex>
              {r.errors.length > 0 && (
                <div style={{ marginTop: 8 }}>
                  <Problems row={r} />
                </div>
              )}
            </Card>
          ))}
        </Flex>
      ) : (
        <Table<PreviewRow>
          rowKey="id"
          size="small"
          pagination={false}
          dataSource={shown}
          columns={columns}
          scroll={{ x: 640 }}
        />
      )}

      {filtered.length > shown.length && (
        <Button onClick={() => setLimit((n) => n + PAGE)}>
          {t('import.showMore', { n: filtered.length - shown.length })}
        </Button>
      )}
    </Flex>
  );
}
