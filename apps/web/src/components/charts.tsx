/**
 * @file components/charts.tsx
 * @module web/components
 *
 * Tiny dependency-free charts for the dashboard and reports (no chart library, DEMO_PLAN):
 * `BarChart` (vertical SVG bars with value labels) and `HBarList` (horizontal CSS bars for
 * ranked lists). Both carry text alternatives (`role="img"` + aria-label / real text values), and
 * use the theme's primary colour unless a bar gives its own colour.
 */
import { theme, Typography } from 'antd';

/** One datum of a chart. */
export interface ChartDatum {
  label: string;
  value: number;
  /** Bar colour; default the theme primary. */
  color?: string;
}

/** Props of {@link BarChart}. */
export interface BarChartProps {
  data: readonly ChartDatum[];
  /** Height in px (default 220). */
  height?: number;
  /** Accessible description of the whole chart. */
  ariaLabel: string;
}

/** Vertical bar chart, scales to the container width. */
export function BarChart({ data, height = 220, ariaLabel }: BarChartProps) {
  const { token } = theme.useToken();
  const max = Math.max(1, ...data.map((d) => d.value));
  // One 36-unit slot per bar. The SVG never shrinks below its own width, so labels stay readable
  // on a phone; a long series (30 days, 24 hours) scrolls sideways inside its own wrapper.
  const width = Math.max(data.length * 36, 240);
  const top = 22;
  const bottom = 28;
  const plot = height - top - bottom;
  const slot = width / Math.max(1, data.length);
  const barW = Math.min(36, slot * 0.66);
  return (
    <div style={{ overflowX: 'auto', maxWidth: '100%' }}>
      <svg
        viewBox={`0 0 ${width} ${height}`}
        role="img"
        aria-label={ariaLabel}
        style={{ width: '100%', minWidth: width, height: 'auto', maxHeight: height + 40 }}
      >
        <line x1="0" x2={width} y1={top + plot} y2={top + plot} stroke={token.colorBorder} />
        {data.map((d, i) => {
          const h = (d.value / max) * plot;
          const x = i * slot + (slot - barW) / 2;
          return (
            <g key={`${d.label}-${i}`}>
              <rect
                x={x}
                y={top + plot - h}
                width={barW}
                height={h}
                rx={4}
                fill={d.color ?? token.colorPrimary}
              />
              <text
                x={x + barW / 2}
                y={top + plot - h - 6}
                textAnchor="middle"
                fontSize="12"
                fontWeight="600"
                fill={token.colorText}
              >
                {d.value}
              </text>
              <text
                x={x + barW / 2}
                y={height - 8}
                textAnchor="middle"
                fontSize="11"
                fill={token.colorTextSecondary}
              >
                {d.label}
              </text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}

/** Horizontal ranked bars with the value at the end. */
export function HBarList({ data }: { data: readonly ChartDatum[] }) {
  const { token } = theme.useToken();
  const max = Math.max(1, ...data.map((d) => d.value));
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      {data.map((d, i) => (
        <div key={`${d.label}-${i}`}>
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12 }}>
            <Typography.Text style={{ minWidth: 0, overflowWrap: 'anywhere' }}>
              {d.label}
            </Typography.Text>
            <Typography.Text strong>{d.value}</Typography.Text>
          </div>
          <div style={{ height: 12, borderRadius: 6, background: token.colorFillSecondary }}>
            <div
              style={{
                width: `${(d.value / max) * 100}%`,
                height: '100%',
                borderRadius: 6,
                background: d.color ?? token.colorPrimary,
                minWidth: d.value > 0 ? 6 : 0,
              }}
            />
          </div>
        </div>
      ))}
    </div>
  );
}
