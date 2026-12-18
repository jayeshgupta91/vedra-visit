/**
 * @file components/GateSelector.spec.tsx
 * @module web/components
 *
 * The gate selector when the remembered gate is closed by an admin (ADR-027): it falls back to the
 * first active gate and says so, instead of switching silently.
 */
import { QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createQueryClient } from '@/api/queryClient';
import { setFetchImplementation, tokenStore } from '@/api/client';
import { getSelectedGateId, setSelectedGateId } from '@/api/gate';
import { createMockFetch } from '@/api/mock/mockServer';
import { GateClosedNotice, GateSelector } from './GateSelector';

const GUARD_ID = '00000000-0000-4000-8000-000000000103';

beforeEach(() => {
  setFetchImplementation(createMockFetch({ latencyMs: 0 }));
  tokenStore.set(`mock.${GUARD_ID}.${Date.now()}`);
});
afterEach(() => {
  tokenStore.clear();
  setFetchImplementation(null);
});

describe('GateSelector', () => {
  it('falls back to the first active gate and shows a notice when the remembered gate is gone', async () => {
    setSelectedGateId('00000000-0000-4000-8000-0000000009ff'); // a closed gate
    render(
      <QueryClientProvider client={createQueryClient()}>
        <GateSelector />
        <GateClosedNotice />
      </QueryClientProvider>,
    );
    const notice = await screen.findByRole('status');
    expect(notice).toHaveTextContent('The gate you were at is closed. You are now at Main Gate.');
    expect(getSelectedGateId()).toBe('00000000-0000-4000-8000-000000000401');
    expect(screen.getByRole('combobox')).toHaveValue('00000000-0000-4000-8000-000000000401');
    await userEvent.click(notice);
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('shows no notice on a first visit (nothing was remembered)', async () => {
    render(
      <QueryClientProvider client={createQueryClient()}>
        <GateSelector />
        <GateClosedNotice />
      </QueryClientProvider>,
    );
    await screen.findByRole('combobox');
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });
});
