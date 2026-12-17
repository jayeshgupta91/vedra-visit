/**
 * @file components/PreferencesPanel.tsx
 * @module web/components
 *
 * `PreferencesButton` is a header icon that opens the theme + language switchers
 * (`PreferencesInline`, loaded on demand) in a popover (guard, admin, auditor, login headers).
 * Choices are device preferences, stored locally and contain no personal data. No permission
 * required.
 */
import { lazy, Suspense } from 'react';
import { Button, Popover, Skeleton } from 'antd';
import { SettingOutlined } from '@ant-design/icons';
import { useLabel } from '@/i18n/labels';

const LazyPanel = lazy(() =>
  import('./PreferencesInline').then((m) => ({ default: m.PreferencesPanel })),
);

/** Header icon button that opens the preferences panel in a popover. */
export function PreferencesButton() {
  const label = useLabel('prefs.open');
  return (
    <Popover
      trigger="click"
      placement="bottomRight"
      content={
        <Suspense fallback={<Skeleton active style={{ minWidth: 260 }} paragraph={{ rows: 3 }} />}>
          <LazyPanel />
        </Suspense>
      }
    >
      <Button
        type="text"
        size="large"
        icon={<SettingOutlined />}
        aria-label={label}
        title={label}
      />
    </Popover>
  );
}
