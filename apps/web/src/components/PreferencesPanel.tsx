/**
 * @file components/PreferencesPanel.tsx
 * @module web/components
 *
 * `PreferencesButton` is a header icon that opens the theme + language switchers
 * (`PreferencesInline`, loaded on demand) in a popover (guard, admin, auditor, login headers).
 * Until the first tap it is a plain button; the tap loads the popover chunk
 * (`PreferencesPopover.tsx`, antd Popover + Tooltip) and it opens as soon as it arrives, so those
 * ~18 KB are not part of the guard route's first download (CONVENTIONS §7).
 * Choices are device preferences, stored locally and contain no personal data. No permission
 * required.
 */
import { lazy, Suspense, useState } from 'react';
import { Button } from 'antd';
import { SettingOutlined } from '@ant-design/icons';
import { useLabel } from '@/i18n/labels';

const LazyPopover = lazy(() => import('./PreferencesPopover'));

/** Header icon button that opens the preferences panel in a popover. */
export function PreferencesButton() {
  const label = useLabel('prefs.open');
  const [armed, setArmed] = useState(false);
  const plain = (
    <Button
      type="text"
      size="large"
      icon={<SettingOutlined />}
      aria-label={label}
      title={label}
      aria-haspopup="dialog"
      onClick={() => setArmed(true)}
    />
  );
  if (!armed) return plain;
  return (
    <Suspense fallback={plain}>
      <LazyPopover label={label} />
    </Suspense>
  );
}
