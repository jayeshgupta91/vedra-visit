/**
 * @file features/visit/BadgeCard.tsx
 * @module web/features/visit
 *
 * The printable visitor pass (DEMO_PLAN scene 4), laid out to be read at a glance by security:
 * type-coloured header band (the visitor type name in text as well, so it still reads on a
 * black-and-white printer), a thin brand strip (logo + app name), a large visitor photo with the
 * name, masked mobile and the host ("Meeting"), a bordered badge number, the date / check-in
 * ("in") time / valid-until facts beside a QR code of the visit's `qrToken` (scanned at
 * check-out) and, when `badge.signatureLines` is on (default), blank lines for the visitor's and
 * the employee's handwritten signatures, then a footer (organisation, app, return note).
 * On screen the hero is a centred column; on paper (`@media print`, features/badge.css) only
 * this card prints, the hero becomes photo-left and sizes switch to mm so the whole pass fits one
 * A6 page or an 80 mm roll. The `qrcode` library is imported lazily, so it is only downloaded on
 * this screen.
 * Props: `visit` (VisitSummary with a qrToken), `orgName`. Governing permission: visit.checkin
 * (only check-in users receive the qrToken). Config: `badge.signatureLines`, branding.
 */
import { useEffect, useState } from 'react';
import { Skeleton } from 'antd';
import type { VisitSummary } from '@entrygate/shared';
import { VisitorAvatar } from '@/components/VisitorAvatar';
import { useConfig } from '@/config/appConfig';
import { useLabels } from '@/i18n/labels';
import { useBranding } from '@/theme/branding';
import { formatDate, formatDateTime, formatTime } from '@/lib/format';
import { useIsMobile } from '@/lib/useMediaQuery';
import '../badge.css';

/** Props of {@link BadgeCard}. */
export interface BadgeCardProps {
  visit: VisitSummary;
  /** Organisation name printed at the bottom. */
  orgName: string;
}

/** Muted label colour: dark enough to stay legible on a black-and-white printer. */
const LABEL_COLOR = '#444';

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

/** A small label above a value, used in the facts grid. */
function Fact({
  label,
  value,
  span,
}: {
  label: string;
  value: string;
  /** Spans both columns of the facts grid (for the long valid-until value). */
  span?: boolean;
}) {
  return (
    <div style={{ gridColumn: span ? '1 / -1' : undefined, minWidth: 0 }}>
      <div style={{ fontSize: 12, color: LABEL_COLOR, textTransform: 'uppercase' }}>{label}</div>
      <div style={{ fontSize: 16, fontWeight: 700, lineHeight: 1.25 }}>{value}</div>
    </div>
  );
}

