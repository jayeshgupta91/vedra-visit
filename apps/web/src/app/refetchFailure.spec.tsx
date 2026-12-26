/**
 * @file app/refetchFailure.spec.tsx
 * @module web/app
 *
 * A background refetch that fails must not replace a screen somebody is working on with the error
 * page: the error page is only for a first load that brought nothing.
 */
import { act, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { createQueryClient } from '@/api/queryClient';
import { ChannelsPanel } from '@/features/admin7/ChannelsPanel';
import CheckInPage from '@/pages/guard/CheckInPage';
import { MOCK_IDS, renderWithUser, resetTestApi, userOf } from '@/test/renderWithUser';

afterEach(resetTestApi);

/** Renders `ui` against a mock whose `path` can be made to fail later. */
function renderBreakable(ui: React.ReactNode, user: ReturnType<typeof userOf>, path: string) {
  const state = { broken: false, failed: 0 };
  const client = createQueryClient();
  renderWithUser(
    ui,
    user,
    '/',
    (mock) => (input, init) => {
      if (state.broken && input.includes(path)) {
        state.failed++;
        return Promise.resolve(new Response('{}', { status: 409 }));
      }
      return mock(input, init);
    },
    client,
  );
  /** Breaks the endpoint and refetches, as a window focus or a live event would. */
  const breakAndRefetch = async () => {
    state.broken = true;
    await act(() => client.refetchQueries());
    await waitFor(() => expect(state.failed).toBeGreaterThan(0));
    await act(() => new Promise<void>((resolve) => setTimeout(resolve, 20)));
  };
  return breakAndRefetch;
}

describe('a failed background refetch', () => {
  it('keeps the check-in screen and what the guard typed', async () => {
    const breakAndRefetch = renderBreakable(
      <CheckInPage />,
      userOf('GUARD', MOCK_IDS.guard),
      '/visitor-types',
    );
    const input = await screen.findByRole('textbox', { name: /mobile/i });
    await userEvent.type(input, '98765');

    await breakAndRefetch();

    expect(screen.getByRole('textbox', { name: /mobile/i })).toHaveValue('98765');
    expect(screen.queryByRole('button', { name: /Try again/ })).not.toBeInTheDocument();
  });

  it('keeps the channel cards', async () => {
    const breakAndRefetch = renderBreakable(
      <ChannelsPanel />,
      userOf('ADMIN', MOCK_IDS.admin),
      '/admin/channels',
    );
    expect(await screen.findByText('Email')).toBeInTheDocument();

    await breakAndRefetch();

    expect(screen.getByText('Email')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Try again/ })).not.toBeInTheDocument();
  });
});
