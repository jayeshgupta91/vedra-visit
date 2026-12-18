/**
 * @file pages/guard/InsideNowPage.spec.tsx
 * @module web/pages/guard
 *
 * Check-out from the "Inside now" list: the first tap only asks for confirmation, the second
 * checks the person out (the row leaves the list); users without visit.checkout get no button.
 */
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { MOCK_IDS, renderWithUser, userOf } from '@/test/renderWithUser';
import InsideNowPage from './InsideNowPage';

/** The real "Check out" buttons (the rows are role="button" too, and their text ends the same). */
const checkoutButtons = () =>
  screen.queryAllByText('Check out').map((el) => el.closest('button') as HTMLButtonElement);

describe('InsideNowPage check-out', () => {
  it('checks a visitor out after a confirming second tap', async () => {
    renderWithUser(<InsideNowPage />, userOf('GUARD', MOCK_IDS.guard), '/guard/inside');
    await screen.findAllByText('Check out');
    const before = checkoutButtons().length;
    await userEvent.click(checkoutButtons()[0]!);
    // First tap: nothing happens yet, the button asks for confirmation.
    const confirm = (await screen.findByText('Tap again to confirm')).closest('button')!;
    expect(screen.queryByText(/checked out$/)).not.toBeInTheDocument();
    await userEvent.click(confirm);
    expect(await screen.findByText(/checked out$/)).toBeInTheDocument();
    await waitFor(() => expect(checkoutButtons()).toHaveLength(before - 1));
  });

  it('shows no check-out button without visit.checkout', async () => {
    renderWithUser(
      <InsideNowPage />,
      userOf('GUARD', MOCK_IDS.guard, ['visit.view']),
      '/guard/inside',
    );
    await screen.findByRole('button', { name: /Emergency list/ });
    expect(checkoutButtons()).toHaveLength(0);
  });
});
