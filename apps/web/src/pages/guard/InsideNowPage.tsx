/**
 * @file pages/guard/InsideNowPage.tsx
 * @module web/pages/guard
 *
 * "Inside now": the live list of everyone on the premises (polled every 5 s) with photo, type
 * chip, host, time inside and an overstay highlight in red, a count per visitor type, and an
 * "Emergency list" print view for evacuations (DEMO_PLAN scene 6, SYSTEM_DESIGN §9).
 * Tapping a row opens the visit details. Governing permission: visit.view (route).
 *
 * Offline (SYSTEM_DESIGN §9.2): every successful load is saved on the device (names, badge, host,
 * check-in time; no photos). When the server cannot be reached, the page shows that copy with an
 * "Offline copy from <time>" banner and the emergency list can still be opened and printed.
 */
import { useEffect, useMemo, useState } from 'react';
import { Alert, Button, Flex, Skeleton, Tag, Typography, theme } from 'antd';
import { WarningFilled } from '@ant-design/icons';
import type { VisitSummary } from '@entrygate/shared';
import { isConnectionError } from '@/api/client';
import { useInside } from '@/api/visits';
import { useNavigate } from 'react-router';
import { useCan } from '@/auth/authContext';
import { EmptyState } from '@/components/EmptyState';
import { ErrorState } from '@/components/ErrorState';
import { PageHeader } from '@/components/PageHeader';
import { TypeTag } from '@/components/VisitTags';
import { VisitorAvatar } from '@/components/VisitorAvatar';
import { EmergencyList } from '@/features/EmergencyList';
import { VisitDetailDrawer } from '@/features/visit/VisitDetailDrawer';
import { useLabels } from '@/i18n/labels';
import { useIsMobile } from '@/lib/useMediaQuery';
import { formatDateTime, formatElapsed, formatTime } from '@/lib/format';
import { insideCopy, useInsideCopy, useOwnerKey } from '@/offline/offlineSync';
import { toInsideRows, type InsideRow } from '@/offline/insideCopy';

/** Count of people per visitor type, keeping the type colour. */
function countByType(items: readonly VisitSummary[]) {
  const map = new Map<string, { name: string; color: string; count: number }>();
  for (const v of items) {
    const entry = map.get(v.visitorType.id) ?? {
      name: v.visitorType.name,
      color: v.visitorType.color,
      count: 0,
    };
    entry.count += 1;
    map.set(v.visitorType.id, entry);
  }
  return [...map.values()];
}

/** "Nobody is inside" with the one useful next step (check someone in) for users who may. */
function NobodyInside() {
  const t = useLabels();
  const navigate = useNavigate();
  const canCheckIn = useCan('visit.checkin');
  return (
    <EmptyState
      title={t('inside.empty')}
      description={t('inside.empty.hint')}
      action={
        canCheckIn
          ? { label: t('inside.empty.action'), onClick: () => void navigate('/guard/check-in') }
          : undefined
      }
    />
  );
}

/** The saved copy as a plain list: name, type, host, time in. Used only while offline. */
function CopyList({ rows }: { rows: readonly InsideRow[] }) {
  const t = useLabels();
  if (rows.length === 0) return <NobodyInside />;
  return (
    <div>
      {rows.map((r) => (
        <Flex
          key={r.id}
          vertical
          gap={2}
          style={{
            minHeight: 72,
            padding: '12px 16px',
            marginBottom: 8,
            borderRadius: 12,
            border: '1px solid rgba(128,128,128,0.35)',
          }}
        >
          <Flex gap={8} align="center" wrap>
            <Typography.Text strong style={{ fontSize: 20 }}>
              {r.fullName}
            </Typography.Text>
            <Tag style={{ background: r.typeColor, color: '#fff', border: 'none' }}>
              {r.typeName}
            </Tag>
          </Flex>
          <Typography.Text type="secondary">
            {t('inside.hostLine', { host: r.hostName, since: formatTime(r.checkInAt) })}
            {r.badgeNo ? ` · #${r.badgeNo}` : ''}
          </Typography.Text>
        </Flex>
      ))}
    </div>
  );
}

