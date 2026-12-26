/**
 * @file pages/guard/VisitStatusPage.spec.tsx
 * @module web/pages/guard
 *
 * The pass screen's Print button waits for the QR code and photo to be on the pass.
 */
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { VisitListResponse } from '@entrygate/shared';
import { apiRequest, setFetchImplementation, tokenStore } from '@/api/client';
import { createMockFetch } from '@/api/mock/mockServer';
import { MOCK_IDS, renderWithUser, resetTestApi, userOf } from '@/test/renderWithUser';
import VisitStatusPage from './VisitStatusPage';

afterEach(() => {
  vi.restoreAllMocks();
  resetTestApi();
});

/** Id of a visitor who is inside, from the mock API. */
async function insideVisitId(): Promise<string> {
  setFetchImplementation(createMockFetch({ latencyMs: 0 }));
  tokenStore.set(`mock.${MOCK_IDS.guard}.${Date.now()}`);
  const list = await apiRequest<VisitListResponse>('/visits?status=CHECKED_IN');
  return (list.items[0] as { id: string }).id;
}

describe('VisitStatusPage print', () => {
  it('waits while the pass still shows a placeholder, and prints once', async () => {
    const id = await insideVisitId();
    const print = vi.fn();
    window.print = print;
    renderWithUser(
      <Routes>
        <Route path="/guard/visit/:visitId" element={<VisitStatusPage />} />
      </Routes>,
      userOf('GUARD', MOCK_IDS.guard),
      `/guard/visit/${id}`,
    );
    const button = await screen.findByRole('button', { name: /Print/ });
    await waitFor(() => expect(document.querySelector('.eg-badge-print')).not.toBeNull());
    const placeholder = document.createElement('span');
    placeholder.className = 'ant-skeleton';
    document.querySelector('.eg-badge-print')?.appendChild(placeholder);

    await userEvent.click(button);
    await userEvent.click(button);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(print).not.toHaveBeenCalled();

    placeholder.remove();
    await waitFor(() => expect(print).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(print).toHaveBeenCalledOnce();
  });
});
