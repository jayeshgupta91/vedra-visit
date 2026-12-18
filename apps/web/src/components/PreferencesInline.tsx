/**
 * @file components/PreferencesInline.tsx
 * @module web/components
 *
 * Inline display-mode (light / dark / high contrast) and language switchers (the body of the
 * preferences popover and of the host Settings page). Split from PreferencesPanel.tsx so that the
 * heavy antd Segmented/Typography chunks load only when it is opened, keeping the guard route's
 * first load under its 250 KB budget. Device preferences only; no personal data, no permission.
 */
import { Flex, Segmented, Typography } from 'antd';
import { BulbOutlined, MoonOutlined, SunOutlined } from '@ant-design/icons';
import { useLabel, useLanguage } from '@/i18n/labels';
import { useThemeMode } from '@/theme/themeContext';
import { THEME_MODES, type ThemeMode } from '@/theme/themes';
import type { LabelKey } from '@/i18n/en';

const MODE_LABEL: Record<ThemeMode, LabelKey> = {
  light: 'prefs.theme.light',
  dark: 'prefs.theme.dark',
  contrast: 'prefs.theme.contrast',
};

const MODE_ICON: Record<ThemeMode, React.ReactNode> = {
  light: <SunOutlined />,
  dark: <MoonOutlined />,
  contrast: <BulbOutlined />,
};

/** Inline theme + language controls. */
export function PreferencesPanel() {
  const { mode, setMode } = useThemeMode();
  const { language, setLanguage, enabledLanguages } = useLanguage();
  const languageTitle = useLabel('prefs.language');
  const labels = {
    light: useLabel(MODE_LABEL.light),
    dark: useLabel(MODE_LABEL.dark),
    contrast: useLabel(MODE_LABEL.contrast),
    en: useLabel('prefs.language.en'),
    hi: useLabel('prefs.language.hi'),
  };

  return (
    <Flex vertical gap={20} style={{ minWidth: 260 }}>
      <div>
        <Typography.Text strong>{useLabel('prefs.theme')}</Typography.Text>
        <Segmented<ThemeMode>
          block
          vertical
          size="large"
          value={mode}
          onChange={setMode}
          options={THEME_MODES.map((m) => ({ value: m, label: labels[m], icon: MODE_ICON[m] }))}
          style={{ marginTop: 8 }}
        />
      </div>
      {enabledLanguages.length > 1 && (
        <div>
          <Typography.Text strong>{languageTitle}</Typography.Text>
          <Segmented
            block
            size="large"
            value={language}
            onChange={setLanguage}
            options={enabledLanguages.map((l) => ({ value: l, label: labels[l] }))}
            style={{ marginTop: 8 }}
          />
        </div>
      )}
    </Flex>
  );
}
