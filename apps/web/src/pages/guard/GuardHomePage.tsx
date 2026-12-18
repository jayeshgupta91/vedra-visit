/**
 * @file pages/guard/GuardHomePage.tsx
 * @module web/pages/guard
 *
 * Guard home: four big tiles (Check-in, Check-out, Inside now, Today's log): one tap to the
 * task, nothing else on the screen (SYSTEM_DESIGN §9.1 "one primary action"). Tiles the role
 * has no permission for are hidden. Works in portrait (2x2 or stacked) and landscape (2x2).
 * A fifth, lazy "Expected today" tile (count of pre-invited people waiting) shows for visit.checkin
 * when `invite.enabled` is on. Governing permissions: visit.checkin, visit.checkout, visit.view (per tile).
 */
import { lazy, Suspense } from 'react';
import { Can } from '@/auth/Can';
import { useConfig } from '@/config/appConfig';
import { BigTile } from '@/components/BigTile';
import { GUARD_NAV } from '@/layouts/navConfig';
import { useLabel, useLabels } from '@/i18n/labels';

// The "Expected today" tile (pre-invited people, ADR-039) is a lazy chunk: the guard route is at its
// size budget, and the tile only exists when `invite.enabled` is on.
const ExpectedTile = lazy(() => import('./ExpectedTile'));

/** Guard home tiles. */
export default function GuardHomePage() {
  const t = useLabels();
  const { inviteEnabled } = useConfig();
  return (
    <div style={{ maxWidth: 1000, margin: '0 auto' }}>
      {/* Plain heading (not antd Typography) keeps the guard's first-load bundle small. */}
      <h2 style={{ marginTop: 0, fontSize: 30, fontWeight: 600, lineHeight: 1.3 }}>
        {useLabel('guard.home.title')}
      </h2>
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 320px), 1fr))',
          gap: 20,
        }}
      >
        {GUARD_NAV.map((item) => (
          <Can key={item.key} permission={item.permission ?? []}>
            <BigTile
              to={item.path}
              icon={item.icon}
              title={t(item.labelKey)}
              description={item.descKey ? t(item.descKey) : undefined}
            />
          </Can>
        ))}
        {inviteEnabled && (
          <Can permission="visit.checkin">
            <Suspense fallback={null}>
              <ExpectedTile />
            </Suspense>
          </Can>
        )}
      </div>
    </div>
  );
}
