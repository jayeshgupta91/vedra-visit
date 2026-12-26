/**
 * @file features/visit/SafetyNotice.tsx
 * @module web/features/visit
 *
 * The safety notice that goes with the visitor pass (ADR-073, ADR-074): a header band with a shield
 * and one card per rule with its sign (safetySigns.ts), usually as a board of signs. It is on paper only, on the lower half of an
 * A4 sheet or on a page of its own on small paper (features/badge.css), and under the designer's
 * preview. badgePdf.ts draws the same notice for the shared PDF: keep the two in step.
 * It is imported with the pass itself (not lazily), so it cannot be missing when printing starts.
 */
import type { CSSProperties } from 'react';
import { useLabels } from '@/i18n/labels';
import {
  NOTICE_BLUE,
  NOTICE_NAVY,
  SHIELD_SHAPES,
  SIGN_BOX,
  noticeCells,
  noticeLayout,
  signOf,
  signShapes,
  type Shape,
} from './safetySigns';

/** The paths of a drawing. */
function Paths({ shapes }: { shapes: readonly Shape[] }) {
  return shapes.map(({ d, fill, stroke, width, at }, i) => (
    <path
      key={i}
      d={d}
      fill={fill ?? 'none'}
      stroke={stroke ?? 'none'}
      strokeWidth={width}
      strokeLinecap="round"
      strokeLinejoin="round"
      transform={at ? `translate(${at.x} ${at.y}) scale(${at.scale})` : undefined}
    />
  ));
}

/** The sign of one rule. Decorative: the rule's text says everything the sign does. */
function Sign({ line, number }: { line: string; number: number }) {
  const sign = signOf(line);
  return (
    <svg
      className="eg-instructions-sign"
      viewBox={`0 0 ${SIGN_BOX} ${SIGN_BOX}`}
      data-sign={sign.kind === 'number' ? sign.kind : `${sign.kind} ${sign.icon}`}
      aria-hidden="true"
    >
      <Paths shapes={signShapes(sign)} />
      {sign.kind === 'number' && (
        <text
          x="24"
          y="24.5"
          fill={NOTICE_NAVY}
          fontSize="23"
          fontWeight="800"
          textAnchor="middle"
          dominantBaseline="central"
        >
          {number}
        </text>
      )}
    </svg>
  );
}

/** Props of {@link SafetyNotice}. */
export interface SafetyNoticeProps {
  /** `badge.instructions`, one entry per rule; the caller renders nothing when there are none. */
  lines: readonly string[];
  /** Shows the notice on screen under the designer's pass. */
  preview: boolean;
  /** A 58 mm roll: smaller signs and type. */
  narrow: boolean;
  /** Width of the pass on the template's paper, for the preview. */
  paperWidthMm: number;
}

/**
 * The notice. Config: `badge.instructionsEnabled` + `badge.instructions` (through `lines`); shown
 * to whoever may print the pass (visit.checkin).
 */
export function SafetyNotice({ lines, preview, narrow, paperWidthMm }: SafetyNoticeProps) {
  const t = useLabels();
  const layout = noticeLayout(lines);
  const cells = noticeCells(lines.length, layout);
  const className = [
    'eg-instructions',
    preview ? 'eg-instructions--preview' : '',
    narrow ? 'eg-instructions--narrow' : '',
    layout.stacked ? 'eg-instructions--stacked' : '',
    lines.length > 6 ? 'eg-instructions--many' : '',
  ]
    .filter(Boolean)
    .join(' ');
  return (
    // The room the pass leaves on the sheet; badge.css measures it in print.
    <div className="eg-notice-room">
      <section
        className={className}
        style={
          {
            '--eg-navy': NOTICE_NAVY,
            '--eg-blue': NOTICE_BLUE,
            '--eg-paper-width': `${paperWidthMm}mm`,
            '--eg-n-tracks': 2 * layout.columns,
            '--eg-n-lines': layout.textLines,
            '--eg-n-sign': `${layout.signMm}mm`,
            '--eg-n-pt': `${layout.pt}pt`,
            '--eg-n-head': `${layout.headMm}mm`,
            '--eg-n-title': `${layout.titlePt}pt`,
            '--eg-n-pad': `${layout.padMm}mm`,
            '--eg-n-gap': `${layout.gapMm}mm`,
            '--eg-n-card-pad': `${layout.cardPadMm}mm`,
            '--eg-n-line': layout.line,
          } as CSSProperties
        }
      >
        <header>
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <Paths shapes={SHIELD_SHAPES} />
          </svg>
          <h2>{t('badge.instructions')}</h2>
        </header>
        <ol>
          {lines.map((line, i) => (
            // The place in the grid of the half sheet; the list of small paper ignores it.
            <li key={i} style={{ gridColumn: `${cells[i]?.start} / span ${cells[i]?.span}` }}>
              <Sign line={line} number={i + 1} />
              <span>{line}</span>
            </li>
          ))}
        </ol>
      </section>
    </div>
  );
}
