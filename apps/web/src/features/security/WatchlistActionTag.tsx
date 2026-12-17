/**
 * @file features/security/WatchlistActionTag.tsx
 * @module web/features/security
 *
 * The chip of a watchlist action: ALERT (amber, warning icon) or BLOCK (red, stop icon). Always an
 * icon AND a word, never colour alone (WCAG). Used in the Watchlist table, cards and drawer.
 */
import { Tag } from 'antd';
import { StopOutlined, WarningOutlined } from '@ant-design/icons';
import type { WatchlistActionType } from '@entrygate/shared';
import { useLabels } from '@/i18n/labels';

/** Chip of a watchlist action. */
export function WatchlistActionTag({ action }: { action: WatchlistActionType }) {
  const t = useLabels();
  return action === 'BLOCK' ? (
    <Tag color="red" icon={<StopOutlined />} style={{ fontWeight: 600 }}>
      {t('watchlist.action.BLOCK')}
    </Tag>
  ) : (
    <Tag color="gold" icon={<WarningOutlined />} style={{ fontWeight: 600 }}>
      {t('watchlist.action.ALERT')}
    </Tag>
  );
}
