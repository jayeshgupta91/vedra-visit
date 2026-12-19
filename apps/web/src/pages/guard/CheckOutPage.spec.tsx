/**
 * @file pages/guard/CheckOutPage.spec.tsx
 * @module web/pages/guard
 *
 * "Met host" on the check-out page (ADR-050), against the mock API: a search result shows
 * "Not met yet" / "Met host · time", and checking out a visitor whose host has not confirmed
 * the meeting still works but the result card warns about it. Before anything is typed, the page
 * lists everyone inside with a Check out button each.
 */
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { MOCK_IDS, renderWithUser, userOf } from '@/test/renderWithUser';
import CheckOutPage from './CheckOutPage';

/** Types into the manual search box. */
async function search(text: string) {
  await userEvent.type(screen.getByLabelText('Name, mobile or badge number'), text);
  // The search result replaces the full "inside" list.
  await screen.findByText('Matches: 1');
}

describe('CheckOutPage met host', () => {
  it('warns after checking out a visitor whose host has not confirmed', async () => {
    renderWithUser(<CheckOutPage />, userOf('GUARD', MOCK_IDS.guard), '/guard/check-out');
    await search('Kavita');
    expect(await screen.findByText('Not met yet')).toBeInTheDocument();
    await userEvent.click(screen.getByText('Check out', { selector: 'button span' }));
    expect(await screen.findByText('Checked out', { exact: false })).toBeInTheDocument();
    expect(await screen.findByText('Host had not confirmed the meeting.')).toBeInTheDocument();
  });

  it('shows no warning for a visitor whose host confirmed', async () => {
    renderWithUser(<CheckOutPage />, userOf('GUARD', MOCK_IDS.guard), '/guard/check-out');
    await search('Sanjay');
    expect(await screen.findByText(/^Met host · /)).toBeInTheDocument();
    await userEvent.click(screen.getByText('Check out', { selector: 'button span' }));
    expect(await screen.findByText('Checked out', { exact: false })).toBeInTheDocument();
    expect(screen.queryByText('Host had not confirmed the meeting.')).toBeNull();
  });
});

describe('CheckOutPage inside list', () => {
  it('lists everyone inside before anything is typed', async () => {
    renderWithUser(<CheckOutPage />, userOf('GUARD', MOCK_IDS.guard), '/guard/check-out');
    expect(await screen.findByText(/^Inside now: \d+\./)).toBeInTheDocument();
    expect(screen.getByText('Kavita', { exact: false })).toBeInTheDocument();
    expect(screen.getByText('Sanjay', { exact: false })).toBeInTheDocument();
    expect(screen.getAllByText('Check out', { selector: 'button span' }).length).toBeGreaterThan(1);
  });
});
