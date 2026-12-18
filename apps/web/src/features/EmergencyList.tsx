/**
 * @file features/EmergencyList.tsx
 * @module web/features
 *
 * The printable evacuation list: everyone who is inside, one tidy table with a "Safe" tick box per
 * row (DEMO_PLAN scene 6). It renders from plain {@link InsideRow}s, so the same view serves the
 * live list and the offline copy (SYSTEM_DESIGN §9.2); an offline copy is labelled "Offline copy
 * from <time>" on screen AND on the paper. No photos, phone numbers or ID details are shown.
 * Props: `rows`, `asOf` (when the list was loaded), `offline`, `onBack`.
 * Governing permission: visit.view (the pages that render it).
 */
import { Button, Flex, Typography } from 'antd';
import { PrinterOutlined } from '@ant-design/icons';
import { useLabels } from '@/i18n/labels';
import { formatDateTime, formatTime } from '@/lib/format';
import type { InsideRow } from '@/offline/insideCopy';
import './EmergencyList.css';

/** Props of {@link EmergencyList}. */
export interface EmergencyListProps {
  /** Who is inside. */
  rows: readonly InsideRow[];
  /** When this list was loaded from the server (ISO). The live list passes "now". */
  asOf: string;
  /** True when `rows` is the saved copy, not a fresh load. */
  offline: boolean;
  /** Back to the previous screen. */
  onBack: () => void;
}

const CELL = { borderBottom: '1px solid #999', padding: 6 } as const;

/** The evacuation list with its Print button. */
export function EmergencyList({ rows, asOf, offline, onBack }: EmergencyListProps) {
  const t = useLabels();
  return (
    <div className="eg-emergency-print" style={{ maxWidth: 900, margin: '0 auto' }}>
      <Flex
        justify="space-between"
        align="center"
        className="eg-no-print"
        gap={8}
        style={{ marginBottom: 16 }}
      >
        <Button size="large" onClick={onBack} style={{ minHeight: 56 }}>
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
      {offline && (
        // Printed too: whoever reads the paper must know it is not a live list.
        <Typography.Paragraph strong style={{ color: '#cf1322' }} role="status">
          {t('inside.offlineCopy', { time: formatDateTime(asOf) })}
          {' · '}
          {t('inside.offlineCopy.print')}
        </Typography.Paragraph>
      )}
      <Typography.Paragraph>
        {t('inside.emergency.sub', {
          count: rows.length,
          time: formatDateTime(offline ? asOf : new Date().toISOString()),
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
            {rows.map((r, i) => (
              <tr key={r.id}>
                <td style={CELL}>{i + 1}</td>
                <td style={CELL}>
                  <strong>{r.fullName}</strong>
                  {(r.mobileMasked ?? r.badgeNo) && (
                    <>
                      <br />
                      {r.mobileMasked ?? `#${r.badgeNo}`}
                    </>
                  )}
                </td>
                <td style={CELL}>{r.typeName}</td>
                <td style={CELL}>{r.hostName}</td>
                <td style={CELL}>{formatTime(r.checkInAt)}</td>
                <td style={{ ...CELL, width: 60 }}>☐</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
