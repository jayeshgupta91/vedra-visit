/**
 * @file i18n/labels.spec.tsx
 * @module web/i18n
 *
 * The label hook: English defaults, placeholders, Hindi with English fallback, tenant overrides
 * and the key as a last resort.
 */
import { act, render, renderHook, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { describe, expect, it } from 'vitest';
import { en } from './en';
import { hi } from './hi';
import { LabelProvider } from './LabelProvider';
import { resolveLabel, useLabel, useLabels, useLanguage } from './labels';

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

  it('switches to Hindi and remembers the choice', () => {
    const { result } = renderHook(
      () => ({ label: useLabel('nav.guard.checkIn'), lang: useLanguage() }),
      { wrapper },
    );
    expect(result.current.label).toBe('Check-in');
    act(() => result.current.lang.setLanguage('hi'));
    expect(result.current.label).toBe(hi['nav.guard.checkIn']);
    expect(localStorage.getItem('eg.language')).toBe('hi');
    expect(document.documentElement.lang).toBe('hi');
  });

  it('falls back to English for keys missing from Hindi', () => {
    expect(hi['login.showPassword' as keyof typeof hi]).toBeUndefined();
    expect(resolveLabel('hi', 'pwa.ios.title')).toBe(en['pwa.ios.title']);
  });

  it('lets tenant overrides win and shows the key for unknown labels', () => {
    expect(resolveLabel('en', 'login.submit', undefined, { 'login.submit': 'Enter' })).toBe(
      'Enter',
    );
    expect(resolveLabel('en', 'not.a.key' as keyof typeof en)).toBe('not.a.key');
  });

  it('useLabels returns a function for dynamic keys', () => {
    const { result } = renderHook(() => useLabels());
    expect(result.current('login.pin.key', { digit: 7 })).toBe('Digit 7');
  });

  it('renders inside a component', () => {
    function Probe() {
      return <p>{useLabel('app.name')}</p>;
    }
    render(<Probe />);
    expect(screen.getByText('Vedra Visit')).toBeInTheDocument();
  });
});