/** The visitor badge. */
export function BadgeCard({ visit, orgName }: BadgeCardProps) {
  const t = useLabels();
  const qr = useQrDataUrl(visit.qrToken);
  const mobile = useIsMobile();
  const { appName, logoUrl } = useBranding();
  const { badgeSignatureLines: signatureLines } = useConfig();
  return (
    <article
      className="eg-badge-print"
      aria-label={t('badge.title')}
      style={{
        width: 380,
        maxWidth: '100%',
        margin: '0 auto',
        background: '#fff',
        color: '#111',
        border: '2px solid #d9d9d9',
        borderRadius: 16,
        overflow: 'hidden',
        boxShadow: '0 6px 24px rgba(0,0,0,0.12)',
      }}
    >
      <header
        style={{
          background: visit.visitorType.color,
          color: '#fff',
          // A solid black rule keeps the band visible when a mono printer drops the colour.
          borderBottom: '3px solid #111',
          padding: '12px 16px',
          textAlign: 'center',
          fontSize: 28,
          fontWeight: 800,
          letterSpacing: 2,
          textTransform: 'uppercase',
          WebkitPrintColorAdjust: 'exact',
          printColorAdjust: 'exact',
        }}
      >
        {visit.visitorType.name}
      </header>
      {logoUrl && (
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 6,
            padding: '6px 16px 0',
            fontSize: 12,
            fontWeight: 600,
            color: LABEL_COLOR,
          }}
        >
          {/* Decorative: the app name next to it carries the meaning. */}
          <img src={logoUrl} alt="" width={18} height={18} style={{ display: 'block' }} />
          {appName}
        </div>
      )}
      <div className="eg-badge-hero">
        <div className="eg-badge-photo">
          <VisitorAvatar
            fileId={visit.visitor.photoFileId}
            name={visit.visitor.fullName}
            size={176}
            shape="square"
          />
        </div>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div
            style={{
              fontSize: 26,
              fontWeight: 800,
              lineHeight: 1.15,
              overflowWrap: 'anywhere',
            }}
          >
            {visit.visitor.fullName}
          </div>
          <div style={{ fontSize: 14, color: LABEL_COLOR }}>{visit.visitor.mobileMasked}</div>
          <div
            style={{
              marginTop: 8,
              paddingTop: 6,
              borderTop: '1px solid #bbb',
              fontSize: 12,
              color: LABEL_COLOR,
              textTransform: 'uppercase',
            }}
          >
            {t('badge.host')}
          </div>
          <div style={{ fontWeight: 700, fontSize: 18, lineHeight: 1.2 }}>{visit.host.name}</div>
          {visit.host.department && (
            <div style={{ fontSize: 14, color: LABEL_COLOR }}>{visit.host.department}</div>
          )}
        </div>
      </div>
      {/*
        Label above, number centred below: side by side, a number like "HQ-261219-0007" at this
        size did not fit next to the label and broke mid-number. Only a very long custom format
        (badge.numberFormat) wraps, and then only after a hyphen.
      */}
      <div
        style={{
          margin: '4px 16px 0',
          padding: '6px 12px 8px',
          border: '1.5px solid #111',
          borderRadius: 8,
          textAlign: 'center',
        }}
      >
        <div
          style={{
            fontSize: 11,
            color: LABEL_COLOR,
            textTransform: 'uppercase',
            letterSpacing: 1.5,
          }}
        >
          {t('badge.no')}
        </div>
        <div
          style={{
            fontSize: mobile ? 22 : 26,
            fontWeight: 800,
            lineHeight: 1.2,
            letterSpacing: 0.5,
            fontVariantNumeric: 'tabular-nums',
          }}
        >
          {visit.badgeNo ?? '—'}
        </div>
      </div>
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          padding: '12px 16px 0',
          gap: 12,
        }}
      >
        <div className="eg-badge-facts" style={{ flex: 1, minWidth: 0 }}>
          <Fact label={t('badge.date')} value={formatDate(visit.checkInAt)} />
          <Fact label={t('badge.inTime')} value={formatTime(visit.checkInAt)} />
          <Fact label={t('badge.validUntil')} value={formatDateTime(visit.expectedOutAt)} span />
        </div>
        <div className="eg-badge-qr">
          {qr ? (
            <img src={qr} alt={t('badge.qr')} />
          ) : (
            <Skeleton.Image active style={{ width: '100%', height: '100%' }} />
          )}
        </div>
      </div>
      {signatureLines && (
        <div
          data-testid="badge-signatures"
          style={{ display: 'flex', gap: 16, padding: '24px 16px 4px' }}
        >
          {[t('badge.signVisitor'), t('badge.signEmployee')].map((label) => (
            <div key={label} style={{ flex: 1, minWidth: 0 }}>
              {/* Blank space above the line is where the pen goes: signed by hand on paper. */}
              <div style={{ borderBottom: '1px solid #111', height: 24 }} />
              <div style={{ fontSize: 12, color: LABEL_COLOR, marginTop: 4, textAlign: 'center' }}>
                {label}
              </div>
            </div>
          ))}
        </div>
      )}
      <footer
        style={{
          marginTop: 12,
          borderTop: '1px dashed #888',
          padding: '8px 16px',
          textAlign: 'center',
          fontSize: 12,
          color: LABEL_COLOR,
        }}
      >
        {orgName ? `${orgName} · ` : ''}
        {appName} · {t('badge.returnNote')}
      </footer>
    </article>
  );
}
