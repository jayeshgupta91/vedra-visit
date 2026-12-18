/**
 * @file features/audit/AuditLogView.tsx
 * @module web/features/audit
 *
 * The audit log viewer used by the admin Audit page, the auditor home and the auditor "Visit
 * timeline" page (DEMO_PLAN scene 9, SYSTEM_DESIGN §11.7): filters (dates, category, text),
 * a table of records newest first with cursor "Load more", a row drawer that shows the changes and
 * (for visit records) the visit's full timeline, and an "Integrity check" button that verifies
 * the tamper-evident hash chain and shows OK or BROKEN. Viewing is itself audited by the server.
 * Users with `audit.export` also get an "Export" button (CSV / Excel of the current filters, see
 * AuditExportModal). On a phone the table becomes tappable cards, the filters stack and the drawer
 * is full width. Props: `fixedCategory` (locks the category filter), `title`.
 * With `user.manage` an "Actor" filter lists users (ADR-037); `actorId` locks the view to one
 * user (the User activity page). Governing permission: audit.view; the export button needs
 * audit.export; the actor list needs user.manage.
 */
import { useMemo, useState } from 'react';
import { Alert, Button, Descriptions, Drawer, Flex, Input, Select, Tabs, Typography } from 'antd';
import {
  CheckCircleFilled,
  CloseCircleFilled,
  DownloadOutlined,
  SafetyOutlined,
} from '@ant-design/icons';
import { AUDIT_CATEGORIES, type AuditLogItem } from '@entrygate/shared';
import { useAdminUsers } from '@/api/adminUsers';
import { errorLabelKey } from '@/api/errors';
import { useCan } from '@/auth/authContext';
import { Can } from '@/auth/Can';
import { useAuditLogs, useVerifyIntegrity } from '@/api/visits';
import { FilterBar, PageHeader } from '@/components/PageHeader';
import { ResponsiveList } from '@/components/ResponsiveList';
import { useLabels } from '@/i18n/labels';
import { formatDateTime } from '@/lib/format';
import { useDrawerWidth } from '@/lib/useMediaQuery';
import { AuditExportModal } from './AuditExportModal';
import { AuditTimeline, ChangesView, OutcomeTag } from './AuditViews';
import { actionText } from './auditText';

/** Props of {@link AuditLogView}. */
export interface AuditLogViewProps {
  /** Show only this category (the category filter is hidden). */
  fixedCategory?: string;
  /** Show only the records made by this user (the filter is locked). */
  actorId?: string;
  title: string;
}

/** The mutation behind the "Integrity check" button (kept in the view so the result can sit below the header). */
type VerifyMutation = ReturnType<typeof useVerifyIntegrity>;

/** "Integrity check" button (a header action). */
function IntegrityButton({ verify }: { verify: VerifyMutation }) {
  const t = useLabels();
  return (
    <Button
      size="large"
      icon={<SafetyOutlined />}
      loading={verify.isPending}
      onClick={() => verify.mutate()}
    >
      {t('audit.integrity.check')}
    </Button>
  );
}

/** Result (OK / BROKEN / error) of the integrity check, shown under the header. */
function IntegrityResult({ verify }: { verify: VerifyMutation }) {
  const t = useLabels();
  const r = verify.data;
  if (verify.isError) {
    return (
      <Alert
        type="error"
        showIcon
        title={t(errorLabelKey(verify.error))}
        style={{ marginBottom: 16 }}
      />
    );
  }
  if (!r) return null;
  return (
    <Alert
      style={{ marginBottom: 16 }}
      type={r.status === 'OK' ? 'success' : 'error'}
      showIcon
      icon={r.status === 'OK' ? <CheckCircleFilled /> : <CloseCircleFilled />}
      title={
        r.status === 'OK'
          ? t('audit.integrity.ok', { seq: r.uptoSeq })
          : t('audit.integrity.broken', { seq: r.brokenAtSeq ?? '?' })
      }
      description={r.hash ? `${t('audit.integrity.hash')}: ${r.hash.slice(0, 24)}…` : undefined}
    />
  );
}

