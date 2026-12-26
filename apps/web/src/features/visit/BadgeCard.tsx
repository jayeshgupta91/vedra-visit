/**
 * @file features/visit/BadgeCard.tsx
 * @module web/features/visit
 *
 * The visitor pass, drawn from the badge template designed in Config Studio (ADR-066). The template
 * decides which blocks are shown, their order, size and colours, the paper and the number of
 * copies; `planPass` (passLayout.ts) turns it into sections, which the shared PDF (badgePdf.ts)
 * draws as well: keep the two in step. The visitor type name is always text on the coloured band,
 * so it still reads on a black-and-white printer; the QR code is the visit's `qrToken`, scanned at
 * check-out; with `badge.signatureLines` there are blank lines to sign by hand.
 * On screen the photo is a centred column; on paper (features/badge.css) only the pass prints, the
 * photo moves to the left and sizes are in mm. `asPrinted` shows the paper look on screen (the
 * designer's preview). The `qrcode` library is loaded only here.
 * Governing permission: visit.checkin (only check-in users receive the qrToken).
 * Config: badge template, `badge.signatureLines`, `badge.mobileDisplay` (through the visit),
 * `badge.instructionsEnabled` + `badge.instructions`, branding.
 */
import { Fragment, useEffect, useState, type CSSProperties } from 'react';
import { Skeleton } from 'antd';
import type { PrintBadgeTemplate, VisitSummary } from '@entrygate/shared';
import { VisitorAvatar } from '@/components/VisitorAvatar';
import { useConfig } from '@/config/appConfig';
import { useLabels } from '@/i18n/labels';
import { useBranding } from '@/theme/branding';
import { formatDate, formatDateTime, formatTime } from '@/lib/format';
import {
  PASS_MARGIN_MM,
  PASS_PAPERS,
  answerReader,
  instructionsPt,
  passMobileOf,
  passColors,
  planPass,
  type PassColors,
  type PassFact,
  type PassLine,
  type PassSection,
} from './passLayout';
import '../badge.css';

/** What the pass needs of a visit; the form answers fill the company block. */
export type PassVisit = VisitSummary & {
  customData?: Record<string, unknown>;
  /** The mobile number to print (`badge.mobileDisplay`, ADR-072): null = none. */
  passMobile?: string | null;
};

/** Props of {@link BadgeCard}. */
export interface BadgeCardProps {
  visit: PassVisit;
  /** Organisation name printed at the bottom. */
  orgName: string;
  /** The design to print (`usePrintTemplate`). */
  template: Pick<PrintBadgeTemplate, 'paper' | 'copies' | 'definition'>;
  /** Shows one pass with the paper layout, for the designer's preview; it never prints. */
  asPrinted?: boolean;
}

/** Renders `token` as a QR data URL (lazy-loaded `qrcode`). */
function useQrDataUrl(token: string | null): string | null {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!token) return;
    let cancelled = false;
    void import('qrcode').then(async (mod) => {
      // 400 px source so it stays crisp when printed at ~30 mm on a 203 dpi thermal printer.
      const dataUrl = await mod.toDataURL(token, {
        margin: 1,
        width: 400,
        errorCorrectionLevel: 'M',
      });
      if (!cancelled) setUrl(dataUrl);
    });
    return () => {
      cancelled = true;
    };
  }, [token]);
  return url;
}

/** A CSS custom property that enlarges the photo or QR code (badge.css). */
const scaled = (scale: number) => ({ '--eg-scale': scale }) as CSSProperties;

/** Everything the parts of the pass share. */
interface PartProps {
  visit: PassVisit;
  colors: PassColors;
}

/** One line of text: name (with the mobile), company, host or free text. */
function Line({
  line,
  divider,
  visit,
  colors,
}: PartProps & {
  line: PassLine;
  /** A thin rule above the host, when something stands above it beside the photo. */
  divider?: boolean;
}) {
  const t = useLabels();
  const px = (size: number) => size * line.scale;
  if (line.kind === 'name') {
    const mobile = passMobileOf(visit);
    return (
      <>
        <div
          style={{ fontSize: px(26), fontWeight: 800, lineHeight: 1.15, overflowWrap: 'anywhere' }}
        >
          {visit.visitor.fullName}
        </div>
        {/* Masked by default, even for users who see full numbers (ADR-049): the pass may be lost
            or left behind. An admin can choose the full number or none (ADR-072). */}
        {mobile && <div style={{ fontSize: px(14), color: colors.muted }}>{mobile}</div>}
      </>
    );
  }
  if (line.kind === 'host') {
    return (
      <>
        <div
          style={{
            ...(divider ? { marginTop: 8, paddingTop: 6, borderTop: '1px solid #bbb' } : {}),
            fontSize: px(12),
            color: colors.muted,
            textTransform: 'uppercase',
          }}
        >
          {t('badge.host')}
        </div>
        <div style={{ fontWeight: 700, fontSize: px(18), lineHeight: 1.2 }}>{visit.host.name}</div>
        {visit.host.department && (
          <div style={{ fontSize: px(14), color: colors.muted }}>{visit.host.department}</div>
        )}
      </>
    );
  }
  return (
    <div
      style={{
        fontSize: px(16),
        fontWeight: line.kind === 'company' ? 600 : 400,
        lineHeight: 1.25,
        overflowWrap: 'anywhere',
      }}
    >
      {line.text}
    </div>
  );
}

