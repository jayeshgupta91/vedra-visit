/**
 * @file components/InstallButton.tsx
 * @module web/components
 *
 * "Install app" button. Chromium browsers: opens the native install dialog from the saved
 * `beforeinstallprompt` event. iOS Safari: opens the Add to Home Screen guide. Renders nothing
 * when the app is already installed or the browser cannot install it. No permission required.
 */
import { lazy, Suspense, useState } from 'react';
import { Button } from 'antd';
import { DownloadOutlined } from '@ant-design/icons';
import { useLabel } from '@/i18n/labels';
import { useInstall } from '@/pwa/install';

// The guide pulls in Modal + Steps; it is only needed on iOS, so it loads on demand.
const IosInstallGuide = lazy(() =>
  import('./IosInstallGuide').then((m) => ({ default: m.IosInstallGuide })),
);

/** Props of {@link InstallButton}. */
export interface InstallButtonProps {
  /** Button style; default a secondary button. */
  type?: 'default' | 'primary' | 'link' | 'text';
  /** Stretch to the container width. */
  block?: boolean;
}

/** The install button (or nothing). */
export function InstallButton({ type = 'default', block = false }: InstallButtonProps) {
  const install = useInstall();
  const [guideOpen, setGuideOpen] = useState(false);
  const text = useLabel('pwa.install');

  if (install.installed || (!install.canPrompt && !install.needsIosGuide)) return null;

  return (
    <>
      <Button
        size="large"
        type={type}
        block={block}
        icon={<DownloadOutlined />}
        onClick={() => (install.canPrompt ? void install.prompt() : setGuideOpen(true))}
      >
        {text}
      </Button>
      {guideOpen && (
        <Suspense fallback={null}>
          <IosInstallGuide open onClose={() => setGuideOpen(false)} />
        </Suspense>
      )}
    </>
  );
}
