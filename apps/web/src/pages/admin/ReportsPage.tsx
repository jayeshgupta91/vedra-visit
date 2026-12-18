/**
 * @file pages/admin/ReportsPage.tsx
 * @module web/pages/admin
 *
 * Reports (DEMO_PLAN scene 8): choose a date range (quick ranges + two date inputs), see totals,
 * visits by type / day / hour and the top hosts as simple charts, and download the visitor
 * register as Excel (the export is audited by the server). The export button needs
 * `report.export`. Saved reports (own, shared, organisation-wide) apply or keep the range
 * (`SavedReportsBar`, ADR-037). Governing permission: report.view (route), report.export (button).
 */
import { useState } from 'react';
import {
  Alert,
  Button,
  Card,
  Col,
  Flex,
  Input,
  Row,
  Segmented,
  Select,
  Skeleton,
  Statistic,
  Typography,
} from 'antd';
import { DownloadOutlined } from '@ant-design/icons';
import { Can } from '@/auth/Can';
import { errorLabelKey } from '@/api/errors';
import { ErrorState } from '@/components/ErrorState';
import { downloadReportExport, useReportSummary } from '@/api/visits';
import { BarChart, HBarList } from '@/components/charts';
import { useLabels } from '@/i18n/labels';
import { daysAgoIso, todayIso } from '@/lib/format';
import { useIsMobile } from '@/lib/useMediaQuery';
import { SavedReportsBar } from '@/features/admin7/SavedReportsBar';

const RANGES = { '7': 6, '30': 29, '90': 89 } as const;

/** Reports page. */
export default function ReportsPage() {
  const t = useLabels();
  const mobile = useIsMobile();
  const [range, setRange] = useState<string>('30');
  const [from, setFrom] = useState(daysAgoIso(RANGES['30']));
  const [to, setTo] = useState(todayIso());
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);
  const valid = /^\d{4}-\d{2}-\d{2}$/.test(from) && /^\d{4}-\d{2}-\d{2}$/.test(to) && from <= to;
  const query = useReportSummary(from, to);
  const r = valid ? query.data : undefined;

  const rangeOptions = [
    { value: '7', label: t('reports.range.7') },
    { value: '30', label: t('reports.range.30') },
    { value: '90', label: t('reports.range.90') },
    { value: 'custom', label: t('reports.range.custom') },
  ];

  const pickRange = (value: string) => {
    setRange(value);
    if (value in RANGES) {
      setFrom(daysAgoIso(RANGES[value as keyof typeof RANGES]));
      setTo(todayIso());
    }
  };

  const exportExcel = async () => {
    setExporting(true);
    setExportError(null);
    try {
      await downloadReportExport(from, to);
    } catch (error) {
      setExportError(t(errorLabelKey(error)));
    } finally {
      setExporting(false);
    }
  };

  return (
    <div style={{ maxWidth: 1200 }}>
      <Flex justify="space-between" align="center" wrap gap={12} style={{ marginBottom: 16 }}>
        <Typography.Title level={2} style={{ margin: 0 }}>
          {t('admin.reports.title')}
        </Typography.Title>
        <Can permission="report.export">
          <Button
            type="primary"
            size="large"
            icon={<DownloadOutlined />}
            loading={exporting}
            disabled={!valid}
            onClick={() => void exportExcel()}
          >
            {t('reports.export')}
          </Button>
        </Can>
      </Flex>
      <Flex gap={12} wrap align="center" className="eg-filters" style={{ marginBottom: 16 }}>
        {/* Four labelled segments do not fit a phone: a Select with the same options does. */}
        {mobile ? (
          <Select
            size="large"
            aria-label={t('reports.range.custom')}
            value={range}
            onChange={pickRange}
            options={rangeOptions}
            style={{ flex: '1 1 100%' }}
          />
        ) : (
          <Segmented value={range} onChange={(v) => pickRange(String(v))} options={rangeOptions} />
        )}
        <Input
          type="date"
          className="eg-half"
          style={{ width: 160 }}
          aria-label={t('reports.from')}
          value={from}
          max={to}
          onChange={(e) => {
            setRange('custom');
            setFrom(e.target.value);
          }}
        />
        <Input
          type="date"
          className="eg-half"
          style={{ width: 160 }}
          aria-label={t('reports.to')}
          value={to}
          min={from}
          onChange={(e) => {
            setRange('custom');
            setTo(e.target.value);
          }}
        />
      </Flex>
      <SavedReportsBar
        view={{ range, from, to }}
        valid={valid}
        onApply={(v) => {
          setRange(v.range);
          setFrom(v.from);
          setTo(v.to);
        }}
      />
      {exportError && (
        <Alert type="error" showIcon title={exportError} style={{ marginBottom: 12 }} />
      )}
      {!valid && <Alert type="warning" showIcon title={t('reports.rangeInvalid')} />}
      {valid && query.isError && (
        <ErrorState
          error={query.error}
          retrying={query.isFetching}
          onRetry={() => void query.refetch()}
        />
      )}
      {valid && query.isLoading && <Skeleton active paragraph={{ rows: 8 }} />}
      {r && (
        <>
          <Row gutter={[16, 16]}>
            <Col xs={24} md={8}>
              <Card>
                <Statistic title={t('reports.total')} value={r.totalVisits} />
              </Card>
            </Col>
            <Col xs={24} md={8}>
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
          <Row gutter={[16, 16]} style={{ marginTop: 16 }}>
            <Col xs={24} lg={12}>
              <Card title={t('reports.byType')}>
                <HBarList
                  data={r.byType.map((x) => ({ label: x.name, value: x.visits, color: x.color }))}
                />
              </Card>
            </Col>
            <Col xs={24} lg={12}>
              <Card title={t('reports.topHosts')}>
                <HBarList data={r.topHosts.map((x) => ({ label: x.name, value: x.visits }))} />
              </Card>
            </Col>
            <Col xs={24}>
              <Card title={t('reports.byDay')}>
                <BarChart
                  ariaLabel={t('reports.byDay')}
                  data={r.byDay.map((x) => ({ label: x.date.slice(5), value: x.visits }))}
                />
              </Card>
            </Col>
            <Col xs={24}>
              <Card title={t('reports.byHour')}>
                <BarChart
                  ariaLabel={t('reports.byHour')}
                  data={r.byHour.map((x) => ({ label: String(x.hour), value: x.visits }))}
                />
              </Card>
            </Col>
          </Row>
        </>
      )}
    </div>
  );
}