/** A small label above a value, used in the facts grid. */
function Fact({
  label,
  value,
  span,
  scale,
  muted,
}: {
  label: string;
  value: string;
  /** Spans the whole facts grid (for long values). */
  span?: boolean;
  scale: number;
  muted: string;
}) {
  return (
    <div style={{ gridColumn: span ? '1 / -1' : undefined, minWidth: 0 }}>
      <div style={{ fontSize: 12 * scale, color: muted, textTransform: 'uppercase' }}>{label}</div>
      <div
        style={{
          fontSize: 16 * scale,
          fontWeight: 700,
          lineHeight: 1.25,
          overflowWrap: 'anywhere',
        }}
      >
        {value}
      </div>
    </div>
  );
}

/** The facts of one block: the badge number, or date + time in + valid until. */
function FactGroup({ fact, visit, colors }: PartProps & { fact: PassFact }) {
  const t = useLabels();
  const look = { scale: fact.scale, muted: colors.muted };
  if (fact.kind === 'badgeNo') {
    return <Fact label={t('badge.no')} value={visit.badgeNo ?? '—'} span {...look} />;
  }
  return (
    <>
      <Fact label={t('badge.date')} value={formatDate(visit.checkInAt)} {...look} />
      <Fact label={t('badge.inTime')} value={formatTime(visit.checkInAt)} {...look} />
      {/* No maximum stay (ADR-065): nothing to print. */}
      {visit.expectedOutAt && (
        <Fact
          label={t('badge.validUntil')}
          value={formatDateTime(visit.expectedOutAt)}
          span
          {...look}
        />
      )}
    </>
  );
}

/** One section of the pass. */
function Section({
  section,
  visit,
  colors,
  orgName,
  qr,
}: PartProps & { section: PassSection; orgName: string; qr: string | null }) {
  const t = useLabels();
  const { appName, logoUrl } = useBranding();
  switch (section.kind) {
    case 'band':
      return (
        <header
          style={{
            background: colors.band,
            color: '#fff',
            // A solid black rule keeps the band visible when a mono printer drops the colour.
            borderBottom: '3px solid #111',
            padding: '12px 16px',
            textAlign: 'center',
            fontSize: 28 * section.scale,
            fontWeight: 800,
            letterSpacing: 2,
            textTransform: 'uppercase',
            overflowWrap: 'anywhere',
          }}
        >
          {visit.visitorType.name}
        </header>
      );
    case 'logo':
      return (
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 6,
            padding: '6px 16px 0',
            fontSize: 12 * section.scale,
            fontWeight: 600,
            color: colors.muted,
          }}
        >
          {/* Decorative: the app name next to it carries the meaning. */}
          {logoUrl && (
            <img
              src={logoUrl}
              alt=""
              width={18 * section.scale}
              height={18 * section.scale}
              style={{ display: 'block' }}
            />
          )}
          {appName}
        </div>
      );
    case 'hero':
      return (
        <div className="eg-badge-hero">
          <div className="eg-badge-photo" style={scaled(section.scale)}>
            <VisitorAvatar
              fileId={visit.visitor.photoFileId}
              name={visit.visitor.fullName}
              size={176}
              shape="square"
            />
          </div>
          {section.beside.length > 0 && (
            <div className="eg-badge-beside">
              {section.beside.map((line, i) => (
                <Line key={i} line={line} divider={i > 0} visit={visit} colors={colors} />
              ))}
            </div>
          )}
        </div>
      );
    case 'line':
      return (
        <div style={{ padding: '8px 16px 0', textAlign: 'center' }}>
          <Line line={section.line} visit={visit} colors={colors} />
        </div>
      );
    case 'facts':
      return (
        <div className="eg-badge-row">
          {section.facts.length > 0 && (
            <div className="eg-badge-facts">
              {section.facts.map((fact, i) => (
                <FactGroup key={i} fact={fact} visit={visit} colors={colors} />
              ))}
            </div>
          )}
          {section.qr !== null && (
            <div className="eg-badge-qr" style={scaled(section.qr)}>
              {qr ? (
                <img src={qr} alt={t('badge.qr')} />
              ) : (
                <Skeleton.Image active style={{ width: '100%', height: '100%' }} />
              )}
            </div>
          )}
        </div>
      );
    case 'signatures':
      return (
        <div
          data-testid="badge-signatures"
          style={{ display: 'flex', gap: 16, padding: '24px 16px 4px' }}
        >
          {[t('badge.signVisitor'), t('badge.signEmployee')].map((label) => (
            <div key={label} style={{ flex: 1, minWidth: 0 }}>
              {/* Blank space above the line is where the pen goes: signed by hand on paper. */}
              <div style={{ borderBottom: `1px solid ${colors.text}`, height: 24 }} />
              <div style={{ fontSize: 12, color: colors.muted, marginTop: 4, textAlign: 'center' }}>
                {label}
              </div>
            </div>
          ))}
        </div>
      );
    case 'org':
      return section.footer ? (
        <footer
          style={{
            marginTop: 12,
            borderTop: '1px dashed #888',
            padding: '8px 16px',
            textAlign: 'center',
            fontSize: 12 * section.scale,
            color: colors.muted,
          }}
        >
          {orgName ? `${orgName} · ` : ''}
          {appName} · {t('badge.returnNote')}
        </footer>
      ) : (
        <div
          style={{
            padding: '8px 16px',
            textAlign: 'center',
            fontSize: 14 * section.scale,
            fontWeight: 600,
          }}
        >
          {orgName || appName}
        </div>
      );
  }
}

