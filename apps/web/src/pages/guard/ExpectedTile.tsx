/**
 * @file pages/guard/ExpectedTile.tsx
 * @module web/pages/guard
 *
 * The "Expected today" tile of the guard home: same big tile as the others, with the number of
 * pre-invited people still waiting. It is its own lazy chunk (loaded by `GuardHomePage` only when
 * `invite.enabled` is on and the guard may check visitors in), because the guard route is at its
 * 250 KB budget (CONVENTIONS §7). It also registers the lazy screen labels it needs.
 * Governing permission: visit.checkin (the home page checks it before loading this chunk).
 */
import { CalendarOutlined } from '@ant-design/icons';
import '@/i18n/screens';
import { useExpectedCount } from '@/api/invites';
import { BigTile } from '@/components/BigTile';
import { useLabels } from '@/i18n/labels';

/** The tile. */
export default function ExpectedTile() {
  const t = useLabels();
  const count = useExpectedCount();
  return (
    <BigTile
      to="/guard/expected"
      icon={<CalendarOutlined />}
      title={t('inv.nav.guardExpected')}
      description={
        count === null
          ? t('inv.tile.desc')
          : count === 0
            ? t('inv.tile.none')
            : t('inv.tile.count', { n: count })
      }
    />
  );
}
