/**
 * @file features/studio/BadgePreview.tsx
 * @module web/features/studio
 *
 * Live preview of a badge template in the badge designer. It is the real pass (`BadgeCard` with
 * its paper layout, ADR-066) for a sample visitor, never real data, so the preview cannot differ
 * from what the gate prints. The badge number is made by the SAME pattern code the API uses
 * (`formatBadgeNumber` with the tenant's `badge.numberFormat`).
 * The mobile number follows `badge.mobileDisplay`.
 * Props: `paper`, `definition`, `numberFormat`.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { PASS_MOBILE_DISPLAYS, type BadgeDefinition, type BadgePaperSize } from '@entrygate/shared';
import { useAuth } from '@/auth/authContext';
import { useSnapshot } from '@/config/snapshotStore';
import { BadgeCard } from '@/features/visit/BadgeCard';
import { PASS_PAPERS } from '@/features/visit/passLayout';
import { useLabels } from '@/i18n/labels';
import { sampleBadgeNumber, sampleVisit } from './badgeModel';

/** Props of {@link BadgePreview}. */
export interface BadgePreviewProps {
  paper: BadgePaperSize;
  definition: BadgeDefinition;
  /** The tenant's `badge.numberFormat`; an invalid pattern falls back to the default one. */
  numberFormat: string;
}

/** CSS pixels per millimetre. */
const MM = 96 / 25.4;

/** The preview, at its printed size or made smaller as a whole to fit the column. */
export function BadgePreview({ paper, definition, numberFormat }: BadgePreviewProps) {
  const t = useLabels();
  const { user } = useAuth();
  const setting = useSnapshot()?.values['badge.mobileDisplay'];
  const mobileDisplay = PASS_MOBILE_DISPLAYS.find((d) => d === setting) ?? 'MASKED';
  const visit = useMemo(
    () => sampleVisit(definition, sampleBadgeNumber(numberFormat), mobileDisplay),
    [definition, numberFormat, mobileDisplay],
  );
  // Squeezing the pass would wrap its text differently from the paper, so it is scaled instead.
  const box = useRef<HTMLDivElement>(null);
  const [room, setRoom] = useState(Infinity);
  useEffect(() => {
    const el = box.current;
    if (!el || typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(() => setRoom(el.clientWidth));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  const zoom = Math.min(1, room / (PASS_PAPERS[paper].widthMm * MM));
  return (
    <div ref={box} role="img" aria-label={t('studio.badge.previewLabel')}>
      <div style={{ zoom: zoom > 0 ? zoom : 1 }}>
        <BadgeCard
          visit={visit}
          orgName={user?.tenant.name ?? ''}
          template={{ paper, copies: 1, definition }}
          asPrinted
        />
      </div>
    </div>
  );
}