/** The audit log viewer. */
export function AuditLogView({ fixedCategory, actorId, title }: AuditLogViewProps) {
  const t = useLabels();
  const canPickActor = useCan('user.manage') && actorId === undefined;
  const users = useAdminUsers({}, canPickActor);
  const [actor, setActor] = useState<string | undefined>();
  const drawerWidth = useDrawerWidth(560);
  const [category, setCategory] = useState<string | undefined>(fixedCategory);
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [q, setQ] = useState('');
  const [submittedQ, setSubmittedQ] = useState('');
  const [open, setOpen] = useState<AuditLogItem | null>(null);
  const [exportOpen, setExportOpen] = useState(false);
  const verify = useVerifyIntegrity();

  const filters = useMemo(
    () => ({
      category: fixedCategory ?? category,
      actorId: actorId ?? actor,
      from: from || undefined,
      to: to || undefined,
      q: submittedQ || undefined,
    }),
    [fixedCategory, actorId, actor, category, from, to, submittedQ],
  );
  const query = useAuditLogs(filters);
  const items = useMemo(() => query.data?.pages.flatMap((p) => p.items) ?? [], [query.data]);

  return (
    <div>
      <PageHeader
        title={title}
        description={t('audit.intro')}
        actions={
          <>
            <Can permission="audit.export">
              <Button size="large" icon={<DownloadOutlined />} onClick={() => setExportOpen(true)}>
                {t('auditExport.button')}
              </Button>
            </Can>
            <IntegrityButton verify={verify} />
          </>
        }
      />
      <IntegrityResult verify={verify} />
      <FilterBar>
        {!fixedCategory && (
          <Select
            allowClear
            className="eg-full"
            style={{ width: 180 }}
            placeholder={t('audit.filter.category')}
            aria-label={t('audit.filter.category')}
            value={category}
            onChange={setCategory}
            options={AUDIT_CATEGORIES.map((c) => ({ value: c, label: c }))}
          />
        )}
        {canPickActor && (
          <Select
            allowClear
            showSearch={{ optionFilterProp: 'label' }}
            className="eg-full"
            style={{ width: 220 }}
            placeholder={t('a7.audit.actor')}
            aria-label={t('a7.audit.actor')}
            value={actor}
            onChange={setActor}
            loading={users.isLoading}
            options={(users.data ?? []).map((u) => ({ value: u.id, label: u.name }))}
          />
        )}
        <Input
          type="date"
          className="eg-half"
          style={{ width: 160 }}
          aria-label={t('reports.from')}
          value={from}
          onChange={(e) => setFrom(e.target.value)}
        />
        <Input
          type="date"
          className="eg-half"
          style={{ width: 160 }}
          aria-label={t('reports.to')}
          value={to}
          onChange={(e) => setTo(e.target.value)}
        />
        <Input.Search
          style={{ width: 300 }}
          placeholder={t('audit.filter.search')}
          aria-label={t('audit.filter.search')}
          value={q}
          allowClear
          onChange={(e) => setQ(e.target.value)}
          onSearch={(v) => setSubmittedQ(v.trim())}
        />
      </FilterBar>
      <ResponsiveList<AuditLogItem>
        framed
        rows={query.isLoading ? undefined : items}
        loading={query.isLoading}
        error={query.isError ? query.error : undefined}
        onRetry={() => void query.refetch()}
        emptyText={t('audit.empty')}
        emptyHint={t('audit.empty.hint')}
        scrollX={900}
        onRowClick={setOpen}
        rowLabel={actionText}
        columns={[
          { title: '#', dataIndex: 'seq', width: 70 },
          { title: t('audit.col.when'), render: (_, r) => formatDateTime(r.at), width: 190 },
          {
            title: t('audit.col.who'),
            render: (_, r) => (
              <span>
                {r.actorName ?? r.actorType}
                {r.actorRole && (
                  <Typography.Text type="secondary"> ({r.actorRole})</Typography.Text>
                )}
              </span>
            ),
          },
          {
            title: t('audit.col.action'),
            render: (_, r) => <span style={{ textTransform: 'capitalize' }}>{actionText(r)}</span>,
          },
          { title: t('audit.col.entity'), render: (_, r) => r.entityLabel ?? r.entity ?? '—' },
          {
            title: t('audit.col.outcome'),
            render: (_, r) => <OutcomeTag outcome={r.outcome} />,
            width: 110,
          },
        ]}
        renderCard={(r) => (
          <Flex vertical gap={4}>
            <Flex justify="space-between" align="start" gap={8}>
              <strong style={{ textTransform: 'capitalize' }}>{actionText(r)}</strong>
              <OutcomeTag outcome={r.outcome} />
            </Flex>
            <Typography.Text type="secondary">
              {formatDateTime(r.at)} · #{r.seq}
            </Typography.Text>
            <span>
              {r.actorName ?? r.actorType}
              {r.actorRole && <Typography.Text type="secondary"> ({r.actorRole})</Typography.Text>}
            </span>
            {(r.entityLabel ?? r.entity) && (
              <Typography.Text type="secondary">{r.entityLabel ?? r.entity}</Typography.Text>
            )}
          </Flex>
        )}
      />
      {query.hasNextPage && (
        <Flex justify="center" style={{ marginTop: 16 }}>
          <Button
            size="large"
            loading={query.isFetchingNextPage}
            onClick={() => void query.fetchNextPage()}
          >
            {t('audit.loadMore')}
          </Button>
        </Flex>
      )}

      <AuditExportModal open={exportOpen} onClose={() => setExportOpen(false)} filters={filters} />

      <Drawer
        open={!!open}
        onClose={() => setOpen(null)}
        size={drawerWidth}
        title={open ? actionText(open) : ''}
        destroyOnHidden
      >
        {open && (
          <Tabs
            items={[
              {
                key: 'record',
                label: t('audit.tab.record'),
                children: (
                  <Flex vertical gap={16}>
                    <Descriptions column={1} size="small" bordered>
                      <Descriptions.Item label="#">{open.seq}</Descriptions.Item>
                      <Descriptions.Item label={t('audit.col.when')}>
                        {formatDateTime(open.at)}
                      </Descriptions.Item>
                      <Descriptions.Item label={t('audit.col.who')}>
                        {open.actorName ?? open.actorType}{' '}
                        {open.actorRole ? `(${open.actorRole})` : ''}
                      </Descriptions.Item>
                      <Descriptions.Item label={t('audit.col.entity')}>
                        {open.entityLabel ?? open.entity ?? '—'}
                      </Descriptions.Item>
                      <Descriptions.Item label={t('audit.col.outcome')}>
                        <OutcomeTag outcome={open.outcome} />
                      </Descriptions.Item>
                      {open.reason && (
                        <Descriptions.Item label={t('audit.reason')}>
                          {open.reason}
                        </Descriptions.Item>
                      )}
                      {open.gateName && (
                        <Descriptions.Item label={t('audit.gate')}>
                          {open.gateName}
                        </Descriptions.Item>
                      )}
                      {open.ip && <Descriptions.Item label="IP">{open.ip}</Descriptions.Item>}
                    </Descriptions>
                    <div>
                      <Typography.Title level={5}>{t('audit.changes')}</Typography.Title>
                      <ChangesView changes={open.changes} />
                    </div>
                  </Flex>
                ),
              },
              ...(open.entity?.toLowerCase() === 'visit' && open.entityId
                ? [
                    {
                      key: 'timeline',
                      label: t('detail.tab.timeline'),
                      children: <AuditTimeline entity="Visit" id={open.entityId} />,
                    },
                  ]
                : []),
            ]}
          />
        )}
      </Drawer>
    </div>
  );
}
