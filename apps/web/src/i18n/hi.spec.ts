/**
 * @file i18n/hi.spec.ts
 * @module web/i18n
 *
 * The Hindi dictionaries are complete and safe: every English key (core and lazy screens) has a
 * Hindi text, no Hindi key is an orphan, every `{placeholder}` of the English text appears in the
 * Hindi text (a missing one would show a broken sentence), Hindi texts are not empty, and the
 * product name stays in Latin script. The lazy Hindi labels are really served in Hindi.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { en } from './en';
import { enAdmin7 } from './enAdmin7';
import { enScreens } from './enScreens';
import { hi } from './hi';
import { hiAdmin7 } from './hiAdmin7';
import { hiScreens } from './hiScreens';
import { loadLanguage, resolveLabel } from './labels';

/** The `{names}` used in a text, sorted, without duplicates. */
function placeholders(text: string): string[] {
  return [...new Set([...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1] ?? ''))].sort();
}

const PAIRS: [string, Record<string, string>, Record<string, string>][] = [
  ['core (en.ts / hi.ts)', en, hi],
  ['screens (enScreens.ts / hiScreens.ts)', enScreens, hiScreens],
  ['admin (enAdmin7.ts / hiAdmin7.ts)', enAdmin7, hiAdmin7],
];

describe.each(PAIRS)('Hindi dictionary: %s', (_name, english, hindi) => {
  it('has a Hindi text for every English key and no extra keys', () => {
    expect(Object.keys(hindi).sort()).toEqual(Object.keys(english).sort());
  });

  it('keeps the same {placeholders} in every text', () => {
    const mismatched = Object.keys(english).filter(
      (key) => placeholders(english[key] ?? '').join() !== placeholders(hindi[key] ?? '').join(),
    );
    expect(mismatched).toEqual([]);
  });

  it('has no empty text', () => {
    expect(Object.keys(hindi).filter((key) => (hindi[key] ?? '').trim() === '')).toEqual([]);
  });

  it('keeps line breaks of multi-line texts (camera help steps)', () => {
    const lost = Object.keys(english).filter(
      (key) => (english[key] ?? '').includes('\n') && !(hindi[key] ?? '').includes('\n'),
    );
    expect(lost).toEqual([]);
  });
});

describe('Hindi labels in use', () => {
  // Hindi is a lazy chunk in the app; load it the way the language switch does.
  beforeAll(() => loadLanguage('hi'));

  it('resolves core and lazy labels in Hindi, with placeholders filled', () => {
    expect(resolveLabel('hi', 'login.submit')).toBe(hi['login.submit']);
    expect(resolveLabel('hi', 'checkout.queued', { count: 3 })).toContain('3');
    expect(resolveLabel('hi', 'checkout.queued', { count: 3 })).not.toBe(
      resolveLabel('en', 'checkout.queued', { count: 3 }),
    );
  });

  it('keeps the product name in Latin script', () => {
    expect(hi['app.name']).toBe('Vedra Visit');
    for (const [key, text] of Object.entries({ ...hi, ...hiScreens })) {
      if (
        /vedra/i.test(en['app.name'] === text ? '' : ((en as Record<string, string>)[key] ?? ''))
      ) {
        expect(text, key).toMatch(/Vedra Visit/);
      }
    }
  });
});
