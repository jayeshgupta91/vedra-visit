/**
 * @file pages/guard/InsideNowPage.tsx
 * @module web/pages/guard
 *
 * "Inside now": the live list of everyone on the premises (polled every 5 s) with photo, type
 * chip, host, time inside and an overstay highlight in red, a count per visitor type, and an
 * "Emergency list" print view for evacuations (DEMO_PLAN scene 6, SYSTEM_DESIGN §9).
 * Tapping a row opens the visit details. Governing permission: visit.view (route).
 */
import { useMemo, useState } from 'react';
import { Alert, Button, Empty, Flex, Skeleton, Tag, Typography } from 'antd';
import { PrinterOutlined, WarningFilled } from '@ant-design/icons';
import type { VisitSummary } from '@entrygate/shared';
import { errorLabelKey } from '@/api/errors';
import { useInside } from '@/api/visits';
import { TypeTag } from '@/components/VisitTags';
import { VisitorAvatar } from '@/components/VisitorAvatar';
import { VisitDetailDrawer } from '@/features/visit/VisitDetailDrawer';
import { useLabels } from '@/i18n/labels';
import { useIsMobile } from '@/lib/useMediaQuery';
import { formatDateTime, formatElapsed, formatTime } from '@/lib/format';
import '@/features/EmergencyList.css';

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

/** The Inside now page. */
export default function InsideNowPage() {
  const t = useLabels();
  const mobile = useIsMobile();
  const query = useInside();
  const [openId, setOpenId] = useState<string | null>(null);
  const [emergency, setEmergency] = useState(false);
  const items = useMemo(() => query.data ?? [], [query.data]);
  const counts = useMemo(() => countByType(items), [items]);
  const overstayCount = items.filter((v) => v.overstay).length;

  if (query.isLoading) return <Skeleton active paragraph={{ rows: 6 }} />;
  if (query.isError) {
    return (
      <Alert
        type="error"
        showIcon
        title={t(errorLabelKey(query.error))}
        action={<Button onClick={() => void query.refetch()}>{t('common.retry')}</Button>}
      />
    );
  }

  if (emergency) {
    return (
      <div className="eg-emergency-print" style={{ maxWidth: 900, margin: '0 auto' }}>
        <Flex
          justify="space-between"
          align="center"
          className="eg-no-print"
          gap={8}
          style={{ marginBottom: 16 }}
        >
          <Button size="large" onClick={() => setEmergency(false)} style={{ minHeight: 56 }}>
            {t('common.back')}
          </Button>
          <Button
            type="primary"
            size="large"
            icon={<PrinterOutlined />}
            style={{ minHeight: 56 }}
            onClick={() => window.print()}
          >
            {t('inside.print')}
          </Button>
        </Flex>
        <Typography.Title level={2}>{t('inside.emergency.title')}</Typography.Title>
        <Typography.Paragraph>
          {t('inside.emergency.sub', {
            count: items.length,
            time: formatDateTime(new Date().toISOString()),
          })}
        </Typography.Paragraph>
        <div style={{ overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 16 }}>
            <thead>
              <tr>
                {[
                  '#',
                  t('inside.col.visitor'),
                  t('inside.col.type'),
                  t('inside.col.host'),
                  t('inside.col.since'),
                  t('inside.col.safe'),
                ].map((h) => (
                  <th
                    key={h}
                    style={{ textAlign: 'left', borderBottom: '2px solid #000', padding: 6 }}
                  >
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {items.map((v, i) => (
                <tr key={v.id}>
                  <td style={{ borderBottom: '1px solid #999', padding: 6 }}>{i + 1}</td>
                  <td style={{ borderBottom: '1px solid #999', padding: 6 }}>
                    <strong>{v.visitor.fullName}</strong>
                    <br />
                    {v.visitor.mobileMasked}
                  </td>
                  <td style={{ borderBottom: '1px solid #999', padding: 6 }}>
                    {v.visitorType.name}
                  </td>
                  <td style={{ borderBottom: '1px solid #999', padding: 6 }}>{v.host.name}</td>
                  <td style={{ borderBottom: '1px solid #999', padding: 6 }}>
                    {formatTime(v.checkInAt)}
                  </td>
                  <td style={{ borderBottom: '1px solid #999', padding: 6, width: 60 }}>☐</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    );
  }

  return (
    <div style={{ maxWidth: 1000, margin: '0 auto' }}>
      <Flex justify="space-between" align="center" wrap gap={12} style={{ marginBottom: 16 }}>
        <Typography.Title level={2} style={{ margin: 0 }}>
          {t('inside.title', { count: items.length })}
        </Typography.Title>
        <Button
          size="large"
          type="primary"
          danger
          icon={<WarningFilled />}
          style={{ minHeight: 56 }}
          onClick={() => setEmergency(true)}
        >
          {t('inside.emergency')}
        </Button>
      </Flex>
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
      {items.length === 0 ? (
        <Empty description={t('inside.empty')} />
      ) : (
        <div>
          {items.map((v) => (
            <div
              key={v.id}
              role="button"
              tabIndex={0}
              onKeyDown={(e) => e.key === 'Enter' && setOpenId(v.id)}
              onClick={() => setOpenId(v.id)}
              style={{
                cursor: 'pointer',
                minHeight: 80,
                padding: '12px 16px',
                marginBottom: 8,
                display: 'flex',
                alignItems: 'center',
                borderRadius: 12,
                border: v.overstay ? '2px solid #cf1322' : '1px solid rgba(128,128,128,0.35)',
                background: v.overstay ? 'rgba(207,19,34,0.08)' : undefined,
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
                    style={{ fontSize: 20, color: v.overstay ? '#cf1322' : undefined }}
                  >
                    {formatElapsed(v.checkInAt)}
                  </Typography.Text>
                  {v.overstay && (
                    <Typography.Text style={{ color: '#cf1322' }} strong>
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
