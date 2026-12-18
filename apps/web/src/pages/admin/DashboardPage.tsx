/**
 * @file pages/admin/DashboardPage.tsx
 * @module web/pages/admin
 *
 * Admin dashboard (DEMO_PLAN scene 8): today's counters (checked in, checked out, inside now,
 * waiting for approval, overstaying) as stat tiles in a responsive grid, refreshed every 15 s,
 * and a 7-day bar chart of visits. Tile colours come from the theme tokens (light, dark, contrast).
 * Governing permission: report.view (route + AdminHomePage). Data: `GET /dashboard/today`.
 */
import type { CSSProperties, ReactNode } from 'react';
import { Card, Skeleton, Typography, theme } from 'antd';
import {
  ClockCircleOutlined,
  LoginOutlined,
  LogoutOutlined,
  TeamOutlined,
  WarningOutlined,
} from '@ant-design/icons';
import { ErrorState } from '@/components/ErrorState';
import { useDashboard } from '@/api/visits';
import { BarChart } from '@/components/charts';
import { PageHeader } from '@/components/PageHeader';
import { useLabels } from '@/i18n/labels';

/** Short weekday + day label for a chart axis. */
function dayLabel(iso: string): string {
  return new Intl.DateTimeFormat('en-IN', {
    weekday: 'short',
    day: '2-digit',
    timeZone: 'UTC',
  }).format(new Date(`${iso}T00:00:00Z`));
}

/** Responsive grid of the stat tiles: 2 per row on a phone, up to 5 on a wide screen. */
const GRID: CSSProperties = {
  display: 'grid',
  gap: 16,
  gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 160px), 1fr))',
};

/** One stat tile: a tinted icon badge, the label and the figure. */
function StatTile(props: {
  title: string;
  value: number;
  icon: ReactNode;
  /** Icon and badge colours (theme tokens). */
  tone: { fg: string; bg: string };
  /** Colours the figure itself (only for a warning state such as overstaying). */
  emphasise?: boolean;
}) {
  const { token } = theme.useToken();
  return (
    <Card styles={{ body: { padding: 20 } }} style={{ height: '100%' }}>
      <div
        aria-hidden
        style={{
          width: 40,
          height: 40,
          borderRadius: token.borderRadius,
          display: 'grid',
          placeItems: 'center',
          fontSize: 20,
          color: props.tone.fg,
          background: props.tone.bg,
          marginBottom: 14,
        }}
      >
        {props.icon}
      </div>
      <Typography.Text type="secondary" style={{ display: 'block' }}>
        {props.title}
      </Typography.Text>
      <div
        style={{
          fontSize: 32,
          fontWeight: 700,
          lineHeight: 1.2,
          marginTop: 4,
          fontVariantNumeric: 'tabular-nums',
          color: props.emphasise ? props.tone.fg : undefined,
        }}
      >
        {props.value}
      </div>
    </Card>
  );
}

/** Dashboard page. */
export default function DashboardPage() {
  const t = useLabels();
  const { token } = theme.useToken();
  const query = useDashboard();
  const d = query.data;

  // Order: what is happening now first (inside, waiting), then the day's totals, then the alarm.
  const tiles = d
    ? [
        {
          key: 'inside',
          title: t('dash.inside'),
          value: d.insideNow,
          icon: <TeamOutlined />,
          tone: { fg: token.colorSuccess, bg: token.colorSuccessBg },
        },
        {
          key: 'pending',
          title: t('dash.pending'),
          value: d.pendingApproval,
          icon: <ClockCircleOutlined />,
          tone: { fg: token.colorWarning, bg: token.colorWarningBg },
        },
        {
          key: 'in',
          title: t('dash.checkedIn'),
          value: d.checkedInToday,
          icon: <LoginOutlined />,
          tone: { fg: token.colorPrimary, bg: token.colorPrimaryBg },
        },
        {
          key: 'out',
          title: t('dash.checkedOut'),
          value: d.checkedOutToday,
          icon: <LogoutOutlined />,
          tone: { fg: token.colorTextSecondary, bg: token.colorFillTertiary },
        },
        {
          key: 'over',
          title: t('dash.overstay'),
          value: d.overstay,
          icon: <WarningOutlined />,
          tone:
            d.overstay > 0
              ? { fg: token.colorError, bg: token.colorErrorBg }
              : { fg: token.colorTextSecondary, bg: token.colorFillTertiary },
          emphasise: d.overstay > 0,
        },
      ]
    : [];

  return (
    <div>
      <PageHeader title={t('admin.dashboard.title')} description={t('dash.intro')} />
      {query.isError && (
        <ErrorState
          error={query.error}
          retrying={query.isFetching}
          onRetry={() => void query.refetch()}
          style={{ marginBottom: 16 }}
        />
      )}
      <div style={GRID}>
        {query.isLoading
          ? [0, 1, 2, 3, 4].map((i) => (
              <Card key={i} styles={{ body: { padding: 20 } }}>
                <Skeleton active paragraph={{ rows: 1 }} />
              </Card>
            ))
          : tiles.map(({ key, ...tile }) => <StatTile key={key} {...tile} />)}
      </div>
      <Card title={t('dash.last7')} style={{ marginTop: 16 }}>
        {d ? (
          <BarChart
            ariaLabel={t('dash.last7')}
            data={d.last7Days.map((x) => ({ label: dayLabel(x.date), value: x.visits }))}
          />
        ) : (
          <Skeleton active />
        )}
      </Card>
    </div>
  );
}
