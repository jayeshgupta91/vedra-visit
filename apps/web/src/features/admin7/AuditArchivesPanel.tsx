/**
 * @file features/admin7/AuditArchivesPanel.tsx
 * @module web/features/admin7
 *
 * The "Audit archives" section of the Integrity screen (SYSTEM_DESIGN §11.4, ADR-034): the signed
 * exports of old audit rows. Each row shows the record range, the dates it covers, how many
 * records, the file size and its SHA-256 (so the file can be checked later). The audit table keeps
 * every row, so the integrity check still verifies from record 1; an archive is an extra signed
 * copy, and the screen says so. Governing permission: audit.view. Data: `GET /admin/audit-archives`.
 */
import { Flex, Typography } from 'antd';
import type { AuditArchiveItem } from '@entrygate/shared';
import { useAuditArchives } from '@/api/admin7';
import { ResponsiveList } from '@/components/ResponsiveList';
import { useLabels } from '@/i18n/labels';
import { formatDate, formatDateTime } from '@/lib/format';
import { formatBytes } from './formatBytes';

/** Last path segment: the server's folder layout is of no use on screen. */
function fileName(path: string): string {
  return path.split(/[\\/]/).pop() ?? path;
}

/** The audit archives list. */
export function AuditArchivesPanel() {
  const t = useLabels();
  const query = useAuditArchives();
  return (
    <section aria-labelledby="audit-archives-title" style={{ marginTop: 32, maxWidth: 1300 }}>
      <Typography.Title level={3} id="audit-archives-title">
        {t('a7.archives.title')}
      </Typography.Title>
      <Typography.Paragraph type="secondary">{t('a7.archives.intro')}</Typography.Paragraph>
      <ResponsiveList<AuditArchiveItem>
        rows={query.isLoading ? undefined : (query.data ?? [])}
        loading={query.isLoading}
        error={query.isError ? query.error : undefined}
        onRetry={() => void query.refetch()}
        emptyText={t('a7.archives.empty')}
        emptyHint={t('a7.archives.emptyHint')}
        scrollX={900}
        pageSize={10}
        columns={[
          { title: t('a7.archives.range'), render: (_, r) => `#${r.fromSeq} – #${r.toSeq}` },
          {
            title: t('a7.archives.period'),
            render: (_, r) => `${formatDate(r.fromAt)} – ${formatDate(r.toAt)}`,
          },
          {
            title: t('a7.archives.rows'),
            width: 100,
            render: (_, r) => r.rowCount.toLocaleString(),
          },
          { title: t('a7.archives.size'), width: 100, render: (_, r) => formatBytes(r.fileBytes) },
          {
            title: t('a7.archives.sha'),
            render: (_, r) => <code title={r.fileSha256}>{r.fileSha256.slice(0, 16)}…</code>,
          },
          {
            title: t('a7.archives.created'),
            width: 180,
            render: (_, r) => formatDateTime(r.createdAt),
          },
        ]}
        renderCard={(r) => (
          <Flex vertical gap={4}>
            <strong>
              #{r.fromSeq} – #{r.toSeq}
            </strong>
            <Typography.Text type="secondary">
              {formatDate(r.fromAt)} – {formatDate(r.toAt)} ·{' '}
              {t('a7.archives.rowsCount', { n: r.rowCount })} · {formatBytes(r.fileBytes)}
            </Typography.Text>
            <code style={{ overflowWrap: 'anywhere' }}>{r.fileSha256.slice(0, 24)}…</code>
            <Typography.Text type="secondary">
              {fileName(r.filePath)} · {formatDateTime(r.createdAt)}
            </Typography.Text>
          </Flex>
        )}
      />
    </section>
  );
}
