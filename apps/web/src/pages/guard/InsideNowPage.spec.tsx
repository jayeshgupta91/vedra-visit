/**
 * @file pages/guard/InsideNowPage.spec.tsx
 * @module web/pages/guard
 *
 * Check-out from the "Inside now" list: the first tap only asks for confirmation, the second
 * checks the person out (the row leaves the list); users without visit.checkout get no button.
 * "Reprint pass" opens the visit's pass screen, and only for users with visit.checkin.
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

describe('InsideNowPage reprint', () => {
  it('opens the pass screen of the visit to print it again', async () => {
    renderWithUser(<InsideNowPage />, userOf('GUARD', MOCK_IDS.guard), '/guard/inside');
    // The real button (each row is role="button" too, and its name includes the button's text).
    const [first] = (await screen.findAllByText('Reprint pass')).map((el) => el.closest('button'));
    if (!first) throw new Error('no Reprint pass button');
    await userEvent.click(first);
    expect(screen.getByTestId('location').textContent).toMatch(/^\/guard\/visit\/[\w-]+$/);
  });

  it('shows no reprint button without visit.checkin', async () => {
    renderWithUser(
      <InsideNowPage />,
      userOf('GUARD', MOCK_IDS.guard, ['visit.view', 'visit.checkout']),
      '/guard/inside',
    );
    await screen.findAllByText('Check out');
    expect(screen.queryByText('Reprint pass')).toBeNull();
  });
});
