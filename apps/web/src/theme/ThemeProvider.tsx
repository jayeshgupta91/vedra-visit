/**
 * @file theme/ThemeProvider.tsx
 * @module web/theme
 *
 * App-wide visual setup: the AntD `ConfigProvider` (theme tokens from the selected mode and the
 * tenant branding, antd locale for the selected language) plus the persisted display mode.
 * Also mirrors the mode to `<html data-theme>` (for our own CSS) and `<meta name="theme-color">`
 * (browser/PWA chrome colour).
 */
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { ConfigProvider } from 'antd';
import enGB from 'antd/locale/en_GB';
import hiIN from 'antd/locale/hi_IN';
import { useLanguage } from '@/i18n/labels';
import { useBranding } from './branding';
import { ThemeContext } from './themeContext';
import { buildTheme, THEME_MODES, type ThemeMode } from './themes';

const STORAGE_KEY = 'eg.theme';

/** First visit: honour the OS setting (high contrast, then dark), otherwise light. */
function initialMode(): ThemeMode {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    const found = THEME_MODES.find((m) => m === stored);
    if (found) return found;
    if (window.matchMedia('(prefers-contrast: more)').matches) return 'contrast';
    if (window.matchMedia('(prefers-color-scheme: dark)').matches) return 'dark';
  } catch {
    // matchMedia/localStorage unavailable (private mode, tests): use the default.
  }
  return 'light';
}

/**
 * Wraps the app in the AntD `ConfigProvider` and provides the display mode.
 *
 * @param props.children - The app.
 */
export function ThemeProvider({ children }: { children: ReactNode }) {
  const branding = useBranding();
  const { language } = useLanguage();
  const [mode, setModeState] = useState<ThemeMode>(initialMode);

  const setMode = useCallback((next: ThemeMode) => {
    setModeState(next);
    try {
      localStorage.setItem(STORAGE_KEY, next);
    } catch {
      // Not remembered in private mode.
    }
  }, []);

  const themeConfig = useMemo(() => buildTheme(mode, branding), [mode, branding]);

  useEffect(() => {
    document.documentElement.dataset['theme'] = mode;
    document.documentElement.style.colorScheme = mode === 'dark' ? 'dark' : 'light';
    const color =
      mode === 'dark' ? '#141414' : mode === 'contrast' ? '#000000' : branding.primaryColor;
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', color);
  }, [mode, branding.primaryColor]);

  const value = useMemo(() => ({ mode, setMode }), [mode, setMode]);

  return (
    <ThemeContext value={value}>
      <ConfigProvider theme={themeConfig} locale={language === 'hi' ? hiIN : enGB}>
        {children}
      </ConfigProvider>
    </ThemeContext>
  );
}
