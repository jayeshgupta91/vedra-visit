/**
 * @file components/InstallButton.tsx
 * @module web/components
 *
 * "Install app" button. Chromium browsers: opens the native install dialog from the saved
 * `beforeinstallprompt` event. iOS Safari: opens the Add to Home Screen guide. Renders nothing
 * when the app is already installed or the browser cannot install it. No permission required.
 * Used on the login page, in Host settings, and in every signed-in header (`variant="header"`).
 * The header form shows on wide screens only: a phone's header is already full, so phones get
 * "Install app" in the account menu instead (`useInstallAction`).
 */
import { Button } from 'antd';
import { DownloadOutlined } from '@ant-design/icons';
import { useLabel } from '@/i18n/labels';
import { useIsMobile } from '@/lib/useMediaQuery';
import { useInstallAction } from './useInstallAction';

/** Props of {@link InstallButton}. */
export interface InstallButtonProps {
  /** Button style; default a secondary button. */
  type?: 'default' | 'primary' | 'link' | 'text';
  /** Stretch to the container width. */
  block?: boolean;
  /** `header`: the top-bar form, hidden on a phone (it is in the account menu there). */
  variant?: 'default' | 'header';
}

/** The install button (or nothing). */
export function InstallButton({
  type = 'default',
  block = false,
  variant = 'default',
}: InstallButtonProps) {
  const install = useInstallAction();
  const mobile = useIsMobile();
  const text = useLabel('pwa.install');

  if (!install.available || (variant === 'header' && mobile)) return null;

  return (
    <>
      <Button
        size="large"
        type={type}
        block={block}
        icon={<DownloadOutlined />}
        onClick={install.run}
      >
        {text}
      </Button>
      {install.guide}
    </>
  );
}
