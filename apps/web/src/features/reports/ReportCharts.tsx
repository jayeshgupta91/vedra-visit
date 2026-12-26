/**
 * @file features/reports/ReportCharts.tsx
 * @module web/features/reports
 *
 * The totals and charts of the Reports page. A visitor type, a top host or a day is a button that
 * filters the visitor list below (mouse, touch or keyboard); choosing the active type or host again
 * removes that filter. With no visits only the totals are drawn. Props: the summary, the current `view` and `onPick`.
 * Governing permission: report.view.
 */
import { Card, Col, Row, Statistic, Typography } from 'antd';
import type { ReportSummary } from '@entrygate/shared';
import { BarChart, HBarList } from '@/components/charts';
import { useLabels } from '@/i18n/labels';
import { formatDate, formatHourOfDay } from '@/lib/format';
import type { ReportView } from './reportModel';

/** Props of {@link ReportCharts}. */
export interface ReportChartsProps {
  summary: ReportSummary;
  view: ReportView;
  /** A chart was clicked: the view with that filter applied. */
  onPick: (view: ReportView) => void;
}

/** Stat cards and clickable charts. */
export function ReportCharts({ summary: r, view, onPick }: ReportChartsProps) {
  const t = useLabels();
  return (
    <>
      <Row gutter={[16, 16]}>
        <Col xs={12} md={8}>
          <Card>
            <Statistic title={t('reports.total')} value={r.totalVisits} />
          </Card>
        </Col>
        <Col xs={12} md={8}>
          <Card>
            <Statistic title={t('reports.unique')} value={r.uniqueVisitors} />
          </Card>
        </Col>
        <Col xs={24} md={8}>
          <Card>
            <Statistic
              title={t('reports.avgDuration')}
              value={r.avgDurationMinutes === null ? '—' : Math.round(r.avgDurationMinutes)}
              suffix={r.avgDurationMinutes === null ? undefined : t('reports.minutes')}
            />
          </Card>
        </Col>
      </Row>
      {/* Nothing to draw: the list below says so and offers to clear the filters. */}
      {r.totalVisits > 0 && (
        <>
          <Typography.Paragraph type="secondary" style={{ margin: '12px 0 0' }}>
            {t('reports.chart.hint')}
          </Typography.Paragraph>
          <Row gutter={[16, 16]} style={{ marginTop: 8 }}>
            <Col xs={24} lg={12}>
              <Card title={t('reports.byType')}>
                <HBarList
                  data={r.byType.map((x) => ({
                    key: x.code,
                    label: x.name,
                    value: x.visits,
                    color: x.color,
                  }))}
                  selectedKey={view.visitorTypeCode}
                  actionLabel={(d) => t('reports.chart.show', { name: d.label, count: d.value })}
                  onSelect={(d) =>
                    onPick({
                      ...view,
                      visitorTypeCode: d.key === view.visitorTypeCode ? undefined : d.key,
                    })
                  }
                />
              </Card>
            </Col>
            <Col xs={24} lg={12}>
              <Card title={t('reports.topHosts')}>
                <HBarList
                  data={r.topHosts.map((x) => ({ key: x.id, label: x.name, value: x.visits }))}
                  selectedKey={view.hostEmployeeId}
                  actionLabel={(d) => t('reports.chart.show', { name: d.label, count: d.value })}
                  onSelect={(d) =>
                    onPick({
                      ...view,
                      hostEmployeeId: d.key === view.hostEmployeeId ? undefined : d.key,
                    })
                  }
                />
              </Card>
            </Col>
            <Col xs={24}>
              <Card title={t('reports.byDay')}>
                <BarChart
                  startAtEnd
                  ariaLabel={t('reports.byDay')}
                  data={r.byDay.map((x) => ({
                    key: x.date,
                    label: x.date.slice(5),
                    value: x.visits,
                  }))}
                  actionLabel={(d) =>
                    t('reports.chart.show', { name: formatDate(d.key), count: d.value })
                  }
                  selectedKey={view.from === view.to ? view.from : undefined}
                  onSelect={(d) =>
                    d.key && onPick({ ...view, range: 'custom', from: d.key, to: d.key })
                  }
                />
              </Card>
            </Col>
            <Col xs={24}>
              <Card title={t('reports.byHour')}>
                <BarChart
                  ariaLabel={t('reports.byHour')}
                  data={r.byHour.map((x) => ({ label: formatHourOfDay(x.hour), value: x.visits }))}
                />
              </Card>
            </Col>
          </Row>
        </>
      )}
    </>
  );
}
