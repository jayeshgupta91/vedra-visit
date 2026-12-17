/**
 * @file i18n/labels.ts
 * @module web/i18n
 *
 * Label lookup: the language context, the `useLabel` / `useLabels` hooks and the pure resolver
 * behind them. The provider component lives in `LabelProvider.tsx` (react-refresh wants
 * component files to export only components).
 *
 * Resolution order for a key: tenant override (TODO(step-2)) → selected language → English →
 * the key itself (so a missing label is visible but never crashes the screen).
 */
import { createContext, useCallback, useContext } from 'react';
import { en, type LabelDictionary, type LabelKey } from './en';
import { hi } from './hi';

/** Languages the app can show. */
export type Language = 'en' | 'hi';

/** All supported languages, in display order. */
export const LANGUAGES: readonly Language[] = ['en', 'hi'];

const DICTIONARIES: Record<Language, LabelDictionary> = { en, hi };

/** Lazy-loaded label groups (see screens.ts); consulted after the core dictionaries. */
const EXTRA: Record<Language, Record<string, string>> = { en: {}, hi: {} };

/**
 * Adds a lazy label dictionary for a language. Called by screens.ts when a lazy page chunk loads.
 *
 * @param language - Language of the dictionary.
 * @param dictionary - Key to text.
 */
export function registerLabels(
  language: Language,
  dictionary: Readonly<Record<string, string>>,
): void {
  Object.assign(EXTRA[language], dictionary);
}

/** Values for `{placeholder}` markers inside a label. */
export type LabelVars = Readonly<Record<string, string | number>>;

/**
 * Looks a label up and fills its placeholders.
 *
 * @param language - Selected language.
 * @param key - Label key from the English dictionary.
 * @param vars - Values for `{name}` placeholders; unknown placeholders are left as they are.
 * @param overrides - Tenant label overrides (config snapshot, step 2); win over everything.
 * @returns The text to show; falls back to English, then to the key.
 */
export function resolveLabel(
  language: Language,
  key: LabelKey,
  vars?: LabelVars,
  overrides?: LabelDictionary,
): string {
  const template =
    overrides?.[key] ??
    DICTIONARIES[language][key] ??
    EXTRA[language][key] ??
    (en as Record<string, string>)[key] ??
    EXTRA.en[key] ??
    key;
  if (!vars) return template;
  return template.replace(/\{(\w+)\}/g, (match, name: string) => {
    const value = vars[name];
    return value === undefined ? match : String(value);
  });
}

/** What the label context carries. */
export interface LabelContextValue {
  /** Currently selected language. */
  language: Language;
  /** Switches the language and remembers it on this device. */
  setLanguage: (language: Language) => void;
}

/** Defaults to English with a no-op setter, so components render without a provider (tests). */
export const LabelContext = createContext<LabelContextValue>({
  language: 'en',
  setLanguage: () => undefined,
});

/**
 * Returns one label as text. The standard way to show text in a component.
 *
 * @param key - Label key (type-checked against the English dictionary).
 * @param vars - Optional placeholder values.
 */
export function useLabel(key: LabelKey, vars?: LabelVars): string {
  const { language } = useContext(LabelContext);
  return resolveLabel(language, key, vars);
}

/**
 * Returns a `t(key, vars)` function, for places that need many or dynamic labels (menus built
 * from config, error code lookups). Hooks cannot be called in loops, this can.
 */
export function useLabels(): (key: LabelKey, vars?: LabelVars) => string {
  const { language } = useContext(LabelContext);
  return useCallback((key, vars) => resolveLabel(language, key, vars), [language]);
}

/** The selected language and its setter (language switcher, dayjs/antd locale). */
export function useLanguage(): LabelContextValue {
  return useContext(LabelContext);
}
