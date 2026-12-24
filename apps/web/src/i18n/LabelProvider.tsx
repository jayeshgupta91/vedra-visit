/**
 * @file i18n/LabelProvider.tsx
 * @module web/i18n
 *
 * Holds the selected language and applies the tenant's label overrides. The choice is a device
 * preference (not personal data), so it is stored in localStorage; it also sets `<html lang>` for
 * screen readers and the dayjs locale used for dates. Hindi labels are a separate chunk, fetched
 * when Hindi is selected (and on start when it was the saved choice); screens show English for the
 * moment it takes and then re-render.
 *
 * From the config snapshot (config/snapshotStore.ts): `labels[locale]` become the overrides that
 * win over the built-in dictionaries, `i18n.enabledLocales` limits the language switcher and
 * `i18n.defaultLocale` is the language of a device that never chose one. A changed
 * `i18n.timeFormat` also gives consumers a new value, so every time on screen is written again.
 */
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import dayjs from 'dayjs';
import 'dayjs/locale/en-in';
import 'dayjs/locale/hi';
import { deriveAppConfig } from '@/config/appConfig';
import { useSnapshot } from '@/config/snapshotStore';
import type { LabelDictionary } from './en';
import { LabelContext, LANGUAGES, loadLanguage, type Language } from './labels';

const STORAGE_KEY = 'eg.language';

/** The language this device chose, or null when nobody chose one (the tenant default applies). */
function readStoredLanguage(): Language | null {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    return LANGUAGES.find((l) => l === stored) ?? null;
  } catch {
    return null;
  }
}

/**
 * Provides the language and label overrides to `useLabel`. Wrap the whole app once.
 *
 * @param props.children - The app.
 */
export function LabelProvider({ children }: { children: ReactNode }) {
  const snapshot = useSnapshot();
  const config = useMemo(() => deriveAppConfig(snapshot), [snapshot]);
  const [chosen, setChosen] = useState<Language | null>(readStoredLanguage);
  // Bumped when a language's labels arrive, so consumers re-read them.
  const [loaded, setLoaded] = useState(0);

  // The device's own choice wins while the tenant still offers it; otherwise the tenant default.
  const enabledLanguages = config.enabledLocales;
  const language: Language =
    chosen && enabledLanguages.includes(chosen)
      ? chosen
      : enabledLanguages.includes(config.defaultLocale)
        ? config.defaultLocale
        : (enabledLanguages[0] ?? 'en');

  // Overrides of the selected language; texts stored for `en-IN` also apply to English.
  const overrides = useMemo<LabelDictionary>(() => {
    const labels = snapshot?.labels ?? {};
    return { ...(language === 'en' ? labels['en-IN'] : undefined), ...labels[language] };
  }, [snapshot, language]);

  const setLanguage = useCallback((next: Language) => {
    setChosen(next);
    try {
      localStorage.setItem(STORAGE_KEY, next);
    } catch {
      // Private mode: the choice just won't be remembered.
    }
  }, []);

  useEffect(() => {
    document.documentElement.lang = language === 'hi' ? 'hi' : 'en-IN';
    dayjs.locale(language === 'hi' ? 'hi' : 'en-in');
  }, [language]);

  useEffect(() => {
    let alive = true;
    loadLanguage(language).then(
      () => alive && setLoaded((n) => n + 1),
      () => undefined, // offline: English stays on screen; selecting the language again retries
    );
    return () => {
      alive = false;
    };
  }, [language]);

  // `loaded` and `timeFormat` are dependencies on purpose: a new context value makes consumers
  // resolve labels and format times (lib/format.ts reads the snapshot) again.
  const value = useMemo(
    () => ({ language, setLanguage, overrides, enabledLanguages }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [language, setLanguage, overrides, enabledLanguages, loaded, config.timeFormat],
  );
  return <LabelContext value={value}>{children}</LabelContext>;
}
