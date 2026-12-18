/**
 * @file pages/admin/DashboardPage.tsx
 * @module web/pages/admin
 *
 * Admin dashboard (DEMO_PLAN scene 8): today's counters (checked in, checked out, inside now,
 * waiting for approval, overstaying) refreshed every 15 s, and a 7-day bar chart of visits.
 * Governing permission: report.view (route + AdminHomePage). Data: `GET /dashboard/today`.
 */
import { Card, Col, Row, Skeleton, Statistic, Typography } from 'antd';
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
import { useLabels } from '@/i18n/labels';

/** Short weekday + day label for a chart axis. */
function dayLabel(iso: string): string {
  return new Intl.DateTimeFormat('en-IN', {
    weekday: 'short',
    day: '2-digit',
    timeZone: 'UTC',
  }).format(new Date(`${iso}T00:00:00Z`));
}

/** Dashboard page. */
export default function DashboardPage() {
  const t = useLabels();
  const query = useDashboard();
  const d = query.data;

  const tiles = d
    ? [
        {
          key: 'in',
          title: t('dash.checkedIn'),
          value: d.checkedInToday,
          icon: <LoginOutlined />,
          color: '#1d4ed8',
        },
        {
          key: 'out',
          title: t('dash.checkedOut'),
          value: d.checkedOutToday,
          icon: <LogoutOutlined />,
          color: '#595959',
        },
        {
          key: 'inside',
          title: t('dash.inside'),
          value: d.insideNow,
          icon: <TeamOutlined />,
          color: '#389e0d',
        },
        {
          key: 'pending',
          title: t('dash.pending'),
          value: d.pendingApproval,
          icon: <ClockCircleOutlined />,
          color: '#d48806',
        },
        {
          key: 'over',
          title: t('dash.overstay'),
          value: d.overstay,
          icon: <WarningOutlined />,
          color: d.overstay > 0 ? '#cf1322' : '#595959',
        },
      ]
    : [];

  return (
    <div style={{ maxWidth: 1200 }}>
      <Typography.Title level={2} style={{ marginTop: 0 }}>
        {t('admin.dashboard.title')}
      </Typography.Title>
      {query.isError && (
        <ErrorState
          error={query.error}
          retrying={query.isFetching}
          onRetry={() => void query.refetch()}
          style={{ marginBottom: 16 }}
        />
      )}
      <Row gutter={[16, 16]}>
        {query.isLoading
          ? [0, 1, 2, 3, 4].map((i) => (
              <Col key={i} xs={12} md={8} xl={{ flex: '20%' }}>
                <Card>
                  <Skeleton active paragraph={false} />
                </Card>
              </Col>
            ))
          : tiles.map((tile) => (
              <Col key={tile.key} xs={12} md={8} xl={{ flex: '20%' }}>
                <Card>
                  <Statistic
                    title={tile.title}
                    value={tile.value}
                    prefix={tile.icon}
                    styles={{ content: { color: tile.color, fontSize: 36, fontWeight: 700 } }}
                  />
                </Card>
              </Col>
            ))}
      </Row>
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
