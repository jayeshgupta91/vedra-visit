/**
 * @file i18n/labels.spec.tsx
 * @module web/i18n
 *
 * The label hook: English defaults, placeholders, Hindi with English fallback for keys that have no Hindi text, tenant overrides
 * and the key as a last resort.
 */
import { act, render, renderHook, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { describe, expect, it } from 'vitest';
import type { en } from './en';
import { hi } from './hi';
import { LabelProvider } from './LabelProvider';
import { registerLabels, resolveLabel, useLabel, useLabels, useLanguage } from './labels';

const wrapper = ({ children }: { children: ReactNode }) => (
  <LabelProvider>{children}</LabelProvider>
);

describe('useLabel', () => {
  it('returns the English default without a provider', () => {
    const { result } = renderHook(() => useLabel('login.submit'));
    expect(result.current).toBe('Log in');
  });

  it('fills placeholders', () => {
    const { result } = renderHook(() => useLabel('common.comingInStep', { step: 4 }));
    expect(result.current).toBe('This screen is built in step 4 of the project.');
  });

  it('switches to Hindi and remembers the choice', async () => {
    const { result } = renderHook(
      () => ({ label: useLabel('nav.guard.checkIn'), lang: useLanguage() }),
      { wrapper },
    );
    expect(result.current.label).toBe('Check-in');
    act(() => result.current.lang.setLanguage('hi'));
    // The Hindi labels are a lazy chunk: English until they arrive, then Hindi.
    await waitFor(() => expect(result.current.label).toBe(hi['nav.guard.checkIn']));
    expect(localStorage.getItem('eg.language')).toBe('hi');
    expect(document.documentElement.lang).toBe('hi');
  });

  it('falls back to English for keys that have no Hindi text', () => {
    // Hindi is complete (hi.spec.ts), so simulate a key added in English only.
    registerLabels('en', { 'test.englishOnly': 'English only' });
    expect(resolveLabel('hi', 'test.englishOnly' as keyof typeof en)).toBe('English only');
  });

  it('lets tenant overrides win and shows the key for unknown labels', () => {
    expect(resolveLabel('en', 'login.submit', undefined, { 'login.submit': 'Enter' })).toBe(
      'Enter',
    );
    expect(resolveLabel('en', 'not.a.key' as keyof typeof en)).toBe('not.a.key');
  });

  it('useLabels returns a function for dynamic keys', () => {
    const { result } = renderHook(() => useLabels());
    expect(result.current('app.by', { company: 'Acme' })).toBe('by Acme');
  });

  it('renders inside a component', () => {
    function Probe() {
      return <p>{useLabel('app.name')}</p>;
    }
    render(<Probe />);
    expect(screen.getByText('Vedra Visit')).toBeInTheDocument();
  });
});
