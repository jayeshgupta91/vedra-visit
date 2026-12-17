/**
 * @file theme/themes.ts
 * @module web/theme
 *
 * Builds the Ant Design 6 theme (design tokens) for the three display modes:
 *   - light:    default office look;
 *   - dark:     night shift at the gate;
 *   - contrast: high contrast for direct sunlight and low vision (WCAG 2.2 AA+: black on white,
 *               thick borders).
 * Sizes are tuned for touch: 44 px controls, 56 px for "large" (guard and host screens use
 * `size="large"`), 16 px base font (SYSTEM_DESIGN §9.1).
 */
import { theme, type ThemeConfig } from 'antd';
import type { Branding } from './branding';

/** The display modes the user can switch between. */
export type ThemeMode = 'light' | 'dark' | 'contrast';

/** All modes in display order. */
export const THEME_MODES: readonly ThemeMode[] = ['light', 'dark', 'contrast'];

const FONT_FAMILY =
  "system-ui, -apple-system, 'Segoe UI', Roboto, 'Noto Sans', 'Noto Sans Devanagari', sans-serif";

/** Mixes a #rrggbb colour with white by `amount` (0 = unchanged, 1 = white). */
function lighten(hex: string, amount: number): string {
  const channel = (i: number) => parseInt(hex.slice(1 + i * 2, 3 + i * 2), 16);
  const mix = (c: number) => Math.round(c + (255 - c) * amount);
  return `#${[0, 1, 2].map((i) => mix(channel(i)).toString(16).padStart(2, '0')).join('')}`;
}

/**
 * Creates the AntD theme config.
 *
 * @param mode - Display mode.
 * @param branding - Tenant branding (primary colour).
 * @returns A `ThemeConfig` for `<ConfigProvider theme>`.
 */
export function buildTheme(mode: ThemeMode, branding: Branding): ThemeConfig {
  const base: ThemeConfig = {
    token: {
      colorPrimary: branding.primaryColor,
      borderRadius: 10,
      fontFamily: FONT_FAMILY,
      fontSize: 16,
      controlHeight: 44,
      controlHeightLG: 56,
      controlHeightSM: 36,
    },
    components: {
      // Tabs and menu items are tap targets as well.
      Tabs: { horizontalItemPadding: '14px 8px' },
      Menu: { itemHeight: 48 },
    },
  };

  if (mode === 'dark') {
    // The brand colour is chosen for a white background; on dark it is too dim (WCAG 4.5:1), so
    // use a lighter tint of the same hue.
    return {
      ...base,
      algorithm: theme.darkAlgorithm,
      token: { ...base.token, colorPrimary: lighten(branding.primaryColor, 0.45) },
    };
  }

  if (mode === 'contrast') {
    return {
      ...base,
      algorithm: theme.defaultAlgorithm,
      token: {
        ...base.token,
        // Darker brand colour so white text on primary buttons is above 7:1.
        colorPrimary: '#0a2a9e',
        colorText: '#000000',
        colorTextSecondary: '#1f1f1f',
        colorTextDescription: '#1f1f1f',
        colorTextPlaceholder: '#404040',
        colorBgBase: '#ffffff',
        colorBorder: '#000000',
        colorBorderSecondary: '#404040',
        colorSplit: '#404040',
        colorLink: '#0a2a9e',
        lineWidth: 2,
        colorError: '#a8071a',
        colorSuccess: '#135200',
        colorWarning: '#874d00',
      },
    };
  }

  return { ...base, algorithm: theme.defaultAlgorithm };
}
