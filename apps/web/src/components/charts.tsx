/**
 * @file components/charts.tsx
 * @module web/components
 *
 * Tiny dependency-free charts for the dashboard and reports (no chart library, DEMO_PLAN):
 * `BarChart` (vertical SVG bars with value labels) and `HBarList` (horizontal CSS bars for
 * ranked lists). Both carry text alternatives (`role="img"` + aria-label / real text values), and
 * use the theme's primary colour unless a bar gives its own colour. With `onSelect` the bars are
 * buttons (e.g. "filter the report by this"): a ranked list is one button per row; a bar chart is
 * one tab stop, moved with the arrow keys, Enter or Space selects. No permission of their own.
 */
import { useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { theme, Typography } from 'antd';

/** One datum of a chart. */
export interface ChartDatum {
  label: string;
  value: number;
  /** Bar colour; default the theme primary. */
  color?: string;
  /** Identity of the datum for {@link ChartSelection} (default the label). */
  key?: string;
}

/** Makes the bars of a chart clickable. */
export interface ChartSelection {
  /** Called when a bar is chosen (click, Enter or Space). */
  onSelect?: (datum: ChartDatum) => void;
  /** Accessible name of a clickable bar, e.g. "Show visits: Vendor (4)". */
  actionLabel?: (datum: ChartDatum) => string;
  /** Key of the bar that is chosen now (marked as pressed). */
  selectedKey?: string;
}

const keyOf = (d: ChartDatum) => d.key ?? d.label;

/** Props of {@link BarChart}. */
export interface BarChartProps extends ChartSelection {
  data: readonly ChartDatum[];
  /** Height in px (default 220). */
  height?: number;
  /** Accessible description of the whole chart. */
  ariaLabel: string;
  /** A time series too long for the screen: open at its latest (right) end. */
  startAtEnd?: boolean;
}

/** Vertical bar chart, scales to the container width. */
export function BarChart({
  data,
  height = 220,
  ariaLabel,
  onSelect,
  actionLabel,
  selectedKey,
  startAtEnd,
}: BarChartProps) {
  const { token } = theme.useToken();
  const scroller = useRef<HTMLDivElement>(null);
  const ends = `${data[0]?.label}|${data[data.length - 1]?.label}|${data.length}`;
  // Only when the period changes, so a refresh does not move a chart the person has scrolled.
  useLayoutEffect(() => {
    const el = scroller.current;
    if (startAtEnd && el) el.scrollLeft = el.scrollWidth;
  }, [startAtEnd, ends]);
  const bars = useRef<(SVGGElement | null)[]>([]);
  const [focused, setFocused] = useState<number | null>(null);
  // One tab stop for the whole chart: the bar last focused, else the latest one with visits.
  const lastUsed = data.reduce((last, d, i) => (d.value > 0 ? i : last), 0);
  const tabStop = focused !== null && focused < data.length ? focused : lastUsed;

  const onKeyDown = (e: KeyboardEvent, i: number, d: ChartDatum) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      onSelect?.(d);
      return;
    }
    const next = { ArrowLeft: i - 1, ArrowRight: i + 1, Home: 0, End: data.length - 1 }[e.key];
    if (next === undefined) return;
    e.preventDefault();
    const to = Math.max(0, Math.min(data.length - 1, next));
    setFocused(to);
    bars.current[to]?.focus();
  };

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
    <div ref={scroller} style={{ overflowX: 'auto', maxWidth: '100%' }}>
      <svg
        viewBox={`0 0 ${width} ${height}`}
        // An image hides its children from screen readers; clickable bars must stay reachable.
        role={onSelect ? 'group' : 'img'}
        aria-label={ariaLabel}
        style={{ width: '100%', minWidth: width, height: 'auto', maxHeight: height + 40 }}
      >
        <line x1="0" x2={width} y1={top + plot} y2={top + plot} stroke={token.colorBorder} />
        {data.map((d, i) => {
          const h = (d.value / max) * plot;
          const x = i * slot + (slot - barW) / 2;
          return (
            <g
              key={`${d.label}-${i}`}
              {...(onSelect && {
                ref: (el: SVGGElement | null) => {
                  bars.current[i] = el;
                },
                className: 'eg-chart-bar',
                role: 'button',
                tabIndex: i === tabStop ? 0 : -1,
                'aria-label': actionLabel ? actionLabel(d) : `${d.label}: ${d.value}`,
                'aria-pressed': selectedKey === keyOf(d),
                onClick: () => onSelect(d),
                onFocus: () => setFocused(i),
                onKeyDown: (e: KeyboardEvent) => onKeyDown(e, i, d),
              })}
            >
              {/* The whole column is the target, also for a bar of height zero. */}
              {onSelect && (
                <rect
                  className="eg-chart-target"
                  x={i * slot + 1}
                  y={1}
                  width={slot - 2}
                  height={height - 2}
                  rx={6}
                  fill="transparent"
                  stroke={selectedKey === keyOf(d) ? token.colorPrimary : 'transparent'}
                />
              )}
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

/** Props of {@link HBarList}. */
export interface HBarListProps extends ChartSelection {
  data: readonly ChartDatum[];
}

/** Horizontal ranked bars with the value at the end. */
export function HBarList({ data, onSelect, actionLabel, selectedKey }: HBarListProps) {
  const { token } = theme.useToken();
  const max = Math.max(1, ...data.map((d) => d.value));
  const bar = (d: ChartDatum) => (
    <>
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
    </>
  );
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: onSelect ? 4 : 10 }}>
      {data.map((d, i) =>
        onSelect ? (
          <button
            key={`${keyOf(d)}-${i}`}
            type="button"
            className="eg-chart-row"
            aria-label={actionLabel ? actionLabel(d) : `${d.label}: ${d.value}`}
            aria-pressed={selectedKey === keyOf(d)}
            style={{ borderColor: selectedKey === keyOf(d) ? token.colorPrimary : 'transparent' }}
            onClick={() => onSelect(d)}
          >
            {bar(d)}
          </button>
        ) : (
          <div key={`${keyOf(d)}-${i}`}>{bar(d)}</div>
        ),
      )}
    </div>
  );
}
