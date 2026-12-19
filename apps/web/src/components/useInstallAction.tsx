/**
 * @file components/useInstallAction.tsx
 * @module web/components
 *
 * One "Install app" action for every place that offers it: the install button (login page, Host
 * settings, signed-in headers on a wide screen) and the account menus (`AccountMenu`,
 * `LightAccountMenu`), where phones find it because their headers have no room for another button.
 * Chromium: opens the browser's install dialog. iOS Safari: opens the Add to Home Screen guide,
 * which loads on demand (Modal + Steps stay out of the guard's first download).
 * No permission required.
 */
import { lazy, Suspense, useState } from 'react';
import type { ReactNode } from 'react';
import { useInstall } from '@/pwa/install';

const IosInstallGuide = lazy(() =>
  import('./IosInstallGuide').then((m) => ({ default: m.IosInstallGuide })),
);

/** What {@link useInstallAction} gives its caller. */
export interface InstallAction {
  /** The app can be installed here and is not installed yet. */
  available: boolean;
  /** Starts the install (browser dialog or iOS guide). */
  run: () => void;
  /** The iOS guide when open; render it anywhere in the caller's tree. */
  guide: ReactNode;
}

/** The install action and its iOS guide (see file header). */
export function useInstallAction(): InstallAction {
  const install = useInstall();
  const [guideOpen, setGuideOpen] = useState(false);
  return {
    available: !install.installed && (install.canPrompt || install.needsIosGuide),
    run: () => (install.canPrompt ? void install.prompt() : setGuideOpen(true)),
    guide: guideOpen ? (
      <Suspense fallback={null}>
        <IosInstallGuide open onClose={() => setGuideOpen(false)} />
      </Suspense>
    ) : null,
  };
}
