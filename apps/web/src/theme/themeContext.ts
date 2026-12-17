/**
 * @file theme/themeContext.ts
 * @module web/theme
 *
 * Context + hook for the selected display mode. The provider is in `ThemeProvider.tsx`.
 */
import { createContext, useContext } from 'react';
import type { ThemeMode } from './themes';

/** What the theme context carries. */
export interface ThemeContextValue {
  /** Selected display mode. */
  mode: ThemeMode;
  /** Switches mode and remembers it on this device. */
  setMode: (mode: ThemeMode) => void;
}

/** Defaults to light with a no-op setter so components render without a provider (tests). */
export const ThemeContext = createContext<ThemeContextValue>({
  mode: 'light',
  setMode: () => undefined,
});

/** The selected display mode and its setter (used by the theme switcher). */
export function useThemeMode(): ThemeContextValue {
  return useContext(ThemeContext);
}
