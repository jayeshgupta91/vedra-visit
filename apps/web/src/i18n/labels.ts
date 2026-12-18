/**
 * @file i18n/labels.ts
 * @module web/i18n
 *
 * Label lookup: the language context, the `useLabel` / `useLabels` hooks and the pure resolver
 * behind them. The provider component lives in `LabelProvider.tsx` (react-refresh wants
 * component files to export only components).
 *
 * Resolution order for a key: tenant override (label_overrides, from the config snapshot) →
 * selected language → English → the key itself (so a missing label is visible but never crashes the screen).
 */
import { createContext, useCallback, useContext } from 'react';
import { en, type LabelDictionary, type LabelKey } from './en';

/** Languages the app can show. */
export type Language = 'en' | 'hi';

/** All supported languages, in display order. */
export const LANGUAGES: readonly Language[] = ['en', 'hi'];

/**
 * The built-in dictionary per language. Hindi is NOT bundled here: it is a separate chunk loaded by
 * {@link loadLanguage} when Hindi is selected, so English-only tablets do not download it and the
 * guard route stays within its size budget (CONVENTIONS §7).
 */
const DICTIONARIES: Record<Language, LabelDictionary> = { en, hi: {} };

/** Lazy-loaded label groups (see screens.ts, loadLanguage); consulted after the core dictionaries. */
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

let hindiLoading: Promise<void> | null = null;

/**
 * Makes sure the labels of a language are available. English is always bundled; Hindi (core and
 * screens, `hi.ts` + `hiScreens.ts`) is fetched once on first use. Until it arrives the resolver
 * falls back to English, so a screen is never blank.
 *
 * @param language - The language about to be shown.
 */
export function loadLanguage(language: Language): Promise<void> {
  if (language !== 'hi') return Promise.resolve();
  hindiLoading ??= Promise.all([
    import('./hi'),
    import('./hiScreens'),
    import('./hiRegistry'),
    import('./hiAdmin7'),
  ])
    .then(([core, screens, registry, admin7]) => {
      registerLabels('hi', core.hi);
      registerLabels('hi', screens.hiScreens);
      registerLabels('hi', registry.hiRegistry);
      registerLabels('hi', admin7.hiAdmin7);
    })
    .catch((error: unknown) => {
      // Offline at that moment: allow a later attempt, keep showing English.
      hindiLoading = null;
      throw error;
    });
  return hindiLoading;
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
  /** Tenant label overrides for the selected language (config snapshot); win over every dictionary. */
  overrides: LabelDictionary;
  /** Languages the tenant offers (`i18n.enabledLocales`); the switcher shows only these. */
  enabledLanguages: readonly Language[];
}

/** Defaults to English with a no-op setter, so components render without a provider (tests). */
export const LabelContext = createContext<LabelContextValue>({
  language: 'en',
  setLanguage: () => undefined,
  overrides: {},
  enabledLanguages: LANGUAGES,
});

/**
 * Returns one label as text. The standard way to show text in a component.
 *
 * @param key - Label key (type-checked against the English dictionary).
 * @param vars - Optional placeholder values.
 */
export function useLabel(key: LabelKey, vars?: LabelVars): string {
  const { language, overrides } = useContext(LabelContext);
  return resolveLabel(language, key, vars, overrides);
}

/**
 * Returns a `t(key, vars)` function, for places that need many or dynamic labels (menus built
 * from config, error code lookups). Hooks cannot be called in loops, this can.
 */
export function useLabels(): (key: LabelKey, vars?: LabelVars) => string {
  const { language, overrides } = useContext(LabelContext);
  return useCallback(
    (key, vars) => resolveLabel(language, key, vars, overrides),
    [language, overrides],
  );
}

/** The selected language, its setter, the tenant overrides and the offered languages. */
export function useLanguage(): LabelContextValue {
  return useContext(LabelContext);
}
