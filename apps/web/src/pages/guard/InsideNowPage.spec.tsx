/**
 * @file pages/guard/InsideNowPage.spec.tsx
 * @module web/pages/guard
 *
 * Check-out from the "Inside now" list: the first tap only asks for confirmation, the second
 * checks the person out (the row leaves the list); users without visit.checkout get no button.
 * "Reprint pass" opens the visit's pass screen, and only for users with visit.checkin.
 * "Met host" (ADR-050): each row shows the status; the confirm tap warns when the host has not
 * confirmed, and the second tap still checks out.
 */
import { screen, waitFor, within } from '@testing-library/react';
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

describe('InsideNowPage met host', () => {
  /** The list row (role="button") of a visitor. */
  const rowOf = (name: string) => screen.getByText(name).closest('.eg-row-card') as HTMLElement;
  /** The real "Check out" button inside one row. */
  const checkoutIn = (row: HTMLElement) =>
    within(row)
      .getByText(/^(Check out|Tap again to confirm)$/)
      .closest('button') as HTMLButtonElement;

  it('shows met / not met and warns on an unconfirmed check-out without blocking it', async () => {
    renderWithUser(<InsideNowPage />, userOf('GUARD', MOCK_IDS.guard), '/guard/inside');
    await screen.findByText('Kavita Joshi');
    expect(within(rowOf('Sanjay Verma')).getByText(/^Met host · /)).toBeInTheDocument();
    expect(within(rowOf('Kavita Joshi')).getByText('Not met yet')).toBeInTheDocument();

    // Met: the confirm state has no warning.
    await userEvent.click(checkoutIn(rowOf('Sanjay Verma')));
    await screen.findByText('Tap again to confirm');
    expect(screen.queryByText('Host has not confirmed the meeting')).toBeNull();

    // Not met: the confirm state warns, and the second tap still checks out.
    await userEvent.click(checkoutIn(rowOf('Kavita Joshi')));
    expect(await screen.findByText('Host has not confirmed the meeting')).toBeInTheDocument();
    await userEvent.click(checkoutIn(rowOf('Kavita Joshi')));
    expect(await screen.findByText('Kavita Joshi checked out')).toBeInTheDocument();
  });
});
