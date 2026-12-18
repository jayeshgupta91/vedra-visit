/**
 * @file components/PreferencesPopover.tsx
 * @module web/components
 *
 * The popover half of `PreferencesButton`: the header icon wrapped in an antd `Popover` that shows
 * the theme + language switchers. Split into its own lazy chunk because antd's Popover / Tooltip
 * stack is about 18 KB gzipped and nothing else on the guard route uses it, so the guard's first
 * download stays within its 250 KB budget (CONVENTIONS §7). Opens at once when it is mounted by the
 * first tap and keeps keyboard focus on the trigger. No personal data, no permission required.
 */
import { lazy, Suspense } from 'react';
import { Button, Popover, Skeleton } from 'antd';
import { SettingOutlined } from '@ant-design/icons';

const LazyPanel = lazy(() =>
  import('./PreferencesInline').then((m) => ({ default: m.PreferencesPanel })),
);

/** Props of {@link PreferencesPopover}. */
export interface PreferencesPopoverProps {
  /** Accessible name and tooltip of the icon button (already translated). */
  label: string;
}

/** The preferences icon button with its popover, open on mount. */
export default function PreferencesPopover({ label }: PreferencesPopoverProps) {
  return (
    <Popover
      trigger="click"
      placement="bottomRight"
      defaultOpen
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
        autoFocus
      />
    </Popover>
  );
}
