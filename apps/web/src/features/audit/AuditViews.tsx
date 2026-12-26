/**
 * @file features/audit/AuditViews.tsx
 * @module web/features/audit
 *
 * Presentation pieces shared by the audit screens (SYSTEM_DESIGN §11.7): `ChangesView` (what a
 * record changed, as a readable key/value list; the API never sends personal data values),
 * `OutcomeTag`, and `AuditTimeline` (the chronological story of one entity such as a visit,
 * fetched from `GET /audit/entity/:entity/:id`).
 * Governing permission: audit.view (the data comes from audit endpoints).
 */
import { Descriptions, Skeleton, Tag, Timeline, Typography } from 'antd';
import { EmptyState } from '@/components/EmptyState';
import { ErrorState } from '@/components/ErrorState';
import { useEntityTimeline } from '@/api/visits';
import { useLabels } from '@/i18n/labels';
import { actionText } from './auditText';
import { formatDateTime } from '@/lib/format';

function show(value: unknown): string {
  if (value === null || value === undefined) return '—';
  if (typeof value === 'string') return value;
  return JSON.stringify(value);
}

/** The `changes` of one audit record as a list; nothing when there are none. */
export function ChangesView({ changes }: { changes: unknown }) {
  const t = useLabels();
  if (changes === null || changes === undefined) {
    return <Typography.Text type="secondary">{t('audit.noChanges')}</Typography.Text>;
  }
  if (typeof changes !== 'object' || Array.isArray(changes)) {
    return <pre style={{ margin: 0, whiteSpace: 'pre-wrap' }}>{show(changes)}</pre>;
  }
  const entries = Object.entries(changes as Record<string, unknown>);
  return (
    <Descriptions column={1} size="small" bordered>
      {entries.map(([key, value]) => {
        const diff = value as { from?: unknown; to?: unknown } | null;
        const isDiff = !!diff && typeof diff === 'object' && ('from' in diff || 'to' in diff);
        return (
          <Descriptions.Item key={key} label={key}>
            {isDiff ? `${show(diff.from)}  →  ${show(diff.to)}` : show(value)}
          </Descriptions.Item>
        );
      })}
    </Descriptions>
  );
}

/** Success / failure tag of an audit record. */
export function OutcomeTag({ outcome }: { outcome: string }) {
  return <Tag color={outcome === 'SUCCESS' ? 'green' : 'red'}>{outcome}</Tag>;
}

/**
 * The full timeline of one entity, oldest first.
 *
 * @param entity - Entity type, e.g. `visit`.
 * @param id - Entity id.
 */
export function AuditTimeline({ entity, id }: { entity: string; id: string }) {
  const t = useLabels();
  const query = useEntityTimeline(entity, id);
  if (query.isLoading) return <Skeleton active paragraph={{ rows: 5 }} />;
  if (query.isError && !query.data) {
    return (
      <ErrorState
        error={query.error}
        retrying={query.isFetching}
        onRetry={() => void query.refetch()}
      />
    );
  }
  const items = query.data?.items ?? [];
  if (items.length === 0) {
    return (
      <EmptyState title={t('audit.timeline.empty')} description={t('audit.timeline.empty.hint')} />
    );
  }
  return (
    <Timeline
      items={items.map((item) => ({
        color: item.outcome === 'SUCCESS' ? 'green' : 'red',
        content: (
          <div>
            <Typography.Text strong style={{ textTransform: 'capitalize' }}>
              {actionText(item)}
            </Typography.Text>
            <div>
              <Typography.Text type="secondary">
                {formatDateTime(item.at)} · {item.actorName ?? item.actorType}
                {item.actorRole ? ` (${item.actorRole})` : ''}
                {item.gateName ? ` · ${item.gateName}` : ''}
              </Typography.Text>
            </div>
            {item.reason && (
              <div>
                {t('audit.reason')}: {item.reason}
              </div>
            )}
            {item.changes !== null && item.changes !== undefined && (
              <details style={{ marginTop: 4 }}>
                <summary style={{ cursor: 'pointer' }}>{t('audit.changes')}</summary>
                <ChangesView changes={item.changes} />
              </details>
            )}
          </div>
        ),
      }))}
    />
  );
}