/** The Inside now page. While the server cannot be reached it shows the saved offline copy. */
export default function InsideNowPage() {
  const t = useLabels();
  const { token } = theme.useToken();
  const mobile = useIsMobile();
  const query = useInside();
  const [openId, setOpenId] = useState<string | null>(null);
  const [emergency, setEmergency] = useState(false);
  const items = useMemo(() => query.data ?? [], [query.data]);
  const counts = useMemo(() => countByType(items), [items]);
  const overstayCount = items.filter((v) => v.overstay).length;
  const ownerKey = useOwnerKey();
  const savedCopy = useInsideCopy();

  // Save the list after each successful load (throttled inside `save`).
  useEffect(() => {
    if (ownerKey && query.data) void insideCopy.save(ownerKey, toInsideRows(query.data));
  }, [ownerKey, query.data]);

  // Connection lost: use the list already on screen, else the saved copy. Other errors keep the
  // normal error box (a 403 must not be hidden behind old data).
  const offlineView: { rows: InsideRow[]; asOf: string } | null =
    query.isError && isConnectionError(query.error)
      ? query.data
        ? {
            rows: toInsideRows(query.data, true),
            asOf: new Date(query.dataUpdatedAt).toISOString(),
          }
        : savedCopy
          ? { rows: savedCopy.rows, asOf: savedCopy.savedAt }
          : null
      : null;

  if (query.isLoading) return <Skeleton active paragraph={{ rows: 6 }} />;
  if (query.isError && !offlineView) {
    return (
      <ErrorState
        error={query.error}
        retrying={query.isFetching}
        onRetry={() => void query.refetch()}
      />
    );
  }

  if (emergency) {
    // Live list while connected; the saved copy (labelled "Offline copy from <time>") otherwise.
    return (
      <EmergencyList
        rows={offlineView ? offlineView.rows : toInsideRows(items, true)}
        asOf={offlineView ? offlineView.asOf : new Date().toISOString()}
        offline={!!offlineView}
        onBack={() => setEmergency(false)}
      />
    );
  }

  // Only the saved copy (nothing loaded in this session): a plain list, no photos or details.
  const copyOnly = offlineView && !query.data ? offlineView : null;
  const shownCount = copyOnly ? copyOnly.rows.length : items.length;

  return (
    <div style={{ maxWidth: 1000, margin: '0 auto' }}>
      {offlineView && (
        <Alert
          type="warning"
          showIcon
          role="status"
          style={{ marginBottom: 16 }}
          title={t('inside.offlineCopy', { time: formatDateTime(offlineView.asOf) })}
          description={t('inside.offlineCopy.note')}
        />
      )}
      <PageHeader
        size="large"
        title={t('inside.title', { count: shownCount })}
        actions={
          <Button
            size="large"
            type="primary"
            danger
            icon={<WarningFilled />}
            onClick={() => setEmergency(true)}
          >
            {t('inside.emergency')}
          </Button>
        }
      />
      <Flex gap={8} wrap style={{ marginBottom: 16 }}>
        {counts.map((c) => (
          <Tag
            key={c.name}
            style={{
              background: c.color,
              color: '#fff',
              border: 'none',
              fontSize: 16,
              padding: '6px 14px',
            }}
          >
            {c.name}: {c.count}
          </Tag>
        ))}
        {overstayCount > 0 && (
          <Tag color="red" style={{ fontSize: 16, padding: '6px 14px' }}>
            {t('status.OVERSTAY')}: {overstayCount}
          </Tag>
        )}
      </Flex>
      {copyOnly ? (
        <CopyList rows={copyOnly.rows} />
      ) : items.length === 0 ? (
        <NobodyInside />
      ) : (
        <div>
          {items.map((v) => (
            <div
              key={v.id}
              role="button"
              tabIndex={0}
              onKeyDown={(e) => e.key === 'Enter' && setOpenId(v.id)}
              onClick={() => setOpenId(v.id)}
              className="eg-row-card"
              style={{
                cursor: 'pointer',
                minHeight: 80,
                padding: '12px 16px',
                marginBottom: 8,
                display: 'flex',
                alignItems: 'center',
                borderRadius: token.borderRadiusLG,
                border: `${token.lineWidth * (v.overstay ? 2 : 1)}px solid ${v.overstay ? token.colorError : token.colorBorderSecondary}`,
                background: v.overstay ? token.colorErrorBg : token.colorBgContainer,
              }}
            >
              <Flex gap={mobile ? 12 : 16} align="center" wrap style={{ width: '100%' }}>
                <VisitorAvatar
                  fileId={v.visitor.photoFileId}
                  name={v.visitor.fullName}
                  size={mobile ? 48 : 64}
                />
                <Flex vertical flex="1 1 160px" gap={2} style={{ minWidth: 0 }}>
                  <Flex gap={8} align="center" wrap>
                    <Typography.Text strong style={{ fontSize: 20 }}>
                      {v.visitor.fullName}
                    </Typography.Text>
                    <TypeTag type={v.visitorType} />
                  </Flex>
                  <Typography.Text type="secondary">
                    {t('inside.hostLine', { host: v.host.name, since: formatTime(v.checkInAt) })}
                  </Typography.Text>
                </Flex>
                <Flex vertical align={mobile ? 'flex-start' : 'flex-end'}>
                  <Typography.Text
                    strong
                    style={{ fontSize: 20, color: v.overstay ? token.colorError : undefined }}
                  >
                    {formatElapsed(v.checkInAt)}
                  </Typography.Text>
                  {v.overstay && (
                    <Typography.Text style={{ color: token.colorError }} strong>
                      <WarningFilled /> {t('status.OVERSTAY')}
                    </Typography.Text>
                  )}
                </Flex>
              </Flex>
            </div>
          ))}
        </div>
      )}
      <VisitDetailDrawer visitId={openId} onClose={() => setOpenId(null)} />
    </div>
  );
}