/**
 * The safety instructions (ADR-073): on paper only, on the lower half of an A4 sheet or on a page
 * of their own on small paper (badge.css). `preview` shows them under the designer's pass.
 */
function Instructions({ lines, preview }: { lines: readonly string[]; preview: boolean }) {
  const t = useLabels();
  return (
    <section
      className={preview ? 'eg-instructions eg-instructions--preview' : 'eg-instructions'}
      style={{ '--eg-instructions-size': `${instructionsPt(lines)}pt` } as CSSProperties}
    >
      <h2>{t('badge.instructions')}</h2>
      <ol>
        {lines.map((line, i) => (
          <li key={i}>{line}</li>
        ))}
      </ol>
    </section>
  );
}

/** The visitor badge, once on screen and `copies` times on paper. */
export function BadgeCard({ visit, orgName, template, asPrinted = false }: BadgeCardProps) {
  const t = useLabels();
  const qr = useQrDataUrl(visit.qrToken);
  const { badgeSignatureLines, passInstructions } = useConfig();
  const { definition } = template;
  const colors = passColors(definition, visit.visitorType.color);
  const paper = PASS_PAPERS[template.paper];
  const sections = planPass(
    definition,
    answerReader(visit.customData, t('common.yes'), t('common.no')),
    badgeSignatureLines,
  );
  const className = [
    'eg-pass',
    paper.narrow ? 'eg-pass--narrow' : '',
    asPrinted ? 'eg-pass--paper' : '',
  ]
    .filter(Boolean)
    .join(' ');
  return (
    <div className={asPrinted ? undefined : 'eg-badge-print'} style={{ width: '100%' }}>
      {/* The paper comes from the template, so the page size cannot be in the style sheet. */}
      {!asPrinted && (
        <style>{`@page { size: ${paper.pageSize}; margin: ${PASS_MARGIN_MM}mm; }`}</style>
      )}
      {Array.from({ length: asPrinted ? 1 : template.copies }, (_, copy) => {
        const pass = (
          <article
            className={copy > 0 ? `${className} eg-pass--copy` : className}
            aria-label={t('badge.title')}
            aria-hidden={copy > 0 || undefined}
            style={
              {
                '--eg-paper-width': `${paper.widthMm}mm`,
                background: colors.background,
                color: colors.text,
              } as CSSProperties
            }
          >
            {sections.map((section, i) => (
              <Section
                key={i}
                section={section}
                visit={visit}
                colors={colors}
                orgName={orgName}
                qr={qr}
              />
            ))}
          </article>
        );
        // Without instructions the markup, and so the print, is exactly the pass alone.
        return passInstructions.length > 0 ? (
          <Fragment key={copy}>
            <div className="eg-sheet-pass">{pass}</div>
            <Instructions lines={passInstructions} preview={asPrinted} />
          </Fragment>
        ) : (
          <Fragment key={copy}>{pass}</Fragment>
        );
      })}
    </div>
  );
}
