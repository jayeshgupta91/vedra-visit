/**
 * @file i18n/LabelProvider.tsx
 * @module web/i18n
 *
 * Holds the selected language. The choice is a device preference (not personal data), so it is
 * stored in localStorage; it also sets `<html lang>` for screen readers and the dayjs locale
 * used for dates.
 */
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import dayjs from 'dayjs';
import 'dayjs/locale/en-in';
import 'dayjs/locale/hi';
import { LabelContext, LANGUAGES, type Language } from './labels';

const STORAGE_KEY = 'eg.language';

function readStoredLanguage(): Language {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    return LANGUAGES.find((l) => l === stored) ?? 'en';
  } catch {
    return 'en';
  }
}

/**
 * Provides the language to `useLabel`. Wrap the whole app once.
 *
 * @param props.children - The app.
 */
export function LabelProvider({ children }: { children: ReactNode }) {
  const [language, setLanguageState] = useState<Language>(readStoredLanguage);

  const setLanguage = useCallback((next: Language) => {
    setLanguageState(next);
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

  const value = useMemo(() => ({ language, setLanguage }), [language, setLanguage]);
  return <LabelContext value={value}>{children}</LabelContext>;
}
