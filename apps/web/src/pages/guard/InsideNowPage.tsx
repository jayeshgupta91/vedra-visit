/**
 * @file pages/guard/InsideNowPage.tsx
 * @module web/pages/guard
 *
 * "Inside now": the live list of everyone on the premises (polled every 5 s) with photo, type
 * chip, host, time inside and an overstay highlight in red, a count per visitor type, and an
 * "Emergency list" print view for evacuations (DEMO_PLAN scene 6, SYSTEM_DESIGN §9).
 * Tapping a row opens the visit details. Users with visit.checkout also get a "Check out" button
 * on each row: the first tap turns it into "Tap again to confirm" (a stray touch on a gate tablet
 * must not check anyone out), the second checks the person out. Offline, the check-out is saved
 * on the device and sent later, like on the Check-out page. Users with visit.checkin also get a
 * "Reprint pass" button that opens the visit's pass screen (`/guard/visit/:id`) to print it again.
 * "Met host" (ADR-050): each row shows "Met host · 11:42" or "Not met yet" (live: the host's tap
 * sends `visit.updated`); a "Check out" waiting for its second tap also says "Host has not
 * confirmed the meeting" when that is so. It never blocks the check-out.
 * Governing permission: visit.view (route).
 *
 * Offline (SYSTEM_DESIGN §9.2): every successful load is saved on the device (names, badge, host,
 * check-in time; no photos). When the server cannot be reached, the page shows that copy with an
 * "Offline copy from <time>" banner and the emergency list can still be opened and printed.
 */
import { useEffect, useMemo, useState } from 'react';
import { Alert, Button, Flex, Skeleton, Tag, Typography, theme } from 'antd';
import { LogoutOutlined, PrinterOutlined, WarningFilled } from '@ant-design/icons';
import type { VisitSummary } from '@entrygate/shared';
import { ApiRequestError, isConnectionError } from '@/api/client';
import { errorLabelKey } from '@/api/errors';
import { CheckoutQueuedError, useCheckout, useInside } from '@/api/visits';
import { useNavigate } from 'react-router';
import { useCan } from '@/auth/authContext';
import { EmptyState } from '@/components/EmptyState';
import { ErrorState } from '@/components/ErrorState';
import { PageHeader } from '@/components/PageHeader';
import { TypeTag } from '@/components/VisitTags';
import { VisitorAvatar } from '@/components/VisitorAvatar';
import { EmergencyList } from '@/features/EmergencyList';
import { HostMetTag } from '@/features/visit/HostMet';
import { needsMetWarning } from '@/features/visit/hostMetModel';
import { VisitDetailDrawer } from '@/features/visit/VisitDetailDrawer';
import { useLabels } from '@/i18n/labels';
import { useIsMobile } from '@/lib/useMediaQuery';
import { formatDateTime, formatElapsed, formatTime } from '@/lib/format';
import { insideCopy, useInsideCopy, useOwnerKey } from '@/offline/offlineSync';
import { playTone } from '@/lib/sound';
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
  const canCheckout = useCan('visit.checkout');
  // The pass (with its QR) is only served to check-in users, so only they can reprint it.
  const canReprint = useCan('visit.checkin');
  const navigate = useNavigate();
  const checkout = useCheckout();
  // The row whose "Check out" was tapped once and waits for the confirming second tap.
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [notice, setNotice] = useState<{
    type: 'success' | 'warning' | 'error';
    text: string;
  } | null>(null);

  // An unconfirmed "Tap again to confirm" goes back to "Check out" after a few seconds.
  useEffect(() => {
    if (!confirmId) return;
    const id = setTimeout(() => setConfirmId(null), 4000);
    return () => clearTimeout(id);
  }, [confirmId]);

  // The result line clears itself after a while.
  useEffect(() => {
    if (!notice) return;
    const id = setTimeout(() => setNotice(null), 6000);
    return () => clearTimeout(id);
  }, [notice]);

  const checkOut = (v: VisitSummary) => {
    if (confirmId !== v.id) {
      setConfirmId(v.id);
      return;
    }
    setConfirmId(null);
    checkout.mutate(
      { visitId: v.id, badgeNo: v.badgeNo },
      {
        onSuccess: () => {
          playTone('success');
          setNotice({
            type: 'success',
            text: t('inside.checkedOut', { name: v.visitor.fullName }),
          });
        },
        onError: (error) => {
          // Kept on this device by `useCheckout`, to be sent later.
          if (error instanceof CheckoutQueuedError) {
            playTone('success');
            setNotice({ type: 'warning', text: t('checkout.queued', { count: error.pending }) });
            return;
          }
          playTone('error');
          setNotice({
            type: 'error',
            text:
              error instanceof ApiRequestError && error.code === 'INVALID_STATE'
                ? t('checkout.alreadyOut')
                : t(errorLabelKey(error)),
          });
        },
      },
    );
  };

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

  // A server error on a poll (e.g. the API restarting) keeps the list already on screen.
  const keepList =
    !!query.data && query.error instanceof ApiRequestError && query.error.status >= 500;

  if (query.isLoading) return <Skeleton active paragraph={{ rows: 6 }} />;
  if (query.isError && !offlineView && !keepList) {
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
      {notice && (
        <Alert
          type={notice.type}
          showIcon
          role="status"
          style={{ marginBottom: 16 }}
          title={notice.text}
        />
      )}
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
                  zoomable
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
                  <div>
                    <HostMetTag visit={v} />
                  </div>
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
                {canReprint && (
                  <Button
                    size="large"
                    icon={<PrinterOutlined />}
                    style={{ minHeight: 48, ...(mobile ? { width: '100%' } : {}) }}
                    // Opens the visit's pass screen (the same pass and Print button as at
                    // check-in). The row opens the details on click/Enter; the button must not.
                    onClick={(e) => {
                      e.stopPropagation();
                      void navigate(`/guard/visit/${encodeURIComponent(v.id)}`);
                    }}
                    onKeyDown={(e) => e.stopPropagation()}
                  >
                    {t('inside.reprint')}
                  </Button>
                )}
                {canCheckout && (
                  <Button
                    size="large"
                    type={confirmId === v.id ? 'primary' : 'default'}
                    danger={confirmId === v.id}
                    icon={<LogoutOutlined />}
                    loading={
                      checkout.isPending &&
                      checkout.variables !== undefined &&
                      'visitId' in checkout.variables &&
                      checkout.variables.visitId === v.id
                    }
                    style={{ minHeight: 48, ...(mobile ? { width: '100%' } : {}) }}
                    // The row opens the details on click/Enter; the button must not.
                    onClick={(e) => {
                      e.stopPropagation();
                      checkOut(v);
                    }}
                    onKeyDown={(e) => e.stopPropagation()}
                  >
                    {confirmId === v.id ? t('inside.checkout.confirm') : t('inside.checkout')}
                  </Button>
                )}
                {canCheckout && confirmId === v.id && needsMetWarning(v) && (
                  // A warning only: the second tap still checks the visitor out.
                  <Typography.Text
                    type="warning"
                    strong
                    role="alert"
                    style={{ width: '100%', textAlign: mobile ? 'left' : 'right' }}
                  >
                    <WarningFilled /> {t('met.warning')}
                  </Typography.Text>
                )}
              </Flex>
            </div>
          ))}
        </div>
      )}
      <VisitDetailDrawer visitId={openId} onClose={() => setOpenId(null)} />
    </div>
  );
}
