/**
 * @file features/visit/BadgeCard.tsx
 * @module web/features/visit
 *
 * The printable visitor pass (DEMO_PLAN scene 4): type-coloured header band, photo, name, host,
 * badge number, check-in ("in") time, valid-until time, a QR code of the visit's `qrToken` (scanned at check-out) and,
 * when `badge.signatureLines` is on (default), blank lines for the visitor's and the employee's
 * handwritten signatures.
 * On paper (`@media print`, features/badge.css) only this card prints, sized for A6 or an 80 mm
 * roll. The `qrcode` library is imported lazily, so it is only downloaded on this screen.
 * Props: `visit` (VisitSummary with a qrToken), `orgName`. Governing permission: visit.checkin
 * (only check-in users receive the qrToken).
 */
import { useEffect, useState } from 'react';
import { Skeleton, Typography } from 'antd';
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

/** Renders `token` as a QR data URL (lazy-loaded `qrcode`). */
function useQrDataUrl(token: string | null): string | null {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!token) return;
    let cancelled = false;
    void import('qrcode').then(async (mod) => {
      const dataUrl = await mod.toDataURL(token, {
        margin: 1,
        width: 280,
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

/** The visitor badge. */
export function BadgeCard({ visit, orgName }: BadgeCardProps) {
  const t = useLabels();
  const qr = useQrDataUrl(visit.qrToken);
  const mobile = useIsMobile();
  const { appName } = useBranding();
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
          padding: '14px 16px',
          textAlign: 'center',
          fontSize: 30,
          fontWeight: 800,
          letterSpacing: 2,
          textTransform: 'uppercase',
          WebkitPrintColorAdjust: 'exact',
          printColorAdjust: 'exact',
        }}
      >
        {visit.visitorType.name}
      </header>
      <div style={{ padding: 16, display: 'flex', gap: 14, alignItems: 'center' }}>
        <VisitorAvatar
          fileId={visit.visitor.photoFileId}
          name={visit.visitor.fullName}
          size={140}
          shape="square"
        />
        <div style={{ flex: 1, minWidth: 0 }}>
          <Typography.Title level={3} style={{ margin: 0, color: '#111', lineHeight: 1.15 }}>
            {visit.visitor.fullName}
          </Typography.Title>
          <div style={{ color: '#555' }}>{visit.visitor.mobileMasked}</div>
          <div style={{ marginTop: 8, fontSize: 13, color: '#555' }}>{t('badge.host')}</div>
          <div style={{ fontWeight: 700, fontSize: 18 }}>{visit.host.name}</div>
          {visit.host.department && <div style={{ color: '#555' }}>{visit.host.department}</div>}
        </div>
      </div>
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          padding: '0 16px 12px',
          gap: 12,
        }}
      >
        <div>
          <div style={{ fontSize: 13, color: '#555' }}>{t('badge.no')}</div>
          <div
            style={{
              fontSize: mobile ? 26 : 34,
              fontWeight: 800,
              letterSpacing: 1,
              overflowWrap: 'anywhere',
            }}
          >
            {visit.badgeNo ?? '—'}
          </div>
          <div style={{ fontSize: 13, color: '#555', marginTop: 6 }}>{t('badge.inTime')}</div>
          <div style={{ fontWeight: 700 }}>{formatTime(visit.checkInAt)}</div>
          <div style={{ fontSize: 13, color: '#555', marginTop: 6 }}>{t('badge.validUntil')}</div>
          <div style={{ fontWeight: 700 }}>{formatDateTime(visit.expectedOutAt)}</div>
          <div style={{ fontSize: 13, color: '#555', marginTop: 6 }}>{t('badge.date')}</div>
          <div>{formatDate(visit.checkInAt)}</div>
        </div>
        <div style={{ width: 150, height: 150 }}>
          {qr ? (
            <img
              src={qr}
              alt={t('badge.qr')}
              width={150}
              height={150}
              style={{ display: 'block' }}
            />
          ) : (
            <Skeleton.Image active style={{ width: 150, height: 150 }} />
          )}
        </div>
      </div>
      {signatureLines && (
        <div
          data-testid="badge-signatures"
          style={{ display: 'flex', gap: 16, padding: '28px 16px 12px' }}
        >
          {[t('badge.signVisitor'), t('badge.signEmployee')].map((label) => (
            <div key={label} style={{ flex: 1, minWidth: 0 }}>
              {/* Blank space above the line is where the pen goes: signed by hand on paper. */}
              <div style={{ borderBottom: '1px solid #333', height: 28 }} />
              <div style={{ fontSize: 12, color: '#555', marginTop: 4, textAlign: 'center' }}>
                {label}
              </div>
            </div>
          ))}
        </div>
      )}
      <footer
        style={{
          borderTop: '1px dashed #bbb',
          padding: '8px 16px',
          textAlign: 'center',
          fontSize: 12,
          color: '#555',
        }}
      >
        {orgName ? `${orgName} · ` : ''}
        {appName} · {t('badge.returnNote')}
      </footer>
    </article>
  );
}
